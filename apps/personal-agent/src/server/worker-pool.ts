// Persists coordinator assignments and dispatches them to bounded worker processes.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type { CreateTaskRequest, ResearchTask } from "../shared/contracts.ts";
import type { PcApprovalRequest, PcCommand, PcCommandResult } from "./pc-companion.ts";
import type { WorkerChildResult } from "./worker-delegation-tool.ts";
import { isTaskFileReferences } from "./task-file-references.ts";
import { PersonalAgentWorker } from "./worker-runtime.ts";
import { nextWorkerAssignment, type WorkerAssignment } from "./worker-scheduling.ts";
import { clearRuntimeEnvironmentValues } from "./model-settings-store.ts";

const POOL_VERSION = 1;

export type WorkerDefinition = {
	readonly id: string;
	readonly domain: string;
};

export type WorkerPoolOptions = {
	readonly workers: readonly WorkerDefinition[];
	readonly stateDirectory: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly now?: () => number;
	readonly schedulerIntervalMs?: number;
};

export type CoordinatedTask = ResearchTask & {
	readonly workerId?: string;
	readonly workerName?: string;
	readonly parentTaskId?: string;
	readonly depth: 0 | 1;
	readonly urgency: "urgent" | "normal";
	readonly responseDiscarded?: boolean;
};

type PoolTaskRecord = {
	readonly input: CreateTaskRequest;
	readonly domain: string;
	readonly urgency: "urgent" | "normal";
	readonly workerName?: string;
	readonly acceptedAt: string;
	readonly parentTaskId?: string;
	readonly depth: 0 | 1;
	readonly returnedThroughWorker?: boolean;
	state: "queued" | "assigned";
	readonly publicConversationId: string;
	workerId?: string;
	workerConversationId?: string;
	cancelledByUser?: boolean;
	responseDiscarded?: boolean;
	task?: ResearchTask;
	failure?: string;
};

type WorkerConversationBranch = {
	readonly conversationId: string;
	readonly workerId: string;
	readonly workerConversationId: string;
	readonly domain: string;
	readonly urgency: "urgent" | "normal";
	readonly workerName?: string;
	readonly parentTaskId?: string;
	readonly depth: 0 | 1;
	readonly preview: string;
	readonly createdAt: string;
	title: string;
};

type WorkerSlot = {
	readonly id: string;
	readonly domain: string;
	worker: PersonalAgentWorker;
	busy: boolean;
};

type PoolSnapshot = { readonly version: 1; readonly tasks: readonly PoolTaskRecord[]; readonly branches?: readonly WorkerConversationBranch[] };

/** Opens a persistent coordinator queue and its bounded set of isolated worker processes. */
export class PersonalAgentWorkerPool {
	private readonly stateDirectory: string;
	private readonly journalPath: string;
	private readonly env: NodeJS.ProcessEnv | undefined;
	private readonly now: () => number;
	private readonly schedulerIntervalMs: number;
	private readonly definitions: readonly WorkerDefinition[];
	private readonly tasks = new Map<string, PoolTaskRecord>();
	private readonly branches = new Map<string, WorkerConversationBranch>();
	private readonly slots = new Map<string, WorkerSlot>();
	private readonly pcCommandWorkers = new Map<string, WorkerSlot>();
	private readonly pcProcessWorkers = new Map<string, WorkerSlot>();
	private readonly approvalWorkers = new Map<string, WorkerSlot>();
	private saveTail: Promise<void> = Promise.resolve();
	private refreshWork: Promise<void> | undefined;
	private pumpWork: Promise<void> | undefined;
	private schedulerTimer: NodeJS.Timeout | undefined;
	private closed = false;

	private constructor(options: WorkerPoolOptions) {
		this.stateDirectory = resolve(options.stateDirectory);
		this.journalPath = join(this.stateDirectory, "coordinator-tasks.json");
		this.env = options.env;
		this.now = options.now ?? Date.now;
		this.schedulerIntervalMs = options.schedulerIntervalMs ?? 500;
		this.definitions = options.workers;
	}

