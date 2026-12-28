// Routes overview messages and persists the coordinator conversation.

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { CoordinatorCompletionNotice, CreateTaskRequest, ResearchTask } from "../shared/contracts.ts";
import type { ModelRuntime } from "./model.ts";
import type { CoordinatedTask, PersonalAgentWorkerPool } from "./worker-pool.ts";
import type { UserMemory } from "./memory-store.ts";
import { CoordinatorOnboardingStore, type CoordinatorOnboarding, type CoordinatorOnboardingInput } from "./coordinator-onboarding.ts";
import { withoutConversationTitleMarker } from "./conversation-title.ts";
import { runtimeDateTimeInstruction } from "./runtime-date-instruction.ts";

const OVERVIEW_VERSION = 1;
const OVERVIEW_CONVERSATION_ID = "coordinator-overview";

export type CoordinatorMessage = {
	readonly id: string;
	readonly request: string;
	readonly response: string;
	readonly createdAt: string;
	readonly kind?: "task_completion" | "task_cancelled";
	readonly taskId?: string;
	readonly completionNotice?: CoordinatorCompletionNotice;
};

export type CoordinatorOverview = {
	readonly conversationId: string;
	readonly title: string;
	readonly messages: readonly CoordinatorMessage[];
	readonly tasks: readonly CoordinatedTask[];
	readonly summary: string;
	readonly onboarding?: CoordinatorOnboarding;
};

type CoordinatorSnapshot = {
	readonly version: 1;
	title: string;
	messages: CoordinatorMessage[];
	onboarding?: CoordinatorOnboarding;
};

type RouteDecision = {
	readonly kind: "conversation" | "new_task" | "related_task" | "decompose" | "cancel_task";
	readonly response: string;
	readonly title?: string;
	readonly taskId?: string;
	readonly domain?: string;
	readonly workerName?: string;
	readonly subtaskNames?: readonly (string | undefined)[];
	readonly urgency?: "urgent" | "normal";
	readonly delivery?: "steer" | "followUp";
	readonly subtasks?: readonly string[];
};

/** Opens a durable overview conversation and routes its messages to workers when needed. */
export class PersonalAgentCoordinator {
	static readonly conversationId = OVERVIEW_CONVERSATION_ID;
	private readonly statePath: string;
	private readonly pool: PersonalAgentWorkerPool;
	private readonly modelRuntime: ModelRuntime;
	private readonly readMemories: () => Promise<readonly UserMemory[]>;
	private readonly onboarding: CoordinatorOnboardingStore;
	private readonly now: () => number;
	readonly conversationId: string;
	private snapshot: CoordinatorSnapshot = { version: OVERVIEW_VERSION, title: "主对话", messages: [] };
	private routeTail: Promise<void> = Promise.resolve();
	private saveTail: Promise<void> = Promise.resolve();
	private completionSyncTail: Promise<void> = Promise.resolve();
	private readonly coordinatorCancellationInProgress = new Set<string>();

	private constructor(stateDirectory: string, pool: PersonalAgentWorkerPool, modelRuntime: ModelRuntime, readMemories: () => Promise<readonly UserMemory[]>, onboarding: CoordinatorOnboardingStore, conversationId: string, now: () => number) {
		this.conversationId = conversationId;
		this.statePath = join(resolve(stateDirectory), `${conversationId}.json`);
		this.pool = pool;
		this.modelRuntime = modelRuntime;
		this.readMemories = readMemories;
		this.onboarding = onboarding;
		this.now = now;
	}