	/** Starts workers, restores accepted assignments, and resumes queued work. */
	static async open(options: WorkerPoolOptions): Promise<PersonalAgentWorkerPool> {
		if (options.workers.length === 0) throw new Error("A worker pool needs at least one worker.");
		const pool = new PersonalAgentWorkerPool(options);
		await mkdir(pool.stateDirectory, { recursive: true });
		await pool.restore();
		try {
			for (const definition of options.workers) {
				const worker = await PersonalAgentWorker.start({
					id: definition.id,
					stateDirectory: join(pool.stateDirectory, definition.id),
					env: options.env,
					onDelegate: (conversationId, callId, requests) => pool.delegateChildren(definition.id, conversationId, callId, requests),
				});
				pool.slots.set(definition.id, { ...definition, worker, busy: false });
			}
			await pool.restoreAssignments();
			await pool.pump();
			pool.schedulerTimer = setInterval(() => {
				void pool.refresh().then(() => pool.pump()).catch((error: unknown) => {
					console.error("Personal agent worker pool refresh failed:", error);
				});
			}, pool.schedulerIntervalMs);
			pool.schedulerTimer.unref();
			return pool;
		} catch (error) {
			await pool.close();
			throw error;
		}
	}

	/** Accepts an independent task or routes a message to the worker that owns its conversation. */
	async create(
		input: CreateTaskRequest,
		options: { readonly domain?: string; readonly urgency?: "urgent" | "normal"; readonly workerName?: string; readonly parentTaskId?: string; readonly depth?: 0 | 1; readonly returnedThroughWorker?: boolean } = {},
	): Promise<CoordinatedTask> {
		if (this.closed) throw new Error("The worker pool is closed.");
		if (options.depth === 1) {
			const parent = options.parentTaskId ? this.tasks.get(options.parentTaskId) : undefined;
			if (!parent || parent.depth !== 0) throw new Error("Child tasks require an existing depth-zero parent task.");
		} else if (options.parentTaskId !== undefined) {
			throw new Error("A parent task can only own a depth-one child.");
		}
		const previous = this.tasks.get(input.requestId);
		if (previous) {
			if (JSON.stringify(previous.input) !== JSON.stringify(input)) throw new Error("This request id already belongs to a different message.");
			return this.publicTask(previous);
		}
		if (input.conversationId) {
			const owner = [...this.tasks.values()].find((record) => record.publicConversationId === input.conversationId);
			const branch = this.branches.get(input.conversationId);
			const workerId = branch?.workerId ?? owner?.workerId;
			const workerConversationId = branch?.workerConversationId ?? owner?.workerConversationId;
			if (workerId && workerConversationId) {
				if (!workerConversationId) throw new Error("The assigned worker conversation is not ready yet.");
				const slot = this.slots.get(workerId);
				if (!slot) throw new Error("The worker assigned to this conversation is unavailable.");
				const task = await slot.worker.assign({ ...input, conversationId: workerConversationId });
				const workerName = options.workerName ?? branch?.workerName ?? owner?.workerName;
				const record: PoolTaskRecord = {
					input,
					domain: branch?.domain ?? owner?.domain ?? "general",
					urgency: options.urgency ?? branch?.urgency ?? owner?.urgency ?? "normal",
					acceptedAt: new Date(this.now()).toISOString(),
					state: "assigned",
					publicConversationId: input.conversationId,
					workerId,
					...(workerName === undefined ? {} : { workerName }),
					workerConversationId,
					task,
					...((branch?.parentTaskId ?? owner?.parentTaskId) === undefined ? {} : { parentTaskId: branch?.parentTaskId ?? owner?.parentTaskId }),
					depth: branch?.depth ?? owner?.depth ?? 0,
				};
				this.tasks.set(input.requestId, record);
				await this.save();
				return this.publicTask(record);
			}
			throw new Error("The worker conversation no longer exists. Start a new conversation.");
		}
		const record: PoolTaskRecord = {
			input,
			domain: options.domain ?? "general",
			urgency: options.urgency ?? "normal",
			...(options.workerName === undefined ? {} : { workerName: options.workerName }),
			acceptedAt: new Date(this.now()).toISOString(),
			state: "queued",
			publicConversationId: `task-${input.requestId}`,
			...(options.parentTaskId === undefined ? {} : { parentTaskId: options.parentTaskId }),
			depth: options.depth ?? 0,
			...(options.returnedThroughWorker === true ? { returnedThroughWorker: true } : {}),
		};
		this.tasks.set(input.requestId, record);
		await this.save();
		await this.pump();
		return this.publicTask(record);
	}

	/** Returns an accepted task and refreshes its worker state. */
	async get(taskId: string): Promise<CoordinatedTask | undefined> {
		await this.refresh();
		const record = this.tasks.get(taskId);
		return record ? this.publicTask(record) : undefined;
	}

	/** Lists queued and assigned tasks in arrival order. */
	async list(): Promise<readonly CoordinatedTask[]> {
		await this.refresh();
		await this.reconcileCompletedChildren();
		return [...this.tasks.values()].sort((left, right) => Date.parse(left.acceptedAt) - Date.parse(right.acceptedAt)).map((record) => this.publicTask(record));
	}

	/** Lists domain capabilities available to coordinator routing. */
	domains(): readonly string[] {
		return [...new Set(this.definitions.map((worker) => worker.domain))];
	}

	/** Lists all task turns belonging to one worker conversation. */
	async listConversation(conversationId: string): Promise<readonly CoordinatedTask[]> {
		const branch = this.branches.get(conversationId);
		if (branch) {
			const slot = this.slots.get(branch.workerId);
			if (!slot) return [];
			const tasks = await slot.worker.list();
			return tasks.filter((task) => task.conversationId === branch.workerConversationId).map((task) => ({
				...task,
				id: `${branch.conversationId}:${task.id}`,
				conversationId,
				conversationTitle: branch.title,
				...(task.parentTaskId === undefined ? {} : { parentTaskId: `${branch.conversationId}:${task.parentTaskId}` }),
				workerId: branch.workerId,
				...(branch.workerName === undefined ? {} : { workerName: branch.workerName }),
				...(branch.parentTaskId === undefined ? {} : { parentTaskId: `${branch.conversationId}:${branch.parentTaskId}` }),
				depth: branch.depth,
				urgency: branch.urgency,
			}));
		}
		return (await this.list()).filter((task) => task.conversationId === conversationId);
	}

	/** Forks a worker transcript and returns its independent public conversation and visible turns. */
	async branchConversation(conversationId: string, requestId: string): Promise<{ readonly conversationId: string; readonly title: string; readonly tasks: readonly CoordinatedTask[] } | undefined> {
		await this.refresh();
		const owner = [...this.tasks.values()].find((record) => record.publicConversationId === conversationId && record.workerId !== undefined);
		const parentBranch = this.branches.get(conversationId);
		const workerId = parentBranch?.workerId ?? owner?.workerId;
		const sourceWorkerConversationId = parentBranch?.workerConversationId ?? owner?.workerConversationId;
		if (!workerId || !sourceWorkerConversationId) return undefined;
		const slot = this.slots.get(workerId);
		if (!slot) return undefined;
		const internalRequestId = parentBranch && requestId.startsWith(`${parentBranch.conversationId}:`)
			? requestId.slice(parentBranch.conversationId.length + 1)
			: requestId;
		const workerConversationId = await slot.worker.branchConversation(sourceWorkerConversationId, internalRequestId);
		if (!workerConversationId) return undefined;
		const branchId = `worker-branch-${randomUUID()}`;
		const sourceTitle = parentBranch?.title ?? owner?.task?.conversationTitle ?? owner?.workerName ?? owner?.input.request ?? "Worker 对话";
		const title = `${sourceTitle}（分支）`.slice(0, 80);
		const branch: WorkerConversationBranch = {
			conversationId: branchId,
			workerId,
			workerConversationId,
			domain: parentBranch?.domain ?? owner?.domain ?? "general",
			urgency: parentBranch?.urgency ?? owner?.urgency ?? "normal",
			...(parentBranch?.workerName ?? owner?.workerName ? { workerName: parentBranch?.workerName ?? owner?.workerName } : {}),
			...(parentBranch?.parentTaskId ?? owner?.parentTaskId ? { parentTaskId: parentBranch?.parentTaskId ?? owner?.parentTaskId } : {}),
			depth: parentBranch?.depth ?? owner?.depth ?? 0,
			preview: parentBranch?.preview ?? owner?.input.request ?? "Worker 对话分支",
			createdAt: new Date(this.now()).toISOString(),
			title,
		};
		this.branches.set(branchId, branch);
		await this.save();
		return { conversationId: branchId, title, tasks: await this.listConversation(branchId) };
	}

	/** Lists persisted worker branches for the conversation history. */
	listBranchConversations(): readonly WorkerConversationBranch[] {
		return [...this.branches.values()];
	}

	/** Checks whether a conversation belongs to this worker pool. */
	async hasConversation(conversationId: string): Promise<boolean> {
		return this.branches.has(conversationId) || [...this.tasks.values()].some((record) => record.publicConversationId === conversationId);
	}