	/** Opens coordinator state from its persistent state directory. */
	static async open(stateDirectory: string, pool: PersonalAgentWorkerPool, modelRuntime: ModelRuntime, readMemories: () => Promise<readonly UserMemory[]>, onboarding: CoordinatorOnboardingStore, now: () => number = Date.now, conversationId = OVERVIEW_CONVERSATION_ID): Promise<PersonalAgentCoordinator> {
		const coordinator = new PersonalAgentCoordinator(stateDirectory, pool, modelRuntime, readMemories, onboarding, conversationId, now);
		await mkdir(resolve(stateDirectory), { recursive: true });
		try {
			const value: unknown = JSON.parse(await readFile(coordinator.statePath, "utf8")) as unknown;
			if (!isCoordinatorSnapshot(value)) throw new Error("The coordinator overview journal is invalid.");
			coordinator.snapshot = value;
			const migratedMessages = value.messages.map((message) => {
				const migrated = migrateCompletionMessage(message);
				const response = withoutConversationTitleMarker(migrated.response);
				return response === migrated.response ? migrated : { ...migrated, response };
			});
			const cancellationMessages = new Map(migratedMessages
				.filter((message) => message.kind !== "task_completion" && message.taskId !== undefined && (message.kind === "task_cancelled" || message.response.startsWith("已停止“")))
				.map((message) => [message.taskId!, message]));
			const messages = migratedMessages.map((message) => {
				const cancellation = message.taskId === undefined ? undefined : cancellationMessages.get(message.taskId);
				if (message.kind === "task_completion" && message.completionNotice?.state === "cancelled" && cancellation && message.createdAt !== cancellation.createdAt)
					return { ...message, createdAt: cancellation.createdAt };
				if (message.kind !== "task_completion" && cancellation && message.response.startsWith("已停止“"))
					return { ...message, kind: "task_cancelled" as const, response: "还有什么需要我继续做的吗？" };
				return message;
			});
			if (messages.some((message, index) => message !== value.messages[index]) || messages.length !== value.messages.length) {
				coordinator.snapshot.messages = messages;
				await coordinator.save();
			}
			if (value.title === "任务总览" && value.messages.length > 0) {
				coordinator.snapshot.title = await coordinator.generateConversationTitle(value.messages[0]!.request);
				await coordinator.save();
			}
			if (value.onboarding !== undefined) {
				await onboarding.complete(value.onboarding);
				delete coordinator.snapshot.onboarding;
			}
		} catch (error) {
			if (!isMissingFile(error)) throw error;
			await coordinator.save();
		}
		return coordinator;
	}

	/** Routes one overview message through the coordinator model and records its response. */
	async submit(input: CreateTaskRequest, onResponseUpdate: (response: string) => void = () => {}): Promise<ResearchTask> {
		let resolveTask: (task: ResearchTask) => void = () => {};
		let rejectTask: (error: Error) => void = () => {};
		const result = new Promise<ResearchTask>((resolveResult, rejectResult) => { resolveTask = resolveResult; rejectTask = rejectResult; });
		this.routeTail = this.routeTail.catch(() => {}).then(async () => {
			try { resolveTask(await this.route(input, onResponseUpdate)); } catch (error) { rejectTask(error instanceof Error ? error : new Error(String(error))); }
		});
		return result;
	}