	/** Renames an assigned worker conversation. */
	async renameConversation(conversationId: string, title: string): Promise<string | undefined> {
		const branch = this.branches.get(conversationId);
		if (branch) {
			const slot = this.slots.get(branch.workerId);
			if (!slot || await slot.worker.renameConversation(branch.workerConversationId, title) === undefined) return undefined;
			branch.title = title;
			await this.save();
			return title;
		}
		const record = [...this.tasks.values()].find((item) => item.publicConversationId === conversationId && item.workerId !== undefined);
		if (!record?.workerId) return undefined;
		const slot = this.slots.get(record.workerId);
		const workerConversationId = record.workerConversationId;
		if (!slot || !workerConversationId) return undefined;
		const renamed = await slot.worker.renameConversation(workerConversationId, title);
		if (renamed === undefined) return undefined;
		for (const item of this.tasks.values()) {
			if (item.publicConversationId !== conversationId || !item.task) continue;
			item.task = { ...item.task, conversationTitle: renamed };
		}
		await this.save();
		return renamed;
	}

	/** Deletes an assigned worker conversation and removes its tasks from the overview. */
	async deleteConversation(conversationId: string): Promise<boolean> {
		await this.refresh();
		const records = [...this.tasks.values()].filter((item) => item.publicConversationId === conversationId);
		const branch = this.branches.get(conversationId);
		if (records.length === 0 && !branch) return false;
		const workerConversations = new Map<string, { readonly workerId: string; readonly conversationId: string }>();
		if (branch) workerConversations.set(`${branch.workerId}:${branch.workerConversationId}`, { workerId: branch.workerId, conversationId: branch.workerConversationId });
		for (const record of records) {
			if (!record.workerId || !record.workerConversationId) continue;
			workerConversations.set(`${record.workerId}:${record.workerConversationId}`, { workerId: record.workerId, conversationId: record.workerConversationId });
		}
		for (const workerConversation of workerConversations.values()) {
			const slot = this.slots.get(workerConversation.workerId);
			if (!slot || !(await slot.worker.deleteConversation(workerConversation.conversationId))) return false;
		}
		for (const [id, item] of this.tasks) if (item.publicConversationId === conversationId) this.tasks.delete(id);
		this.branches.delete(conversationId);
		await this.save();
		return true;
	}

	/** Deletes worker conversations referenced by a coordinator and their complete task trees. */
	async deleteConversationsForTasks(taskIds: readonly string[], protectedTaskIds: readonly string[] = []): Promise<void> {
		await this.refresh();
		const protectedTaskIdSet = new Set(protectedTaskIds);
		const protectedConversationIds = new Set([...this.tasks.values()]
			.filter((record) => protectedTaskIdSet.has(record.input.requestId))
			.map((record) => record.publicConversationId));
		const targetTaskIds = new Set(taskIds);
		let expanded = true;
		while (expanded) {
			expanded = false;
			for (const record of this.tasks.values()) {
				if (record.parentTaskId && targetTaskIds.has(record.parentTaskId) && !targetTaskIds.has(record.input.requestId)) {
					targetTaskIds.add(record.input.requestId);
					expanded = true;
				}
				if (record.parentTaskId && targetTaskIds.has(record.input.requestId) && !targetTaskIds.has(record.parentTaskId)) {
					targetTaskIds.add(record.parentTaskId);
					expanded = true;
				}
			}
		}
		const conversationIds = new Set([...this.tasks.values()]
			.filter((record) => targetTaskIds.has(record.input.requestId))
			.map((record) => record.publicConversationId)
			.filter((conversationId) => !protectedConversationIds.has(conversationId)));
		for (const conversationId of conversationIds)
			if (!await this.deleteConversation(conversationId)) throw new Error(`Worker conversation ${conversationId} could not be deleted.`);
	}

	/** Removes all assigned worker conversations and the queue journal during account deletion. */
	async clearAccountData(): Promise<void> {
		if (this.schedulerTimer) clearInterval(this.schedulerTimer);
		this.schedulerTimer = undefined;
		try {
			await Promise.allSettled([this.refreshWork, this.pumpWork].filter((work): work is Promise<void> => work !== undefined));
			await this.refresh();
			const workerClears = await Promise.allSettled([...this.slots.values()].map((slot) => slot.worker.clearAccountData()));
			const failedClear = workerClears.find((result): result is PromiseRejectedResult => result.status === "rejected");
			if (failedClear) throw failedClear.reason;
			if (this.env) clearRuntimeEnvironmentValues(this.env);
			this.tasks.clear();
			this.branches.clear();
			this.pcCommandWorkers.clear();
			this.pcProcessWorkers.clear();
			this.approvalWorkers.clear();
			await this.save();
		} finally {
			if (!this.closed) {
				this.schedulerTimer = setInterval(() => {
					void this.refresh().then(() => this.pump()).catch((error: unknown) => {
						console.error("Personal agent worker pool refresh failed:", error);
					});
				}, this.schedulerIntervalMs);
				this.schedulerTimer.unref();
			}
		}
	}

	/** Cancels all active work in an assigned worker conversation. */
	async cancelConversation(conversationId: string): Promise<boolean> {
		const branch = this.branches.get(conversationId);
		if (branch) return this.slots.get(branch.workerId)?.worker.cancelConversation(branch.workerConversationId) ?? false;
		await this.refresh();
		const record = [...this.tasks.values()].find((item) => item.publicConversationId === conversationId && item.workerId !== undefined && item.task?.state === "running");
		if (!record?.workerId) return false;
		const slot = this.slots.get(record.workerId);
		const workerConversationId = record.workerConversationId;
		if (!slot || !workerConversationId) return false;
		if (!await slot.worker.cancelConversation(workerConversationId)) return false;
		await this.refresh();
		if (record.task?.state !== "succeeded") record.cancelledByUser = true;
		await this.save();
		return true;
	}

	/** Aborts a running task before a related request replaces its incomplete answer. */
	async discardActiveResponse(taskId: string): Promise<boolean> {
		const record = this.tasks.get(taskId);
		if (!record?.workerId || record.task?.state !== "running") return false;
		const slot = this.slots.get(record.workerId);
		if (!slot || !record.workerConversationId) return false;
		record.responseDiscarded = true;
		await this.save();
		try {
			if (!await slot.worker.cancelConversation(record.workerConversationId)) {
				delete record.responseDiscarded;
				await this.save();
				return false;
			}
			const settled = await slot.worker.get(taskId);
			if (settled?.state === "succeeded") {
				record.task = settled;
				delete record.responseDiscarded;
				await this.save();
				return false;
			}
			if (settled) record.task = settled;
			await this.save();
			return true;
		} catch (error) {
			delete record.responseDiscarded;
			await this.save();
			throw error;
		}
	}