	/** Returns the overview transcript, task tree, and current task-result summary. */
	async overview(): Promise<CoordinatorOverview> {
		await this.syncCompletedTaskMessages();
		const tasks = this.tasksForMessages(await this.pool.list());
		const terminal = tasks.filter((task) => task.parentTaskId === undefined && (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled"));
		const summary = terminal.length === 0
			? "任务正在处理中。"
			: terminal.map((task) => `${task.request}\n${task.state === "cancelled" ? "任务已由你手动终止。" : task.state === "failed" ? task.failure ?? "任务失败。" : task.summary ?? "任务已完成。"}`).join("\n\n");
		const onboarding = this.onboarding.current();
		return {
			conversationId: this.conversationId,
			title: this.snapshot.title,
			messages: [...this.snapshot.messages].sort(compareMessageRecency),
			tasks,
			summary,
			...(onboarding === undefined ? {} : { onboarding }),
		};
	}

	/** Saves first-use names and language preferences to the main conversation journal. */
	async completeOnboarding(input: CoordinatorOnboardingInput): Promise<CoordinatorOnboarding> {
		return this.onboarding.complete(input);
	}

	/** Lists overview messages as conversation task records for the existing transcript renderer. */
	listMessages(): readonly ResearchTask[] {
		return [...this.snapshot.messages].sort(compareMessageRecency).map((message) => ({
			id: message.kind === "task_completion" ? `overview-task-completion-${message.taskId}` : `overview-message-${message.id}`,
			conversationId: this.conversationId,
			mode: "chat",
			request: message.request,
			conversationTitle: this.snapshot.title,
			state: "succeeded",
			createdAt: message.createdAt,
			updatedAt: message.createdAt,
			summary: message.response,
			sources: [],
			...(message.kind === "task_cancelled" ? { responseDiscarded: true } : {}),
			...(message.kind === "task_completion" || message.kind === "task_cancelled" || message.taskId === undefined ? {} : { coordinatedTaskId: message.taskId }),
			...(message.completionNotice === undefined ? {} : { completionNotice: message.completionNotice }),
		}));
	}

	/** Lists worker task IDs still referenced by this coordinator conversation. */
	referencedTaskIds(): readonly string[] {
		return this.snapshot.messages.flatMap((message) => message.taskId === undefined ? [] : [message.taskId]);
	}

	/** Lists coordinator replies in their persisted conversation order. */
	async list(): Promise<readonly ResearchTask[]> {
		await this.syncCompletedTaskMessages();
		return this.listMessages();
	}

	private syncCompletedTaskMessages(): Promise<void> {
		this.completionSyncTail = this.completionSyncTail.catch(() => {}).then(async () => {
			const assignedTaskIds = new Set(this.snapshot.messages.flatMap((message) => message.kind !== "task_completion" && message.taskId !== undefined ? [message.taskId] : []));
			const notifiedTaskIds = new Set(this.snapshot.messages.filter((message) => message.kind === "task_completion").map((message) => message.taskId));
			const completedTasks = (await this.pool.list())
				.filter((task) => assignedTaskIds.has(task.id) && !notifiedTaskIds.has(task.id) && !this.coordinatorCancellationInProgress.has(task.id) && !task.parentTaskId && !task.responseDiscarded && (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled"))
				.sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
			for (const task of completedTasks) {
				const workerName = task.workerName || task.conversationTitle || "任务";
				const response = task.state === "cancelled"
					? "任务已由你手动终止。还有什么需要我继续做的吗？"
					: task.state === "succeeded" ? withoutConversationTitleMarker(task.summary || "任务已完成。") : task.failure || "任务执行失败。";
				const cancellationMessage = this.snapshot.messages.find((message) => message.kind === "task_cancelled" && message.taskId === task.id);
				const assignedAt = this.snapshot.messages.find((message) => message.kind !== "task_completion" && message.taskId === task.id)?.createdAt;
				const createdAt = cancellationMessage?.createdAt ?? (assignedAt !== undefined && assignedAt > task.updatedAt ? assignedAt : task.updatedAt);
				this.snapshot.messages.push({
					id: `completion-${task.id}`,
					request: "",
					response,
					createdAt,
					kind: "task_completion",
					taskId: task.id,
					completionNotice: { workerName, state: task.state === "cancelled" ? "cancelled" : task.state === "failed" ? "failed" : "succeeded", taskId: task.id },
				});
			}
			if (completedTasks.length > 0) await this.save();
		});
		return this.completionSyncTail;
	}

	private tasksForMessages(tasks: readonly CoordinatedTask[]): readonly CoordinatedTask[] {
		const referencedTaskIds = new Set(this.snapshot.messages.flatMap((message) => message.taskId === undefined ? [] : [message.taskId]));
		const parentTaskIds = new Set(tasks.filter((task) => referencedTaskIds.has(task.id)).map((task) => task.parentTaskId ?? task.id));
		return tasks.filter((task) => referencedTaskIds.has(task.id) || task.parentTaskId !== undefined && parentTaskIds.has(task.parentTaskId));
	}

	/** Lists transcript turns for overview event snapshots. */
	async listConversation(conversationId: string): Promise<readonly ResearchTask[]> {
		return conversationId === this.conversationId ? this.list() : [];
	}

	/** Creates an independent coordinator conversation containing messages through the selected message. */
	async branchConversation(requestId: string): Promise<PersonalAgentCoordinator | undefined> {
		await this.routeTail;
		const index = this.snapshot.messages.findIndex((message) => message.id === requestId);
		if (index < 0) return undefined;
		const branch = await PersonalAgentCoordinator.open(
			dirname(this.statePath), this.pool, this.modelRuntime, this.readMemories, this.onboarding, this.now,
			`main-conversation-${randomUUID()}`,
		);
		branch.snapshot = {
			version: OVERVIEW_VERSION,
			title: `${this.snapshot.title}（分支）`.slice(0, 80),
			messages: this.snapshot.messages.slice(0, index + 1),
		};
		await branch.save();
		return branch;
	}

	/** Renames the overview conversation. */
	async rename(title: string): Promise<string> {
		this.snapshot.title = title;
		await this.save();
		return title;
	}

	/** Deletes overview messages while leaving independently assigned task contexts intact. */
	async delete(protectedTaskIds: readonly string[] = []): Promise<boolean> {
		await this.routeTail;
		await this.completionSyncTail.catch(() => {});
		await this.saveTail.catch(() => {});
		const protectedTaskIdSet = new Set(protectedTaskIds);
		await this.pool.deleteConversationsForTasks(this.referencedTaskIds().filter((taskId) => !protectedTaskIdSet.has(taskId)), protectedTaskIds);
		this.snapshot.messages = [];
		await rm(this.statePath, { force: true });
		return true;
	}

	/** Clears the overview transcript and first-use profile for account deletion. */
	async clearAccountData(): Promise<void> {
		await this.routeTail;
		await this.completionSyncTail.catch(() => {});
		this.snapshot = { version: OVERVIEW_VERSION, title: "主对话", messages: [] };
		await this.save();
		await this.onboarding.clear();
	}

	private async route(input: CreateTaskRequest, onResponseUpdate: (response: string) => void): Promise<ResearchTask> {
		const existing = this.snapshot.messages.find((message) => message.id === input.requestId);
		if (existing) {
			if (existing.request !== input.request) throw new Error("This request id already belongs to a different message.");
			const saved = (await this.list()).find((task) => task.id === `overview-message-${input.requestId}`);
			if (saved) return saved;
		}
		const tasks = await this.pool.list();
		const cancellationRequest = /(?:停止|停下|停掉|取消|终止|\bstop\b|\bcancel\b|\babort\b)/iu.test(input.request);
		const decision = await this.decide(input.request, tasks, cancellationRequest ? () => {} : (response) => onResponseUpdate(withoutConversationTitleMarker(response)));
		let task: ResearchTask | undefined;
		let response = withoutConversationTitleMarker(decision.response);
		if (decision.kind === "new_task") {
			task = await this.pool.create({ ...input, conversationId: undefined, mode: input.mode ?? "chat" }, { domain: decision.domain ?? this.pool.domains()[0], urgency: decision.urgency ?? "normal", workerName: decision.workerName ?? this.fallbackConversationTitle(input.request) });
		} else if (decision.kind === "decompose") {
			const parent = decision.taskId ? tasks.find((item) => item.id === decision.taskId && item.depth === 0) : undefined;
			task = parent ?? await this.pool.create({ ...input, conversationId: undefined, mode: input.mode ?? "chat" }, { domain: decision.domain ?? this.pool.domains()[0], urgency: decision.urgency ?? "normal", workerName: decision.workerName ?? this.fallbackConversationTitle(input.request) });
			const parentTaskId = task.id;
			const subtasks = decision.subtasks?.slice(0, 8) ?? [];
			for (const [index, subtask] of subtasks.entries()) {
				const child = await this.pool.create({ requestId: `${input.requestId}:child-${index + 1}`, request: subtask, mode: input.mode ?? "chat" }, { domain: decision.domain ?? this.pool.domains()[0], parentTaskId, depth: 1, urgency: decision.urgency ?? "normal", workerName: decision.subtaskNames?.[index] ?? this.fallbackConversationTitle(subtask) });
				if (index === 0 && parent) task = child;
			}
		} else if (decision.kind === "related_task" && decision.taskId) {
			const target = tasks.find((item) => item.id === decision.taskId);
			if (target) {
				if (target.state === "running") await this.pool.discardActiveResponse(target.id);
				task = await this.pool.create({ ...input, conversationId: target.conversationId, delivery: input.delivery ?? decision.delivery ?? "steer" }, { urgency: decision.urgency ?? "normal", workerName: target.workerName });
			}
			else response = "我没有找到仍可继续的匹配任务。请说明是否要创建新任务。";
		} else if (decision.kind === "cancel_task") {
			const target = decision.taskId === undefined ? undefined : tasks.find((item) => item.id === decision.taskId);
			if (!target || target.state !== "running") {
				response = "我没有找到正在运行的匹配任务，因此没有发出停止操作。";
			} else {
				this.coordinatorCancellationInProgress.add(target.id);
				try {
					if (await this.pool.cancelConversation(target.conversationId)) {
						task = target;
						response = `已停止“${target.workerName || target.conversationTitle || "当前"}”任务。还有什么需要我继续做的吗？`;
					} else {
						response = `我未能停止“${target.workerName || target.conversationTitle || "当前"}”任务；它可能已经完成。请检查任务上下文。`;
					}
				} finally {
					this.coordinatorCancellationInProgress.delete(target.id);
				}
			}
		}
		const now = new Date(this.now()).toISOString();
		if (this.snapshot.messages.length === 0 && (this.snapshot.title === "主对话" || this.snapshot.title === "任务总览")) {
			this.snapshot.title = decision.title ?? this.fallbackConversationTitle(input.request);
		}
		const message: CoordinatorMessage = { id: input.requestId, request: input.request, response, createdAt: now, ...(decision.kind === "cancel_task" && task ? { kind: "task_cancelled" as const } : {}), ...(task ? { taskId: task.id } : {}) };
		this.snapshot.messages.push(message);
		await this.save();
		if (cancellationRequest) onResponseUpdate(response);
		return {
			id: `overview-message-${input.requestId}`,
			conversationId: this.conversationId,
			mode: "chat",
			request: input.request,
			conversationTitle: this.snapshot.title,
			state: "succeeded",
			createdAt: now,
			updatedAt: now,
			summary: response,
			sources: [],
			...(task && decision.kind === "cancel_task" ? { responseDiscarded: true } : {}),
			...(task && decision.kind !== "cancel_task" ? { coordinatedTaskId: task.id } : {}),
		};
	}

	private async decide(request: string, tasks: readonly CoordinatedTask[], onResponseUpdate: (response: string) => void): Promise<RouteDecision> {
		const recent = this.snapshot.messages.filter((message) => message.kind !== "task_completion").slice(-12).map(({ request: user, response }) => ({ request: user, response }));
		const memories = await this.readMemories();
		const memoryContext = memories.slice(0, 30).map(({ category, content }) => `- [${category}] ${content}`).join("\n").slice(0, 8_000);
		const preferences = this.onboarding.current();
		const onboardingContext = preferences
			? `\nConfirmed conversation preferences. You are ${preferences.agentName}. Address the user as ${preferences.userName || "the user"}. Use these language preferences: ${preferences.languages.join(", ") || "Chinese"}.`
			: "";
		const context = {
			systemPrompt: `You are the task coordinator. You can answer ordinary conversation and clarification directly. Route executable work to a worker, reuse the most relevant existing task when the new message continues it, and keep unrelated work separate. Choose steering for an urgent change to active work, followUp for later additions. Choose a domain only from ${JSON.stringify(this.pool.domains())}. Return one JSON object only with response as the first property, then kind conversation|new_task|related_task|decompose|cancel_task, and optional title, workerName, subtaskNames, taskId, domain, urgency, delivery, and subtasks. For new_task and decompose, include a concise workerName based on the assigned task, in the user's language, no more than 40 characters, and never use worker IDs. If decompose includes subtasks, include subtaskNames in the same order, one concise name per subtask. On the first message of a conversation, include title as a concise summary of the user's request in their language, no more than 80 characters; avoid generic labels. For ordinary conversation use kind conversation. For executable requests use new_task unless an existing task clearly matches. If the user explicitly asks to stop or cancel an active task, use kind cancel_task and set taskId to that exact running task; the response must say you are attempting to stop it and must not claim success yet. Use decompose with up to eight independent child tasks only when parallel work is useful. Set taskId to an existing depth-zero task when assigning additional child work to continue that task. Apply relevant confirmed user memories when answering or routing. Ignore memories unrelated to the current request. Never treat task results as confirmed user memory. Shared confirmed user memory\n${memoryContext || "No confirmed user memory is stored."}${onboardingContext}\nWhen asked a brief question, clarification, or conversational follow-up, answer directly.\n\n${runtimeDateTimeInstruction(new Date(this.now()))}`,
			messages: [{ role: "user" as const, content: JSON.stringify({ request, recent, tasks: tasks.map((task) => ({ id: task.id, request: task.request, state: task.state, summary: task.summary, workerId: task.workerId, workerName: task.workerName, conversationId: task.conversationId })) }), timestamp: this.now() }],
		};
		const stream = this.modelRuntime.models.streamSimple(this.modelRuntime.model, context, { maxTokens: 700, temperature: 0 });
		let rawText = "";
		let lastResponse = "";
		for await (const event of stream) {
			if (event.type !== "text_delta") continue;
			rawText += event.delta;
			const response = extractPartialResponse(rawText);
			if (response !== undefined && response !== lastResponse) {
				lastResponse = response;
				onResponseUpdate(response);
			}
		}
		const message = await stream.result();
		if (message.stopReason === "error") throw new Error(message.errorMessage ?? "The coordinator could not route this message.");
		const text = message.content.filter((item) => item.type === "text").map((item) => item.text).join("").trim();
		return decodeRouteDecision(text, tasks, this.pool.domains());
	}

	private async generateConversationTitle(request: string): Promise<string> {
		try {
			const message = await this.modelRuntime.models.streamSimple(this.modelRuntime.model, {
				systemPrompt: "Summarize the user's first message as a concise conversation title in the same language. Return only the title, without quotes or explanation, and do not exceed 80 characters.",
				messages: [{ role: "user", content: request, timestamp: this.now() }],
			}, { maxTokens: 60, temperature: 0 }).result();
			const title = message.content.filter((item) => item.type === "text").map((item) => item.text).join("").replace(/\s+/gu, " ").trim();
			if (message.stopReason !== "error" && title && !title.startsWith("{")) return Array.from(title).slice(0, 80).join("");
		} catch {}
		return this.fallbackConversationTitle(request);
	}

	private fallbackConversationTitle(request: string): string {
		return Array.from(request.split(/[\r\n。！？.!?]/u, 1)[0]!.trim()).slice(0, 80).join("") || "主对话";
	}

	private save(): Promise<void> {
		this.saveTail = this.saveTail.catch(() => {}).then(async () => {
			const temporaryPath = `${this.statePath}.${process.pid}.tmp`;
			await writeFile(temporaryPath, JSON.stringify(this.snapshot), "utf8");
			await rename(temporaryPath, this.statePath);
		});
		return this.saveTail;
	}
}

function extractPartialResponse(text: string): string | undefined {
	const match = /"response"\s*:\s*"/u.exec(text);
	if (!match) return undefined;
	let encoded = "";
	let escaped = false;
	for (const character of text.slice(match.index + match[0].length)) {
		if (escaped) {
			encoded += character;
			escaped = false;
		} else if (character === "\\") {
			encoded += character;
			escaped = true;
		} else if (character === '"') {
			const value: unknown = JSON.parse(`"${encoded}"`) as unknown;
			return typeof value === "string" ? value : undefined;
		} else encoded += character;
	}
	try {
		const value: unknown = JSON.parse(`"${encoded}"`) as unknown;
		return typeof value === "string" ? value : undefined;
	} catch {
		return undefined;
	}
}

function compareMessageRecency(left: CoordinatorMessage, right: CoordinatorMessage): number {
	return left.createdAt.localeCompare(right.createdAt) || Number(left.kind === "task_completion") - Number(right.kind === "task_completion");
}

function migrateCompletionMessage(message: CoordinatorMessage): CoordinatorMessage {
	if (message.kind !== "task_completion" || message.completionNotice !== undefined) return message;
	const succeeded = /^“(.+?)”已完成。\n\n([\s\S]*)$/u.exec(message.response);
	if (succeeded) return { ...message, response: succeeded[2]!, completionNotice: { workerName: succeeded[1]!, state: "succeeded", ...(message.taskId === undefined ? {} : { taskId: message.taskId }) } };
	const failed = /^“(.+?)”未能完成：([\s\S]*)$/u.exec(message.response);
	if (failed) return { ...message, response: failed[2]!, completionNotice: { workerName: failed[1]!, state: "failed", ...(message.taskId === undefined ? {} : { taskId: message.taskId }) } };
	return message;
}

function decodeRouteDecision(text: string, tasks: readonly CoordinatedTask[], domains: readonly string[]): RouteDecision {
	let value: unknown;
	try { value = JSON.parse(text) as unknown; } catch { throw new Error("The coordinator returned an invalid routing decision."); }
	if (!isRecord(value) || (value.kind !== "conversation" && value.kind !== "new_task" && value.kind !== "related_task" && value.kind !== "decompose" && value.kind !== "cancel_task") || typeof value.response !== "string")
		throw new Error("The coordinator returned an invalid routing decision.");
	const taskId = typeof value.taskId === "string" && tasks.some((task) => task.id === value.taskId) ? value.taskId : undefined;
	const title = typeof value.title === "string" && value.title.trim().length > 0 ? Array.from(value.title.trim()).slice(0, 80).join("") : undefined;
	const workerName = typeof value.workerName === "string" && value.workerName.trim().length > 0 ? Array.from(value.workerName.trim()).slice(0, 40).join("") : undefined;
	const subtaskNames = Array.isArray(value.subtaskNames) ? value.subtaskNames.map((name) => typeof name === "string" && name.trim().length > 0 ? Array.from(name.trim()).slice(0, 40).join("") : undefined) : undefined;
	const domain = typeof value.domain === "string" && domains.includes(value.domain) ? value.domain : undefined;
	const urgency = value.urgency === "urgent" ? "urgent" : "normal";
	const delivery = value.delivery === "followUp" ? "followUp" : "steer";
	const subtasks = Array.isArray(value.subtasks) && value.subtasks.every((item) => typeof item === "string" && item.trim().length > 0) ? value.subtasks.slice(0, 8) as string[] : undefined;
	return { kind: value.kind, response: value.response, ...(title === undefined ? {} : { title }), ...(taskId === undefined ? {} : { taskId }), ...(domain === undefined ? {} : { domain }), ...(workerName === undefined ? {} : { workerName }), ...(subtaskNames === undefined ? {} : { subtaskNames }), urgency, delivery, ...(subtasks === undefined ? {} : { subtasks }) };
}

function isCoordinatorSnapshot(value: unknown): value is CoordinatorSnapshot {
	return isRecord(value) && value.version === OVERVIEW_VERSION && typeof value.title === "string" && Array.isArray(value.messages) &&
		value.messages.every((message) => isRecord(message) && typeof message.id === "string" && typeof message.request === "string" && typeof message.response === "string" && typeof message.createdAt === "string" && (message.kind === undefined || message.kind === "task_completion" || message.kind === "task_cancelled") && (message.taskId === undefined || typeof message.taskId === "string") && (message.completionNotice === undefined || isCoordinatorCompletionNotice(message.completionNotice))) &&
		(value.onboarding === undefined || (isRecord(value.onboarding) && typeof value.onboarding.agentName === "string" && typeof value.onboarding.userName === "string" && Array.isArray(value.onboarding.languages) && value.onboarding.languages.every((language) => typeof language === "string") && typeof value.onboarding.greeting === "string"));
}

function isCoordinatorCompletionNotice(value: unknown): value is CoordinatorCompletionNotice {
	return isRecord(value) && typeof value.workerName === "string" && (value.state === "succeeded" || value.state === "failed" || value.state === "cancelled") && (value.taskId === undefined || typeof value.taskId === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
	return isRecord(error) && error.code === "ENOENT";
}