	/** Pulls the next PC command from any worker and remembers its owner for result routing. */
	async nextPcCommand(timeoutMs: number): Promise<PcCommand | undefined> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			for (const slot of this.slots.values()) {
				const remaining = deadline - Date.now();
				if (remaining <= 0) return undefined;
				const command = await slot.worker.nextPcCommand(Math.min(remaining, 1_000));
				if (!command) continue;
				this.pcCommandWorkers.set(command.commandId, slot);
				return command;
			}
		}
		return undefined;
	}

	/** Routes a companion result to the worker that issued its command. */
	async reportPcCommand(commandId: string, result: PcCommandResult): Promise<"accepted" | "duplicate" | "conflict" | "unknown"> {
		const slot = this.pcCommandWorkers.get(commandId);
		if (!slot) return "unknown";
		const state = await slot.worker.reportPcCommand(commandId, result);
		if (result.processId && result.state === "running") this.pcProcessWorkers.set(result.processId, slot);
		return state;
	}

	/** Routes process state and command acknowledgement to the owning worker. */
	async updatePcProcess(processId: string, result: PcCommandResult): Promise<boolean> {
		const slot = this.pcProcessWorkers.get(processId);
		return slot ? slot.worker.updatePcProcess(processId, result) : false;
	}

	/** Acknowledges a completed command in the worker that owns it. */
	async acknowledgePcCommand(commandId: string): Promise<boolean> {
		const slot = this.pcCommandWorkers.get(commandId);
		if (!slot) return false;
		this.pcCommandWorkers.delete(commandId);
		return slot.worker.acknowledgePcCommand(commandId);
	}

	/** Aggregates approval requests and remembers each worker as the decision authority. */
	async pendingApprovals(): Promise<readonly PcApprovalRequest[]> {
		const results = await Promise.all([...this.slots.values()].map(async (slot) => ({ slot, approvals: await slot.worker.pendingApprovals() })));
		return results.flatMap(({ slot, approvals }) => approvals.map((approval) => {
			this.approvalWorkers.set(approval.commandId, slot);
			return { ...approval, conversationId: this.publicConversationId(approval.conversationId) };
		}));
	}

	/** Routes an approval decision to the worker that requested it. */
	async decideApproval(commandId: string, command: string, approved: boolean): Promise<"accepted" | "mismatch" | "unknown"> {
		const slot = this.approvalWorkers.get(commandId);
		return slot ? slot.worker.decideApproval(commandId, command, approved) : "unknown";
	}

	private publicConversationId(workerConversationId: string): string {
		return [...this.tasks.values()].find((record) => record.workerConversationId === workerConversationId)?.publicConversationId ?? workerConversationId;
	}

	/** Stops worker processes after the accepted queue is persisted. */
	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		if (this.schedulerTimer) clearInterval(this.schedulerTimer);
		await Promise.allSettled([this.refreshWork, this.pumpWork, this.saveTail].filter((work): work is Promise<void> => work !== undefined));
		await this.save();
		await Promise.allSettled([...this.slots.values()].map((slot) => slot.worker.close()));
		this.slots.clear();
	}

	private async restore(): Promise<void> {
		let value: unknown;
		try {
			value = JSON.parse(await readFile(this.journalPath, "utf8")) as unknown;
		} catch (error) {
			if (isMissingFile(error)) return;
			throw error;
		}
		if (!isPoolSnapshot(value)) throw new Error("The worker task journal is invalid or has an unsupported version.");
		for (const record of value.tasks) this.tasks.set(record.input.requestId, record);
		for (const branch of value.branches ?? []) this.branches.set(branch.conversationId, branch);
	}

	private async restoreAssignments(): Promise<void> {
		for (const record of this.tasks.values()) {
			if (record.state !== "assigned" || !record.workerId) continue;
			const slot = this.slots.get(record.workerId);
			if (!slot) {
				record.state = "queued";
				delete record.workerId;
				continue;
			}
			const task = await slot.worker.get(record.input.requestId);
			if (!task) {
				record.state = "queued";
				delete record.workerId;
				continue;
			}
			record.task = task;
			record.workerConversationId = task.conversationId;
			if (!isTerminal(task)) slot.busy = true;
		}
		await this.save();
	}

	private async pump(): Promise<void> {
		if (this.pumpWork) return this.pumpWork;
		this.pumpWork = this.dispatchQueued().finally(() => {
			this.pumpWork = undefined;
		});
		return this.pumpWork;
	}

	private async dispatchQueued(): Promise<void> {
		for (const slot of this.slots.values()) {
			if (slot.busy) continue;
			const queue = [...this.tasks.values()].filter((record) => record.state === "queued").map((record) => assignmentOf(record));
			const next = nextWorkerAssignment(queue, slot.domain);
			if (!next) continue;
			const record = this.tasks.get(next.id)!;
			record.state = "assigned";
			record.workerId = slot.id;
			slot.busy = true;
			await this.save();
			try {
				record.task = await slot.worker.assign(record.input);
				record.workerConversationId = record.task.conversationId;
				await this.save();
			} catch (error) {
				record.state = "queued";
				delete record.workerId;
				record.failure = error instanceof Error ? error.message : String(error);
				slot.busy = false;
				await this.save();
				throw error;
			}
		}
	}

	private async refresh(): Promise<void> {
		if (this.refreshWork) return this.refreshWork;
		this.refreshWork = this.readWorkers().finally(() => {
			this.refreshWork = undefined;
		});
		return this.refreshWork;
	}

	private async readWorkers(): Promise<void> {
		for (const slot of this.slots.values()) {
			let workerTasks: readonly ResearchTask[];
			try {
				workerTasks = await slot.worker.list();
			} catch (error) {
				console.error(`Personal agent worker ${slot.id} disconnected. Restarting it from its durable state.`, error);
				try {
					await slot.worker.close();
				} catch { /* The process has already exited. */ }
				slot.worker = await PersonalAgentWorker.start({
					id: slot.id,
					stateDirectory: join(this.stateDirectory, slot.id),
					env: this.env,
					onDelegate: (conversationId, callId, requests) => this.delegateChildren(slot.id, conversationId, callId, requests),
				});
				workerTasks = await slot.worker.list();
			}
			let busy = false;
			for (const record of this.tasks.values()) {
				if (record.workerId !== slot.id) continue;
				const task = workerTasks.find((item) => item.id === record.input.requestId);
				if (!task) {
					if (record.state === "assigned") busy = true;
					continue;
				}
				record.task = task;
				record.workerConversationId = task.conversationId;
				if (!isTerminal(task)) busy = true;
			}
			slot.busy = busy;
		}
		await this.save();
	}

	private async reconcileCompletedChildren(): Promise<void> {
		for (const parent of this.tasks.values()) {
			if (parent.depth !== 0 || !parent.workerId || !isTerminal(parent.task ?? queuedTask(parent))) continue;
			const children = [...this.tasks.values()].filter((task) => task.parentTaskId === parent.input.requestId && task.returnedThroughWorker !== true);
			if (children.length === 0 || children.some((child) => !isTerminal(child.task ?? queuedTask(child)))) continue;
			const childResultIds = children.map((child) => child.input.requestId).sort().join("\n");
			const resultHash = createHash("sha256").update(childResultIds).digest("hex").slice(0, 16);
			const mergeRequestId = `${parent.input.requestId}:children-summary:${resultHash}`;
			if (this.tasks.has(mergeRequestId)) continue;
			const results = children.map((child) => `${child.input.request}\n${child.task?.state === "succeeded" ? child.task.summary ?? "Completed without a summary." : child.task?.failure ?? "The subtask failed."}`).join("\n\n");
			await this.create({
				requestId: mergeRequestId,
				request: `Integrate these child-worker results into the parent task and report the completed result.\n\n${results}`,
				conversationId: parent.publicConversationId,
				delivery: "followUp",
				mode: "chat",
			});
		}
	}

	private async delegateChildren(workerId: string, conversationId: string, callId: string, requests: readonly string[]): Promise<readonly WorkerChildResult[]> {
		const parent = [...this.tasks.values()].find((task) => task.workerId === workerId && task.workerConversationId === conversationId);
		if (!parent || parent.depth !== 0) throw new Error("Only a parent worker can assign child tasks.");
		if (this.slots.size < 2) throw new Error("A child worker is unavailable while the parent occupies the only worker slot.");
		const suffix = createHash("sha256").update(callId).digest("hex").slice(0, 16);
		const children = await Promise.all(requests.map((request, index) => this.create({
			requestId: `${parent.input.requestId}:worker-child:${suffix}:${index + 1}`,
			request,
			mode: parent.input.mode ?? "chat",
		}, {
			domain: parent.domain,
			urgency: "normal",
			parentTaskId: parent.input.requestId,
			depth: 1,
			returnedThroughWorker: true,
		})));
		return Promise.all(children.map(async (child) => {
			let current = child;
			while (!isTerminal(current)) {
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
				current = await this.get(child.id) ?? current;
			}
			return {
				request: child.request,
				state: current.state === "failed" ? "failed" : "succeeded",
				result: current.state === "failed" ? current.failure ?? "The child worker failed." : current.summary ?? "The child worker returned no summary.",
			};
		}));
	}

	private publicTask(record: PoolTaskRecord): CoordinatedTask {
		const task = record.task ?? {
			id: record.input.requestId,
			conversationId: `queued-${record.input.requestId}`,
			mode: record.input.mode ?? "chat",
			request: record.input.request,
			state: "queued" as const,
			createdAt: record.acceptedAt,
			updatedAt: record.acceptedAt,
			sources: [],
		};
		const { conversationId: _workerConversationId, ...publicTaskRecord } = task;
		const children = [...this.tasks.values()].filter((item) => item.parentTaskId === record.input.requestId);
		const coordinatorChildren = children.filter((item) => item.returnedThroughWorker !== true);
		const mergeTask = [...this.tasks.values()].filter((item) => item.input.requestId.startsWith(`${record.input.requestId}:children-summary:`))
			.sort((left, right) => Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt))[0];
		const childrenSettled = coordinatorChildren.every((child) => isTerminal(child.task ?? queuedTask(child)));
		const taskState = record.cancelledByUser ? "cancelled" : coordinatorChildren.length === 0 ? task.state : !childrenSettled ? "running" : mergeTask?.task?.state ?? "running";
		const failure = taskState === "cancelled" ? undefined : record.failure ?? (taskState === "failed" ? mergeTask?.task?.failure : undefined);
		return {
			...publicTaskRecord,
			state: taskState,
			...(coordinatorChildren.length > 0 && mergeTask?.task?.summary ? { summary: mergeTask.task.summary } : {}),
			conversationId: record.publicConversationId,
			...(record.workerId === undefined ? {} : { workerId: record.workerId }),
			...(record.workerName === undefined ? {} : { workerName: record.workerName }),
			...(record.parentTaskId === undefined ? {} : { parentTaskId: record.parentTaskId }),
			depth: record.depth ?? 0,
			urgency: record.urgency,
			...(failure === undefined ? {} : { failure }),
			...(record.responseDiscarded === true ? { responseDiscarded: true } : {}),
		};
	}

	private save(): Promise<void> {
		this.saveTail = this.saveTail.catch(() => {}).then(async () => {
			const snapshot: PoolSnapshot = { version: POOL_VERSION, tasks: [...this.tasks.values()], branches: [...this.branches.values()] };
			const temporaryPath = `${this.journalPath}.${process.pid}.tmp`;
			await writeFile(temporaryPath, JSON.stringify(snapshot), "utf8");
			await rename(temporaryPath, this.journalPath);
		});
		return this.saveTail;
	}
}

function assignmentOf(record: PoolTaskRecord): WorkerAssignment {
	return {
		id: record.input.requestId,
		domain: record.domain,
		urgency: record.urgency,
		acceptedAt: record.acceptedAt,
	};
}

function isTerminal(task: ResearchTask): boolean {
	return task.state === "succeeded" || task.state === "failed" || task.state === "cancelled";
}

function queuedTask(record: PoolTaskRecord): ResearchTask {
	return {
		id: record.input.requestId,
		conversationId: record.publicConversationId,
		mode: record.input.mode ?? "chat",
		request: record.input.request,
		state: "queued",
		createdAt: record.acceptedAt,
		updatedAt: record.acceptedAt,
		sources: [],
	};
}

function isPoolSnapshot(value: unknown): value is PoolSnapshot {
	return isRecord(value) && value.version === POOL_VERSION && Array.isArray(value.tasks) && value.tasks.every(isPoolTaskRecord) &&
		(value.branches === undefined || Array.isArray(value.branches) && value.branches.every(isWorkerConversationBranch));
}

function isWorkerConversationBranch(value: unknown): value is WorkerConversationBranch {
	return isRecord(value) && typeof value.conversationId === "string" && typeof value.workerId === "string" &&
		typeof value.workerConversationId === "string" && typeof value.domain === "string" &&
		(value.urgency === "urgent" || value.urgency === "normal") &&
		(value.workerName === undefined || typeof value.workerName === "string") &&
		(value.parentTaskId === undefined || typeof value.parentTaskId === "string") &&
		(value.depth === 0 || value.depth === 1) && typeof value.preview === "string" &&
		typeof value.createdAt === "string" && typeof value.title === "string";
}

function isPoolTaskRecord(value: unknown): value is PoolTaskRecord {
	return isRecord(value) && isCreateTaskRequest(value.input) && typeof value.domain === "string" &&
		(value.urgency === "urgent" || value.urgency === "normal") && typeof value.acceptedAt === "string" &&
		(value.state === "queued" || value.state === "assigned") &&
		(value.depth === 0 || value.depth === 1) &&
		(value.parentTaskId === undefined || typeof value.parentTaskId === "string") &&
		(value.depth === 0 ? value.parentTaskId === undefined : typeof value.parentTaskId === "string") &&
		(value.returnedThroughWorker === undefined || typeof value.returnedThroughWorker === "boolean") &&
		(value.returnedThroughWorker !== true || value.depth === 1) &&
		(value.cancelledByUser === undefined || typeof value.cancelledByUser === "boolean") &&
		(value.responseDiscarded === undefined || typeof value.responseDiscarded === "boolean") &&
		(value.workerId === undefined || typeof value.workerId === "string") &&
		(value.workerName === undefined || typeof value.workerName === "string") &&
		typeof value.publicConversationId === "string" &&
		(value.workerConversationId === undefined || typeof value.workerConversationId === "string") &&
		(value.task === undefined || isResearchTask(value.task)) &&
		(value.failure === undefined || typeof value.failure === "string");
}

function isResearchTask(value: unknown): value is ResearchTask {
	return isRecord(value) && typeof value.id === "string" && typeof value.conversationId === "string" &&
		typeof value.request === "string" && (value.mode === "chat" || value.mode === "research") &&
		(value.state === "queued" || value.state === "running" || value.state === "succeeded" || value.state === "failed" || value.state === "cancelled") &&
		typeof value.createdAt === "string" && typeof value.updatedAt === "string" && Array.isArray(value.sources);
}

function isCreateTaskRequest(value: unknown): value is CreateTaskRequest {
	return isRecord(value) && typeof value.requestId === "string" && typeof value.request === "string" &&
		(value.mode === undefined || value.mode === "chat" || value.mode === "research") &&
		(value.conversationId === undefined || typeof value.conversationId === "string") &&
		(value.delivery === undefined || value.delivery === "steer" || value.delivery === "followUp") &&
		(value.fileReferences === undefined || isTaskFileReferences(value.fileReferences));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
	return isRecord(error) && error.code === "ENOENT";
}
