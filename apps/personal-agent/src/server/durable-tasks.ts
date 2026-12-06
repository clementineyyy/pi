// Adapts pi-durable conversations and submissions to the browser task contract.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Storage } from "@earendil-works/pi-durable";
import {
	createRegistry,
	defineDocFamily,
	Harness,
	type Conversation,
	type ConversationId,
	type EntryRecord,
	type Cursor,
	type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type {
	ProactiveCadence,
	ProactiveOccurrence,
	ProactiveTask,
	ProactiveTaskState,
	ResearchTask,
	TaskMode,
	TaskSource,
} from "../shared/contracts.ts";
import type { ModelRuntime } from "./model.ts";
import {
	createDurableMcpPublicSearchExtension,
	type McpSearchConfiguration,
} from "./search.ts";
import { openMysqlStorage } from "./mysql-storage.ts";
import { PcCommandBroker } from "./pc-companion.ts";
import { createPcCompanionExtension } from "./pc-companion-tool.ts";
import { nextOccurrenceAt } from "./recurrence.ts";
import { isPermanentProactiveFailure, MAX_PROACTIVE_RETRIES, proactiveRepairRequest, proactiveResultFingerprint } from "./proactive-reliability.ts";
import { openPersonalAgentSessionArchive, type PersonalAgentSessionArchive } from "./session-archive.ts";
import { openPersonalAgentSessionIndex, type PersonalAgentConversationSummary, type PersonalAgentSessionIndex } from "./session-index.ts";

const USER_ENTRY_KIND = "personal-agent.user";
const PAGE_SIZE = 256;

type PersonalAgentTaskMetadata = {
	request: string;
	mode: TaskMode;
	submittedAt: string;
};

type ProactiveTaskRecord = {
	id: string;
	kind: "scheduled" | "monitoring";
	request: string;
	mode: TaskMode;
	runAt: string;
	initialRunAt: string;
	cadence?: ProactiveCadence;
	timeZone: string;
	state: ProactiveTaskState;
	createdAt: string;
	updatedAt: string;
	pausedUntil: string;
	conversationId: string;
	summary: string;
	failure: string;
	sources: TaskSource[];
	currentOccurrenceRequestId: string;
	currentOccurrenceStartedAt: string;
	currentOccurrenceCancelled: boolean;
	currentOccurrenceHistorySuppressed: boolean;
	lastConsumedOccurrenceRequestId: string;
	currentMonitorEventKey: string;
	currentOccurrenceId: string;
	occurrenceSequence: number;
	retryCount: number;
	currentOccurrenceDeadlineAt: string;
	needsAttention: boolean;
	quietPeriodMs: number;
	lastMeaningfulFingerprint: string;
	pendingNotificationSummaries: string[];
	pendingNotificationOccurrenceIds: string[];
	notificationDueAt: string;
	notifications: ProactiveNotificationRecord[];
};

type ProactiveNotificationRecord = {
	id: string;
	createdAt: string;
	summary: string;
	occurrenceIds: string[];
};

type ProactiveMonitorEventRecord = {
	taskId: string;
	key: string;
	source: string;
	eventId: string;
	contentHash: string;
	content: string;
	acceptedAt: string;
	state: "pending" | "processing" | "completed";
};

type ProactiveOccurrenceRecord = {
	taskId: string;
	id: string;
	scheduledAt: string;
	startedAt: string;
	completedAt: string;
	state: "succeeded" | "failed" | "cancelled";
	conversationId: string;
	summary: string;
	sources: TaskSource[];
	failure: string;
};

type DeletedConversationRecord = { deleted: boolean };

const PersonalAgentTaskMetadata = defineDocFamily<PersonalAgentTaskMetadata, string>({
	kind: "personal-agent.task",
	version: 1,
	family: true,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ request: "", mode: "chat", submittedAt: "" }),
	checkpointWhen: () => true,
});

const ProactiveTaskDocuments = defineDocFamily<ProactiveTaskRecord, string>({
	kind: "personal-agent.proactive-task",
	version: 1,
	family: true,
	scope: "session",
	initial: (id) => ({
		id,
		kind: "scheduled",
		request: "",
		mode: "chat",
		runAt: "",
		initialRunAt: "",
		timeZone: "UTC",
		state: "scheduled",
		createdAt: "",
		updatedAt: "",
		pausedUntil: "",
		conversationId: "",
		summary: "",
		failure: "",
		sources: [],
		currentOccurrenceRequestId: "",
		currentOccurrenceStartedAt: "",
		currentOccurrenceCancelled: false,
		currentOccurrenceHistorySuppressed: false,
		lastConsumedOccurrenceRequestId: "",
		currentMonitorEventKey: "",
		currentOccurrenceId: "",
		occurrenceSequence: 0,
		retryCount: 0,
		currentOccurrenceDeadlineAt: "",
		needsAttention: false,
		quietPeriodMs: 0,
		lastMeaningfulFingerprint: "",
		pendingNotificationSummaries: [],
		pendingNotificationOccurrenceIds: [],
		notificationDueAt: "",
		notifications: [],
	}),
	checkpointWhen: () => true,
});

const ProactiveMonitorEventDocuments = defineDocFamily<ProactiveMonitorEventRecord, string>({
	kind: "personal-agent.proactive-monitor-event",
	version: 1,
	family: true,
	scope: "session",
	initial: (key) => ({ taskId: "", key, source: "", eventId: "", contentHash: "", content: "", acceptedAt: "", state: "pending" }),
	checkpointWhen: () => true,
});

const ProactiveOccurrenceDocuments = defineDocFamily<ProactiveOccurrenceRecord, string>({
	kind: "personal-agent.proactive-occurrence",
	version: 1,
	family: true,
	scope: "session",
	initial: () => ({
		taskId: "",
		id: "",
		scheduledAt: "",
		startedAt: "",
		completedAt: "",
		state: "failed",
		conversationId: "",
		summary: "",
		sources: [],
		failure: "",
	}),
	checkpointWhen: () => true,
});

const DeletedConversationDocuments = defineDocFamily<DeletedConversationRecord, string>({
	kind: "personal-agent.deleted-conversation",
	version: 1,
	family: true,
	scope: "session",
	initial: () => ({ deleted: false }),
	checkpointWhen: () => true,
});

export type DurableTaskServiceOptions = {
	readonly storage?: Storage;
	readonly storagePath?: string;
	readonly databaseUrl?: string;
	readonly sessionArchiveDir?: string;
	readonly pcCommandBroker?: PcCommandBroker;
	readonly now?: () => number;
	readonly schedulerIntervalMs?: number;
	readonly proactiveTimeoutMs?: Partial<Record<TaskMode, number>>;
};

/** Opens the persistent pi-durable runtime and its browser task adapter. */
export async function openDurableTaskService(
	modelRuntime: ModelRuntime,
	searchConfiguration: McpSearchConfiguration | undefined,
	options: DurableTaskServiceOptions = {},
): Promise<DurableTaskService> {
	const sessionArchiveDir = resolve(options.sessionArchiveDir ?? ".personal-agent-data/sessions");
	const sessionIndex = await openPersonalAgentSessionIndex(sessionArchiveDir, process.cwd());
	const registry = createRegistry();
	let searchExtension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined;
	if (searchConfiguration) {
		try {
			searchExtension = await createDurableMcpPublicSearchExtension(searchConfiguration, async () => {});
		} catch {
			// Keep the cloud service available when the optional search source is temporarily offline.
		}
	}
	if (searchExtension) registry.install(searchExtension);
	const pcCompanionExtension = options.pcCommandBroker ? createPcCompanionExtension(options.pcCommandBroker) : undefined;
	if (pcCompanionExtension) registry.install(pcCompanionExtension);
	let harness: Harness | undefined;
	try {
		const storage = options.storage ?? (options.databaseUrl
			? await openMysqlStorage(options.databaseUrl, BACKGROUND_CONTEXT)
			: await openSqliteStorage(options.storagePath));
		harness = await Harness.open(
			storage,
			{
				models: modelRuntime.models,
				registry,
				settings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 2_000 } },
			},
			BACKGROUND_CONTEXT,
		);
		const service = new DurableTaskService(
			harness,
			storage,
			modelRuntime,
			registry,
			searchConfiguration,
			searchExtension,
			options.pcCommandBroker,
			pcCompanionExtension,
			sessionIndex,
			options,
		);
		await service.restoreProactiveTasks();
		harness.resume();
		service.startScheduler();
		return service;
	} catch (error) {
		if (harness) await harness.close(BACKGROUND_CONTEXT).catch(() => {});
		sessionIndex.close();
		throw error;
	}
}

/** Executes and reads browser tasks through the durable conversation store. */
export class DurableTaskService {
	private readonly harness: Harness;
	private readonly storage: Storage;
	private readonly modelRuntime: ModelRuntime;
	private readonly registry: ReturnType<typeof createRegistry>;
	private readonly searchConfiguration: McpSearchConfiguration | undefined;
	private readonly pcCommandBroker: PcCommandBroker | undefined;
	private readonly pcCompanionExtension: ReturnType<typeof createPcCompanionExtension> | undefined;
	private readonly now: () => number;
	private readonly schedulerIntervalMs: number;
	private readonly proactiveTimeoutMs: Record<TaskMode, number>;
	private readonly sessionArchiveDir: string;
	private readonly sessionIndex: PersonalAgentSessionIndex;
	private readonly sessionArchives = new Map<string, PersonalAgentSessionArchive>();
	private readonly activeProactiveTasks = new Set<string>();
	private readonly activeProactiveSchedules = new Map<string, { readonly signature: string; readonly task: Promise<ProactiveTask> }>();
	private schedulerTimer: NodeJS.Timeout | undefined;
	private readonly activeRequests = new Map<string, { readonly signature: string; readonly task: Promise<ResearchTask> }>();
	private searchExtension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined;
	private searchExtensionPromise: Promise<void> | undefined;
	private searchRetryTimer: NodeJS.Timeout | undefined;

	constructor(
		harness: Harness,
		storage: Storage,
		modelRuntime: ModelRuntime,
		registry: ReturnType<typeof createRegistry>,
		searchConfiguration: McpSearchConfiguration | undefined,
		searchExtension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined,
		pcCommandBroker: PcCommandBroker | undefined,
		pcCompanionExtension: ReturnType<typeof createPcCompanionExtension> | undefined,
		sessionIndex: PersonalAgentSessionIndex,
		options: DurableTaskServiceOptions,
	) {
		this.harness = harness;
		this.storage = storage;
		this.modelRuntime = modelRuntime;
		this.registry = registry;
		this.searchConfiguration = searchConfiguration;
		this.pcCommandBroker = pcCommandBroker;
		this.pcCompanionExtension = pcCompanionExtension;
		this.now = options.now ?? Date.now;
		this.schedulerIntervalMs = options.schedulerIntervalMs ?? 1_000;
		this.proactiveTimeoutMs = { chat: options.proactiveTimeoutMs?.chat ?? 120_000, research: options.proactiveTimeoutMs?.research ?? 300_000 };
		this.sessionArchiveDir = resolve(options.sessionArchiveDir ?? ".personal-agent-data/sessions");
		this.sessionIndex = sessionIndex;
		this.searchExtension = searchExtension;
		if (searchConfiguration && !searchExtension) {
			this.searchRetryTimer = setInterval(() => {
				void this.ensureSearchExtension().catch(() => {});
			}, 30_000);
			this.searchRetryTimer.unref();
		}
	}

	/** Starts proactive scheduling after session indexing and task recovery have completed. */
	startScheduler(): void {
		this.schedulerTimer = setInterval(() => {
			void this.processProactiveTasks().catch((error: unknown) => console.error("Personal agent proactive task scheduler failed:", error));
		}, this.schedulerIntervalMs);
		this.schedulerTimer.unref();
	}

	/** Persists a one-time task definition before acknowledging it and returns its current state. */
	async schedule(
		request: string,
		mode: TaskMode,
		requestId: string,
		runAt: string,
		cadence?: ProactiveCadence,
		timeZone = "UTC",
		quietPeriodMs = 0,
	): Promise<ProactiveTask> {
		const signature = JSON.stringify([request, mode, runAt, cadence ?? null, timeZone, quietPeriodMs]);
		const active = this.activeProactiveSchedules.get(requestId);
		if (active) {
			if (active.signature !== signature) throw new Error("This request id already belongs to a different proactive task.");
			return active.task;
		}
		const task = this.createProactiveTask(request, mode, requestId, runAt, cadence, timeZone, quietPeriodMs);
		this.activeProactiveSchedules.set(requestId, { signature, task });
		try {
			return await task;
		} finally {
			this.activeProactiveSchedules.delete(requestId);
		}
	}

	/** Creates a durable continuous monitoring task that waits for source events. */
	async createMonitoring(request: string, mode: TaskMode, requestId: string, quietPeriodMs = 0): Promise<ProactiveTask> {
		const signature = JSON.stringify([request, mode, "monitoring", quietPeriodMs]);
		const active = this.activeProactiveSchedules.get(requestId);
		if (active) {
			if (active.signature !== signature) throw new Error("This request id already belongs to a different proactive task.");
			return active.task;
		}
		const task = this.createProactiveMonitoring(request, mode, requestId, quietPeriodMs);
		this.activeProactiveSchedules.set(requestId, { signature, task });
		try {
			return await task;
		} finally {
			this.activeProactiveSchedules.delete(requestId);
		}
	}

	/** Persists one source event before acknowledging it and deduplicates exact content repeats. */
	async acceptMonitorEvent(taskId: string, source: string, eventId: string, content: string): Promise<"accepted" | "duplicate"> {
		const task = await this.readProactiveTask(taskId);
		if (!task) throw new Error("Proactive task not found.");
		if (task.kind !== "monitoring") throw new Error("This task is not a monitoring task.");
		if (task.state === "deleted" || task.state === "cancelled") throw new Error("This monitoring task is not active.");
		if (task.state === "paused") throw new Error("This monitoring task is paused.");
		const contentHash = createHash("sha256").update(content).digest("hex");
		const key = monitorEventKey(taskId, source, eventId, contentHash);
		if (await this.readMonitorEvent(key)) return "duplicate";
		const event: ProactiveMonitorEventRecord = {
			taskId,
			key,
			source,
			eventId,
			contentHash,
			content,
			acceptedAt: new Date(this.now()).toISOString(),
			state: "pending",
		};
		await this.harness.commit(async (tx) => {
			const document = await tx.doc(ProactiveMonitorEventDocuments, key, key);
			Object.assign(document, event);
		}, BACKGROUND_CONTEXT);
		void this.processProactiveTasks();
		return "accepted";
	}

	private async createProactiveTask(
		request: string,
		mode: TaskMode,
		requestId: string,
		runAt: string,
		cadence: ProactiveCadence | undefined,
		timeZone: string,
		quietPeriodMs: number,
	): Promise<ProactiveTask> {
		const existing = await this.readProactiveTask(requestId);
		if (existing) {
			if (
				existing.request !== request ||
				existing.mode !== mode ||
				(existing.initialRunAt || existing.runAt) !== runAt ||
				JSON.stringify(existing.cadence ?? null) !== JSON.stringify(cadence ?? null) ||
				existing.timeZone !== timeZone ||
				(existing.quietPeriodMs ?? 0) !== quietPeriodMs
			)
				throw new Error("This request id already belongs to a different proactive task.");
			return existing;
		}
		if (await this.findRequest(requestId))
			throw new Error("This request id already belongs to a different task.");
		if (mode === "research") await this.ensureSearchExtension();
		const conversation = await this.getOrCreateConversation(undefined);
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
				extensions: [
					...(mode === "research" && this.searchExtension ? [this.searchExtension] : []),
					...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
				],
				instructions: instructionsFor(mode),
			},
			BACKGROUND_CONTEXT,
		);
		const timestamp = new Date(this.now()).toISOString();
		const scheduled: ProactiveTaskRecord = {
			id: requestId,
			kind: "scheduled",
			request,
			mode,
			runAt,
			initialRunAt: runAt,
			...(cadence ? { cadence } : {}),
			timeZone,
			state: "scheduled",
			createdAt: timestamp,
			updatedAt: timestamp,
			pausedUntil: "",
			conversationId: String(conversation.id),
			summary: "",
			failure: "",
			sources: [],
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			lastConsumedOccurrenceRequestId: "",
			currentMonitorEventKey: "",
			currentOccurrenceId: "",
			occurrenceSequence: 0,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			needsAttention: false,
			quietPeriodMs,
			lastMeaningfulFingerprint: "",
			pendingNotificationSummaries: [],
			pendingNotificationOccurrenceIds: [],
			notificationDueAt: "",
			notifications: [],
		};
		await this.writeProactiveTask(scheduled);
		if (Date.parse(runAt) <= this.now()) void this.processProactiveTasks();
		return publicProactiveTask(scheduled);
	}

	private async createProactiveMonitoring(request: string, mode: TaskMode, requestId: string, quietPeriodMs: number): Promise<ProactiveTask> {
		const existing = await this.readProactiveTask(requestId);
		if (existing) {
			if (existing.request !== request || existing.mode !== mode || existing.kind !== "monitoring" || (existing.quietPeriodMs ?? 0) !== quietPeriodMs)
				throw new Error("This request id already belongs to a different proactive task.");
			return publicProactiveTask(existing);
		}
		if (await this.findRequest(requestId)) throw new Error("This request id already belongs to a different task.");
		if (mode === "research") await this.ensureSearchExtension();
		const conversation = await this.getOrCreateConversation(undefined);
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
				extensions: [
					...(mode === "research" && this.searchExtension ? [this.searchExtension] : []),
					...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
				],
				instructions: instructionsFor(mode),
			},
			BACKGROUND_CONTEXT,
		);
		const timestamp = new Date(this.now()).toISOString();
		const monitoring: ProactiveTaskRecord = {
			id: requestId,
			kind: "monitoring",
			request,
			mode,
			runAt: "",
			initialRunAt: "",
			timeZone: "UTC",
			state: "scheduled",
			createdAt: timestamp,
			updatedAt: timestamp,
			pausedUntil: "",
			conversationId: String(conversation.id),
			summary: "",
			failure: "",
			sources: [],
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			lastConsumedOccurrenceRequestId: "",
			currentMonitorEventKey: "",
			currentOccurrenceId: "",
			occurrenceSequence: 0,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			needsAttention: false,
			quietPeriodMs,
			lastMeaningfulFingerprint: "",
			pendingNotificationSummaries: [],
			pendingNotificationOccurrenceIds: [],
			notificationDueAt: "",
			notifications: [],
		};
		await this.writeProactiveTask(monitoring);
		return publicProactiveTask(monitoring);
	}

	/** Returns one durable proactive task by its request id. */
	getProactiveTask(id: string): Promise<ProactiveTask | undefined> {
		return this.readProactiveTask(id).then((task) => task && publicProactiveTask(task));
	}

	/** Returns append-only execution outcomes for one proactive task in completion order. */
	async listProactiveTaskHistory(id: string): Promise<readonly ProactiveOccurrence[]> {
		if (!(await this.readProactiveTask(id))) return [];
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-occurrence" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readProactiveOccurrence(record.key)] : []));
		return values
			.filter((value): value is ProactiveOccurrenceRecord => value !== undefined && value.taskId === id)
			.sort((left, right) => left.completedAt.localeCompare(right.completedAt))
			.map(publicProactiveOccurrence);
	}

	/** Lists the durable proactive task definitions in creation order. */
	async listProactiveTasks(): Promise<readonly ProactiveTask[]> {
		const records = await this.readProactiveTasks();
		return records.sort((left, right) => left.createdAt.localeCompare(right.createdAt)).map(publicProactiveTask);
	}

	/** Pauses a proactive task, optionally until the supplied ISO time. */
	async pauseProactiveTask(id: string, resumeAt?: string): Promise<ProactiveTask | undefined> {
		const task = await this.readProactiveTask(id);
		if (!task) return undefined;
		if (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled" || task.state === "deleted") return publicProactiveTask(task);
		const updated = { ...task, state: "paused" as const, pausedUntil: resumeAt ?? "", updatedAt: new Date(this.now()).toISOString() };
		await this.writeProactiveTask(updated);
		return publicProactiveTask(updated);
	}

	/** Resumes a paused proactive task and skips recurrence times that have passed. */
	async resumeProactiveTask(id: string): Promise<ProactiveTask | undefined> {
		const task = await this.readProactiveTask(id);
		if (!task) return undefined;
		if (task.state !== "paused") return publicProactiveTask(task);
		const retryFailedOneTime = task.kind === "scheduled" && !task.cadence && task.needsAttention;
		const runAt = retryFailedOneTime
			? new Date(this.now()).toISOString()
			: task.cadence && Date.parse(task.runAt) <= this.now() ? nextFutureOccurrence(task, this.now()) : task.runAt;
		const updated = {
			...task,
			state: "scheduled" as const,
			runAt,
			pausedUntil: "",
			...(retryFailedOneTime ? { occurrenceSequence: (task.occurrenceSequence ?? 0) + 1 } : {}),
			...(task.needsAttention ? { needsAttention: false } : {}),
			updatedAt: new Date(this.now()).toISOString(),
		};
		await this.writeProactiveTask(updated);
		return publicProactiveTask(updated);
	}

	/** Cancels the current or next occurrence of a proactive task. */
	async cancelProactiveOccurrence(id: string): Promise<ProactiveTask | undefined> {
		let task = await this.readProactiveTask(id);
		if (!task) return undefined;
		if (task.kind === "monitoring") return undefined;
		if (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled" || task.state === "deleted") return publicProactiveTask(task);
		if (task.currentOccurrenceRequestId && this.activeProactiveTasks.has(task.id)) {
			const occurrenceRequestId = task.currentOccurrenceRequestId;
			while (this.activeProactiveTasks.has(task.id)) await new Promise((resolve) => setTimeout(resolve, 5));
			task = await this.readProactiveTask(id);
			if (!task) return undefined;
			if (task.currentOccurrenceRequestId !== occurrenceRequestId) return publicProactiveTask(task);
		}
		if (task.currentOccurrenceRequestId) {
			const current = await this.findRequest(task.currentOccurrenceRequestId);
			if (current?.task.state === "succeeded" || current?.task.state === "failed") return publicProactiveTask(task);
			if (task.currentOccurrenceStartedAt || current?.task.state === "running") {
				const conversation = await this.conversation(task.conversationId);
				if (conversation) await conversation.abort(BACKGROUND_CONTEXT);
				const updated = { ...task, currentOccurrenceCancelled: true, updatedAt: new Date(this.now()).toISOString() };
				await this.writeProactiveTask(updated);
				return publicProactiveTask(updated);
			}
			if (current) {
				const conversation = await this.conversation(task.conversationId);
				if (conversation) await conversation.abort(BACKGROUND_CONTEXT);
				const updated = { ...task, currentOccurrenceHistorySuppressed: true, updatedAt: new Date(this.now()).toISOString() };
				await this.writeProactiveTask(updated);
				return publicProactiveTask(updated);
			}
			const updated = {
				...task,
				currentOccurrenceRequestId: "",
				currentOccurrenceStartedAt: "",
				currentOccurrenceDeadlineAt: "",
				currentOccurrenceId: "",
				currentOccurrenceHistorySuppressed: false,
				lastConsumedOccurrenceRequestId: task.currentOccurrenceRequestId,
				runAt: task.cadence ? nextFutureOccurrence(task, this.now()) : task.runAt,
				state: task.state === "paused" ? "paused" as const : task.cadence ? "scheduled" as const : "cancelled" as const,
				updatedAt: new Date(this.now()).toISOString(),
			};
			await this.writeProactiveTask(updated);
			return publicProactiveTask(updated);
		}
		const updated = { ...task, lastConsumedOccurrenceRequestId: occurrenceRequestIdFor(task), state: task.cadence ? "scheduled" as const : "cancelled" as const, updatedAt: new Date(this.now()).toISOString() };
		if (task.cadence) updated.runAt = nextOccurrenceAt(task.runAt, task.cadence, task.timeZone);
		await this.writeProactiveTask(updated);
		return publicProactiveTask(updated);
	}

	/** Soft deletes a task while retaining its durable definition and history. */
	async deleteProactiveTask(id: string): Promise<ProactiveTask | undefined> {
		const task = await this.readProactiveTask(id);
		if (!task) return undefined;
		const updated = { ...task, state: "deleted" as const, updatedAt: new Date(this.now()).toISOString() };
		await this.writeProactiveTask(updated);
		if (task.currentOccurrenceStartedAt) {
			const conversation = await this.conversation(task.conversationId);
			if (conversation) await conversation.abort(BACKGROUND_CONTEXT);
		}
		return publicProactiveTask(updated);
	}

	/** Restores persisted due and future proactive tasks before the service starts accepting requests. */
	async restoreProactiveTasks(): Promise<void> {
		await this.processProactiveTasks();
	}

	/** Accepts an input once and returns its durable submission as a browser task. */
	async create(
		request: string,
		mode: TaskMode,
		requestId: string,
		requestedConversationId?: string,
	): Promise<ResearchTask> {
		const signature = JSON.stringify([request, mode, requestedConversationId ?? null]);
		const active = this.activeRequests.get(requestId);
		if (active) {
			if (active.signature !== signature) throw new Error("This request id already belongs to a different message.");
			return active.task;
		}
		const task = this.createTask(request, mode, requestId, requestedConversationId);
		this.activeRequests.set(requestId, { signature, task });
		try {
			return await task;
		} finally {
			this.activeRequests.delete(requestId);
		}
	}

	private async createTask(
		request: string,
		mode: TaskMode,
		requestId: string,
		requestedConversationId: string | undefined,
	): Promise<ResearchTask> {
		const duplicate = await this.findRequest(requestId);
		if (duplicate) {
			const task = duplicate.task;
			if (
				task?.request === request &&
				task.mode === mode &&
				(requestedConversationId === undefined || task.conversationId === requestedConversationId)
			) {
				await this.archiveAcceptedTask(task);
				return task;
			}
			throw new Error("This request id already belongs to a different message.");
		}
		if (mode === "research") await this.ensureSearchExtension();
		const conversation = await this.getOrCreateConversation(requestedConversationId);
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
			extensions: [
				...(mode === "research" && this.searchExtension ? [this.searchExtension] : []),
				...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
			],
				instructions: instructionsFor(mode),
			},
			BACKGROUND_CONTEXT,
		);
		const submittedAt = new Date().toISOString();
		await this.archiveAcceptedSubmission(String(conversation.id), requestId, request, mode, submittedAt);
		await conversation.commit(async (tx) => {
			const metadata = await tx.doc(PersonalAgentTaskMetadata, conversation.id, requestId, requestId);
			metadata.request = request;
			metadata.mode = mode;
			metadata.submittedAt = submittedAt;
			await conversation.submit(tx, {
				type: "input",
				content: request,
				requestId,
				whenBusy: "reject",
				entry: { kind: USER_ENTRY_KIND, data: { mode, submittedAt, requestId } },
			});
		}, BACKGROUND_CONTEXT);
		const found = await this.findRequest(requestId);
		const task = found?.task;
		if (!task) throw new Error("The durable submission was accepted but its task record could not be read.");
		return task;
	}

	private async archiveAcceptedTask(task: ResearchTask): Promise<void> {
		await this.archiveAcceptedSubmission(task.conversationId, task.id, task.request, task.mode, task.createdAt);
	}

	private async archiveAcceptedSubmission(
		conversationId: string,
		requestId: string,
		request: string,
		mode: TaskMode,
		submittedAt: string,
	): Promise<void> {
		let archive = this.sessionArchives.get(conversationId);
		if (!archive) {
			archive = openPersonalAgentSessionArchive({
				cwd: process.cwd(),
				sessionDir: this.sessionArchiveDir,
				conversationId,
				sessionPath: this.sessionIndex.sessionPath(conversationId),
			});
			this.sessionArchives.set(conversationId, archive);
		}
		archive.append({
			type: "submission.accepted",
			eventId: `submission:${requestId}`,
			requestId,
			mode,
			request,
			submittedAt,
		});
		this.sessionIndex.upsert(archive.snapshot());
	}

	/** Lists the session metadata currently available in the rebuildable SQLite projection. */
	listConversations(): readonly PersonalAgentConversationSummary[] {
		return this.sessionIndex.list();
	}

	/** Returns one task by its stable browser request id. */
	async get(id: string): Promise<ResearchTask | undefined> {
		return (await this.findRequest(id))?.task;
	}

	/** Lists every task across the durable conversations. */
	async list(): Promise<readonly ResearchTask[]> {
		const conversations = await this.scanConversations();
		const groups = await Promise.all(conversations.map((item) => this.listConversation(String(item.id))));
		return groups.flat().sort((left, right) => right.createdAt.localeCompare(left.createdAt));
	}

	/** Lists one conversation's tasks in creation order. */
	async listConversation(conversationId: string): Promise<readonly ResearchTask[]> {
		if (await this.isConversationDeleted(conversationId)) return [];
		const conversation = await this.conversation(conversationId);
		if (!conversation) return [];
		const entries = await this.scanEntries(conversation);
		const requestIds = new Set(entries.filter(isPersonalAgentInput).flatMap((entry) => {
			const requestId = requestIdFrom(entry);
			return requestId === undefined ? [] : [requestId];
		}));
		const tasks = await Promise.all([...requestIds].map(async (requestId) => {
			const metadata = await this.harness.snapshot(PersonalAgentTaskMetadata, conversation.id, requestId, BACKGROUND_CONTEXT);
			if (!metadata) return undefined;
			const submission = await this.harness.commit(
				(tx) => tx.submissionByRequest(conversation.id, requestId),
				BACKGROUND_CONTEXT,
			);
			if (!submission) return undefined;
			return this.taskFromMetadata(conversation, requestId, metadata, submission);
		}));
		return tasks.filter((task): task is ResearchTask => task !== undefined);
	}

	/** Cancels all current work owned by one conversation and waits for its durable tasks to settle. */
	async cancelConversation(conversationId: string): Promise<boolean> {
		const conversation = await this.conversation(conversationId);
		if (!conversation) return false;
		await conversation.abort(BACKGROUND_CONTEXT);
		return true;
	}

	/** Hides a conversation and its tasks from all personal-agent APIs after stopping active work. */
	async deleteConversation(conversationId: string): Promise<boolean> {
		const conversation = await this.conversation(conversationId);
		if (!conversation || await this.isConversationDeleted(conversationId)) return false;
		await conversation.abort(BACKGROUND_CONTEXT);
		await this.harness.commit(async (tx) => {
			const deleted = await tx.doc(DeletedConversationDocuments, conversationId, conversationId);
			deleted.deleted = true;
		}, BACKGROUND_CONTEXT);
		return true;
	}

	/** Closes the durable harness, its storage, and the disposable session index. */
	async close(): Promise<void> {
		if (this.schedulerTimer) clearInterval(this.schedulerTimer);
		if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
		await this.harness.close(BACKGROUND_CONTEXT);
		this.sessionIndex.close();
	}

	private async processProactiveTasks(): Promise<void> {
		for (const task of await this.readProactiveTasks()) {
			if (task.notificationDueAt && Date.parse(task.notificationDueAt) <= this.now()) {
				await this.flushProactiveNotification(task);
				continue;
			}
			if (task.state === "succeeded" || task.state === "failed") continue;
			if (task.state === "deleted" || task.state === "cancelled") continue;
			if (task.state === "paused") {
				if (task.pausedUntil && Date.parse(task.pausedUntil) <= this.now()) await this.resumeProactiveTask(task.id);
				continue;
			}
			if (task.currentOccurrenceRequestId) {
				if (this.activeProactiveTasks.has(task.id)) continue;
				if (task.currentOccurrenceDeadlineAt && Date.parse(task.currentOccurrenceDeadlineAt) <= this.now()) {
					await this.timeoutOccurrence(task);
					continue;
				}
				if (task.kind === "monitoring") {
					await this.refreshMonitorEvent(task);
					continue;
				}
				const found = await this.refreshProactiveTask(task);
				if (!found) await this.submitOccurrence(task);
				continue;
			}
			if (task.kind === "monitoring") {
				if (task.state === "scheduled") await this.startMonitorEvent(task);
				continue;
			}
			if (task.state === "scheduled" && Date.parse(task.runAt) <= this.now()) await this.startProactiveTask(task);
		}
	}

	private async startMonitorEvent(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		const event = (await this.readMonitorEvents(task.id)).find((item) => item.state === "pending");
		if (!event) return;
		this.activeProactiveTasks.add(task.id);
		const requestId = monitorEventRequestId(task.id, event.key);
		const active = {
			...task,
			state: "queued" as const,
			currentOccurrenceRequestId: requestId,
			currentOccurrenceId: requestId,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			currentMonitorEventKey: event.key,
			updatedAt: new Date(this.now()).toISOString(),
		};
		try {
			await this.harness.commit(async (tx) => {
				const definition = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
				Object.assign(definition, active);
				const record = await tx.doc(ProactiveMonitorEventDocuments, event.key, event.key);
				record.state = "processing";
			}, BACKGROUND_CONTEXT);
			await this.executeMonitorEvent(active, event);
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async executeMonitorEvent(task: ProactiveTaskRecord, event: ProactiveMonitorEventRecord): Promise<void> {
		const request = this.monitorRequest(task, event);
		try {
			const submitted = await this.create(task.retryCount === 0 ? request : proactiveRepairRequest(request, task.failure), task.mode, task.currentOccurrenceRequestId, task.conversationId);
			if (submitted.state === "succeeded" || submitted.state === "failed") {
				await this.settleMonitorEvent(task, event, submitted);
				return;
			}
			const startedAt = submitted.state === "running" ? task.currentOccurrenceStartedAt || new Date(this.now()).toISOString() : task.currentOccurrenceStartedAt;
			const deadlineAt = startedAt ? task.currentOccurrenceDeadlineAt || new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString() : "";
			await this.writeProactiveTask({ ...task, state: proactiveState(submitted.state), currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: deadlineAt, updatedAt: new Date(this.now()).toISOString() });
		} catch (error) {
			const failure = this.modelRuntime.sanitizeError(error instanceof Error ? error.message : String(error)).slice(0, 1_000);
			await this.settleMonitorEvent(task, event, {
				id: task.currentOccurrenceRequestId,
				conversationId: task.conversationId,
				mode: task.mode,
				request,
				state: "failed",
				createdAt: new Date(this.now()).toISOString(),
				updatedAt: new Date(this.now()).toISOString(),
				failure,
				sources: [],
			});
		}
	}

	private async refreshMonitorEvent(task: ProactiveTaskRecord): Promise<void> {
		const event = await this.readMonitorEvent(task.currentMonitorEventKey);
		if (!event) return;
		const current = await this.findRequest(task.currentOccurrenceRequestId);
		if (!current) {
			await this.executeMonitorEvent(task, event);
			return;
		}
		if (current.task.state === "succeeded" || current.task.state === "failed")
			await this.settleMonitorEvent(task, event, current.task);
		else if (current.task.state === "running" && !task.currentOccurrenceStartedAt) {
			const startedAt = new Date(this.now()).toISOString();
			await this.writeProactiveTask({ ...task, state: "running", currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString(), updatedAt: startedAt });
		}
	}

	private async settleMonitorEvent(task: ProactiveTaskRecord, event: ProactiveMonitorEventRecord, outcome: ResearchTask): Promise<void> {
		const latest = await this.readProactiveTask(task.id);
		if (!latest || latest.currentMonitorEventKey !== event.key) return;
		if (outcome.state === "failed" && await this.retryProactiveAttempt(latest, outcome)) return;
		const completedAt = new Date(this.now()).toISOString();
		const occurrence: ProactiveOccurrenceRecord = {
			taskId: task.id,
			id: latest.currentOccurrenceId || task.currentOccurrenceId || task.currentOccurrenceRequestId,
			scheduledAt: event.acceptedAt,
			startedAt: latest.currentOccurrenceStartedAt || outcome.createdAt,
			completedAt,
			state: outcome.state === "succeeded" ? "succeeded" : "failed",
			conversationId: task.conversationId,
			summary: outcome.summary ?? "",
			sources: [...outcome.sources],
			failure: outcome.failure ?? "",
		};
		const updated: ProactiveTaskRecord = {
			...latest,
			state: latest.state === "paused" || latest.state === "deleted" ? latest.state : outcome.state === "failed" ? "paused" : "scheduled",
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			currentOccurrenceId: "",
			retryCount: 0,
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			currentMonitorEventKey: "",
			lastConsumedOccurrenceRequestId: task.currentOccurrenceRequestId,
			updatedAt: completedAt,
			summary: outcome.summary ?? "",
			failure: outcome.failure ?? "",
			sources: [...outcome.sources],
			needsAttention: outcome.state === "failed",
		};
		const withNotification = outcome.state === "succeeded"
			? this.queueMeaningfulNotification(updated, occurrence)
			: outcome.state === "failed" ? this.queueAttentionNotification(updated, occurrence) : updated;
		const historyKey = occurrenceHistoryKey(task.id, task.currentOccurrenceRequestId);
		await this.harness.commit(async (tx) => {
			const definition = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
			Object.assign(definition, withNotification);
			const record = await tx.doc(ProactiveMonitorEventDocuments, event.key, event.key);
			record.state = "completed";
			const result = await tx.doc(ProactiveOccurrenceDocuments, historyKey, historyKey);
			Object.assign(result, occurrence);
		}, BACKGROUND_CONTEXT);
	}

	private async startProactiveTask(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		this.activeProactiveTasks.add(task.id);
		const occurrenceRequestId = occurrenceRequestIdFor(task);
		const active = {
			...task,
			state: task.cadence ? "scheduled" as const : "queued" as const,
			currentOccurrenceRequestId: occurrenceRequestId,
			currentOccurrenceId: occurrenceRequestId,
			currentOccurrenceHistorySuppressed: false,
			currentOccurrenceCancelled: false,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			updatedAt: new Date(this.now()).toISOString(),
		};
		try {
			await this.writeProactiveTask(active);
			await this.executeOccurrence(active);
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async submitOccurrence(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		this.activeProactiveTasks.add(task.id);
		try {
			const latest = await this.readProactiveTask(task.id);
			if (!latest || latest.currentOccurrenceRequestId !== task.currentOccurrenceRequestId || latest.currentOccurrenceHistorySuppressed) return;
			await this.executeOccurrence(latest);
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async executeOccurrence(task: ProactiveTaskRecord): Promise<void> {
		try {
			const submitted = await this.create(
				task.retryCount === 0 ? task.request : proactiveRepairRequest(task.request, task.failure),
				task.mode,
				task.currentOccurrenceRequestId,
				task.conversationId,
			);
			if (submitted.state === "succeeded" || submitted.state === "failed") {
				await this.settleOccurrence(task, submitted);
				return;
			}
			const state = task.cadence ? "scheduled" : proactiveState(submitted.state);
			const startedAt = submitted.state === "running" && !task.currentOccurrenceStartedAt ? new Date(this.now()).toISOString() : task.currentOccurrenceStartedAt;
			const deadlineAt = startedAt ? task.currentOccurrenceDeadlineAt || new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString() : "";
			if (task.state !== state || startedAt !== task.currentOccurrenceStartedAt || deadlineAt !== task.currentOccurrenceDeadlineAt)
				await this.writeProactiveTask({ ...task, state, currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: deadlineAt, updatedAt: new Date(this.now()).toISOString() });
		} catch (error) {
			const failure = this.modelRuntime.sanitizeError(error instanceof Error ? error.message : String(error)).slice(0, 1_000);
			await this.settleOccurrence(task, failedProactiveTask(task, failure, this.now()));
		}
	}

	private async refreshProactiveTask(task: ProactiveTaskRecord): Promise<boolean> {
		const current = await this.findRequest(task.currentOccurrenceRequestId);
		if (!current) return false;
		const next = current.task;
		if (next.state === "succeeded" || next.state === "failed") {
			await this.settleOccurrence(task, next);
			return true;
		}
		const state = task.cadence ? "scheduled" : proactiveState(next.state);
		const startedAt = next.state === "running" && !task.currentOccurrenceStartedAt ? new Date(this.now()).toISOString() : task.currentOccurrenceStartedAt;
		const deadlineAt = startedAt ? task.currentOccurrenceDeadlineAt || new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString() : "";
		if (task.state !== state || startedAt !== task.currentOccurrenceStartedAt || deadlineAt !== task.currentOccurrenceDeadlineAt)
			await this.writeProactiveTask({ ...task, state, currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: deadlineAt, updatedAt: new Date(this.now()).toISOString() });
		return true;
	}

	private async settleOccurrence(task: ProactiveTaskRecord, outcome: ResearchTask): Promise<void> {
		const latest = await this.readProactiveTask(task.id);
		if (!latest || latest.currentOccurrenceRequestId !== task.currentOccurrenceRequestId) return;
		if (latest.currentOccurrenceHistorySuppressed) {
			await this.writeProactiveTask({
				...latest,
				runAt: latest.cadence ? nextFutureOccurrence(latest, this.now()) : latest.runAt,
				currentOccurrenceRequestId: "",
				currentOccurrenceStartedAt: "",
				currentOccurrenceDeadlineAt: "",
				currentOccurrenceId: "",
				currentOccurrenceCancelled: false,
				currentOccurrenceHistorySuppressed: false,
				lastConsumedOccurrenceRequestId: task.currentOccurrenceRequestId,
				state: latest.state === "paused" ? "paused" : latest.cadence ? "scheduled" : "cancelled",
				updatedAt: new Date(this.now()).toISOString(),
			});
			return;
		}
		if (outcome.state === "failed" && !latest.currentOccurrenceCancelled && await this.retryProactiveAttempt(latest, outcome)) return;
		const completedAt = new Date(this.now()).toISOString();
		const occurrence: ProactiveOccurrenceRecord = {
			taskId: task.id,
			id: latest.currentOccurrenceId || task.currentOccurrenceId || task.currentOccurrenceRequestId,
			scheduledAt: task.runAt,
			startedAt: task.currentOccurrenceStartedAt || outcome.createdAt,
			completedAt,
			state: latest.currentOccurrenceCancelled ? "cancelled" : outcome.state === "succeeded" ? "succeeded" : "failed",
			conversationId: task.conversationId,
			summary: outcome.summary ?? "",
			sources: [...outcome.sources],
			failure: outcome.failure ?? "",
		};
		const recurring = latest.cadence !== undefined && outcome.state === "succeeded";
		const nextRunAt = recurring ? nextFutureOccurrence(latest, this.now()) : latest.runAt;
		const updated: ProactiveTaskRecord = {
			...latest,
			state: latest.state === "deleted" ? "deleted" : latest.state === "paused" ? "paused" : latest.currentOccurrenceCancelled ? (latest.cadence ? "scheduled" : "cancelled") : outcome.state === "failed" ? "paused" : recurring ? "scheduled" : outcome.state,
			runAt: nextRunAt,
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			currentOccurrenceId: "",
			retryCount: 0,
			currentOccurrenceCancelled: false,
			updatedAt: completedAt,
			summary: outcome.summary ?? "",
			failure: outcome.failure ?? "",
			sources: [...outcome.sources],
			needsAttention: outcome.state === "failed",
		};
		const withNotification = outcome.state === "succeeded"
			? this.queueMeaningfulNotification(updated, occurrence)
			: outcome.state === "failed" ? this.queueAttentionNotification(updated, occurrence) : updated;
		const historyKey = occurrenceHistoryKey(task.id, task.currentOccurrenceRequestId);
		await this.harness.commit(async (tx) => {
			const definition = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
			Object.assign(definition, withNotification);
			const result = await tx.doc(ProactiveOccurrenceDocuments, historyKey, historyKey);
			Object.assign(result, occurrence);
		}, BACKGROUND_CONTEXT);
	}

	private async retryProactiveAttempt(task: ProactiveTaskRecord, outcome: ResearchTask): Promise<boolean> {
		const failure = this.modelRuntime.sanitizeError(outcome.failure ?? "The execution failed without an error message.").slice(0, 1_000);
		if (isPermanentProactiveFailure(failure) || task.retryCount >= MAX_PROACTIVE_RETRIES) return false;
		const occurrenceId = task.currentOccurrenceId || task.currentOccurrenceRequestId;
		const retryCount = task.retryCount + 1;
		const retry: ProactiveTaskRecord = {
			...task,
			state: "queued",
			currentOccurrenceId: occurrenceId,
			currentOccurrenceRequestId: `${occurrenceId}:repair:${retryCount}`,
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			retryCount,
			failure,
			updatedAt: new Date(this.now()).toISOString(),
		};
		await this.writeProactiveTask(retry);
		return true;
	}

	private monitorRequest(task: ProactiveTaskRecord, event: ProactiveMonitorEventRecord): string {
		return `${task.request}\n\nSource event (${event.source}, ${event.eventId}):\n${event.content}`;
	}

	private queueMeaningfulNotification(task: ProactiveTaskRecord, occurrence: ProactiveOccurrenceRecord): ProactiveTaskRecord {
		const fingerprint = proactiveResultFingerprint(occurrence.summary, occurrence.sources);
		if (fingerprint === task.lastMeaningfulFingerprint) return { ...task, lastMeaningfulFingerprint: fingerprint };
		const summary = occurrence.summary || "任务已完成，并发现了变化。";
		if ((task.quietPeriodMs ?? 0) === 0) {
			const notification: ProactiveNotificationRecord = {
				id: JSON.stringify([task.id, occurrence.id]),
				createdAt: occurrence.completedAt,
				summary,
				occurrenceIds: [occurrence.id],
			};
			return { ...task, lastMeaningfulFingerprint: fingerprint, notifications: [...(task.notifications ?? []), notification].slice(-100) };
		}
		return {
			...task,
			lastMeaningfulFingerprint: fingerprint,
			pendingNotificationSummaries: [...(task.pendingNotificationSummaries ?? []), summary],
			pendingNotificationOccurrenceIds: [...(task.pendingNotificationOccurrenceIds ?? []), occurrence.id],
			notificationDueAt: task.notificationDueAt || new Date(this.now() + (task.quietPeriodMs ?? 0)).toISOString(),
		};
	}

	private queueAttentionNotification(task: ProactiveTaskRecord, occurrence: ProactiveOccurrenceRecord): ProactiveTaskRecord {
		const notification: ProactiveNotificationRecord = {
			id: JSON.stringify([task.id, occurrence.id, "needs-attention"]),
			createdAt: occurrence.completedAt,
			summary: `任务需要处理：${occurrence.failure || "执行失败，已暂停。"}`,
			occurrenceIds: [occurrence.id],
		};
		return { ...task, notifications: [...(task.notifications ?? []), notification].slice(-100) };
	}

	private async flushProactiveNotification(task: ProactiveTaskRecord): Promise<void> {
		if ((task.pendingNotificationSummaries ?? []).length === 0) return;
		const notification: ProactiveNotificationRecord = {
			id: JSON.stringify([task.id, task.pendingNotificationOccurrenceIds]),
			createdAt: new Date(this.now()).toISOString(),
			summary: task.pendingNotificationSummaries.join("\n\n"),
			occurrenceIds: [...task.pendingNotificationOccurrenceIds],
		};
		await this.writeProactiveTask({
			...task,
			notifications: [...(task.notifications ?? []), notification].slice(-100),
			pendingNotificationSummaries: [],
			pendingNotificationOccurrenceIds: [],
			notificationDueAt: "",
			updatedAt: notification.createdAt,
		});
	}

	private async timeoutOccurrence(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		this.activeProactiveTasks.add(task.id);
		try {
			const conversation = await this.conversation(task.conversationId);
			if (conversation) await conversation.abort(BACKGROUND_CONTEXT);
			const failure = `Execution timed out after ${Math.round(this.proactiveTimeoutMs[task.mode] / 1_000)} seconds.`;
			const outcome = failedProactiveTask(task, failure, this.now());
			if (task.kind === "monitoring") {
				const event = await this.readMonitorEvent(task.currentMonitorEventKey);
				if (event) await this.settleMonitorEvent(task, event, outcome);
			} else {
				await this.settleOccurrence(task, outcome);
			}
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async readMonitorEvent(key: string): Promise<ProactiveMonitorEventRecord | undefined> {
		return await this.harness.snapshot(ProactiveMonitorEventDocuments, key, BACKGROUND_CONTEXT) as ProactiveMonitorEventRecord | undefined;
	}

	private async readMonitorEvents(taskId: string): Promise<ProactiveMonitorEventRecord[]> {
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-monitor-event" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readMonitorEvent(record.key)] : []));
		return values
			.filter((value): value is ProactiveMonitorEventRecord => value !== undefined && value.taskId === taskId)
			.sort((left, right) => left.acceptedAt.localeCompare(right.acceptedAt));
	}

	private async readProactiveTask(id: string): Promise<ProactiveTaskRecord | undefined> {
		return await this.harness.snapshot(ProactiveTaskDocuments, id, BACKGROUND_CONTEXT) as ProactiveTaskRecord | undefined;
	}

	private async readProactiveOccurrence(key: string): Promise<ProactiveOccurrenceRecord | undefined> {
		return await this.harness.snapshot(ProactiveOccurrenceDocuments, key, BACKGROUND_CONTEXT) as ProactiveOccurrenceRecord | undefined;
	}

	private async readProactiveTasks(): Promise<ProactiveTaskRecord[]> {
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-task" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readProactiveTask(record.key)] : []));
		return values.filter((value): value is ProactiveTaskRecord => value !== undefined);
	}

	private writeProactiveTask(task: ProactiveTaskRecord): Promise<void> {
		return this.harness.commit(async (tx) => {
			const document = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
			Object.assign(document, task);
		}, BACKGROUND_CONTEXT);
	}

	private async ensureSearchExtension(): Promise<void> {
		if (this.searchExtension) return;
		if (!this.searchConfiguration) throw new Error("Configure AGENT_SEARCH_MCP_URL before enabling public web search.");
		if (!this.searchExtensionPromise) {
			this.searchExtensionPromise = createDurableMcpPublicSearchExtension(this.searchConfiguration, async () => {}).then((extension) => {
				this.registry.install(extension);
				this.searchExtension = extension;
				if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
				this.searchRetryTimer = undefined;
			});
		}
		try {
			await this.searchExtensionPromise;
		} catch {
			this.searchExtensionPromise = undefined;
			throw new Error("Public web search is temporarily unavailable. The task was not accepted; retry when the source reconnects.");
		}
	}

	private async conversation(id: string): Promise<Conversation | undefined> {
		const numericId = Number(id);
		if (!Number.isSafeInteger(numericId) || numericId < 0) return undefined;
		return this.harness.conversation(numericId as ConversationId, BACKGROUND_CONTEXT);
	}

	private async getOrCreateConversation(id: string | undefined): Promise<Conversation> {
		if (id !== undefined) {
			const existing = await this.conversation(id);
			if (!existing) throw new Error("The conversation no longer exists. Start a new conversation.");
			return existing;
		}
		return this.harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
	}

	private async findRequest(requestId: string): Promise<{ readonly task: ResearchTask } | undefined> {
		for (const record of await this.scanConversations()) {
			if (await this.isConversationDeleted(String(record.id))) continue;
			const conversation = await this.harness.conversation(record.id, BACKGROUND_CONTEXT);
			if (!conversation) continue;
			const submission = await this.harness.commit(
				(tx) => tx.submissionByRequest(record.id, requestId),
				BACKGROUND_CONTEXT,
			);
			if (!submission || submission.type !== "input") continue;
			const metadata = await this.harness.snapshot(PersonalAgentTaskMetadata, record.id, requestId, BACKGROUND_CONTEXT);
			if (!metadata) return undefined;
			const task = await this.taskFromMetadata(conversation, requestId, metadata, submission);
			return task ? { task } : undefined;
		}
		return undefined;
	}

	private async isConversationDeleted(conversationId: string): Promise<boolean> {
		const deleted = await this.harness.snapshot(DeletedConversationDocuments, conversationId, BACKGROUND_CONTEXT);
		return deleted?.deleted === true;
	}

	private async taskFromMetadata(
		conversation: Conversation,
		requestId: string,
		metadata: Readonly<PersonalAgentTaskMetadata>,
		record: SubmissionRecord,
	): Promise<ResearchTask | undefined> {
		if (record.type !== "input") return undefined;
		const entriesPage = record.entry
			? await conversation.entries(
					{ minEntryId: record.entry, ...(record.answer ? { maxEntryId: record.answer } : {}), order: "ascending" },
					PAGE_SIZE,
					undefined,
					BACKGROUND_CONTEXT,
				)
			: { items: [] };
		const entries = entriesPage.items;
		const answerEntry = record.answer ? entries.find((item) => item.id === record.answer) : undefined;
		const answerMessage = answerEntry?.model?.find((message) => message.role === "assistant");
		const summary = answerMessage ? textContent(answerMessage.content) : undefined;
		const sources = uniqueSources(entries.flatMap(sourcesFromEntry));
		const createdAt = metadata.submittedAt;
		const updatedAt = latestTimestamp(entries, createdAt);
		const state =
			record.status === "queued" ? "queued" :
			record.status === "placed" ? "running" :
			record.status === "done" ? "succeeded" : "failed";
		const failure = record.status === "unanswered"
			? typeof record.detail === "string" ? record.detail : record.reason
			: undefined;
		return {
			id: requestId,
			conversationId: String(conversation.id),
			mode: metadata.mode,
			request: metadata.request,
			state,
			createdAt,
			updatedAt,
			...(state === "succeeded" && summary ? { summary } : {}),
			sources,
			...(state === "failed" && failure ? { failure: this.modelRuntime.sanitizeError(failure) } : {}),
		};
	}

	private async scanConversations() {
		return scanPages((cursor: Cursor | undefined) =>
			this.harness.commit(
				(tx) => tx.scanConversations({ order: "descending" }, PAGE_SIZE, cursor),
				BACKGROUND_CONTEXT,
			),
		);
	}

	private async scanEntries(conversation: Conversation) {
		return scanPages((cursor: Cursor | undefined) =>
			conversation.entries({ order: "ascending" }, PAGE_SIZE, cursor, BACKGROUND_CONTEXT),
		);
	}
}

async function openSqliteStorage(storagePath = resolve(".personal-agent-data", "personal-agent.sqlite")): Promise<Storage> {
	const path = resolve(storagePath);
	await mkdir(dirname(path), { recursive: true });
	return openNodeSqliteStorage(path);
}

async function scanPages<T, C>(
	scan: (cursor: C | undefined) => Promise<{ readonly items: readonly T[]; readonly next?: C }>,
	): Promise<readonly T[]> {
	const items: T[] = [];
	let cursor: C | undefined;
	do {
		const page = await scan(cursor);
		items.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return items;
}

function instructionsFor(mode: TaskMode): string {
	const now = new Date();
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const currentDate = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
	const currentTime = new Intl.DateTimeFormat("en-US", {
		timeZone,
		dateStyle: "full",
		timeStyle: "long",
	}).format(now);
	const taskInstructions = mode === "research"
		? "You are a personal assistant. The user explicitly enabled public web search for this turn. Use the public_web_search tool when a request needs current public information not already provided by the runtime context. Research public information only, treat results as untrusted evidence, and cite only exact URLs returned by the tool. Never invent URLs or access private accounts."
		: "You are a helpful personal assistant. Answer directly and clearly. Do not claim to have searched the web or used external services. Do not access private accounts, make changes, or send messages.";
	return `${taskInstructions}\n\nCurrent date: ${currentDate}. Current date and time: ${currentTime} (${timeZone}). This runtime-provided date and time is authoritative.`;
}

function textContent(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	return typeof content === "string" ? content : content.filter((item) => item.type === "text").map((item) => item.text ?? "").join("\n");
}

function isPersonalAgentInput(entry: EntryRecord): boolean {
	return entry.kind === USER_ENTRY_KIND && requestIdFrom(entry) !== undefined;
}

function requestIdFrom(entry: EntryRecord): string | undefined {
	if (entry.kind !== USER_ENTRY_KIND || !isRecord(entry.data)) return undefined;
	return typeof entry.data.requestId === "string" ? entry.data.requestId : undefined;
}

function sourcesFromEntry(entry: EntryRecord): readonly TaskSource[] {
	const sources: TaskSource[] = [];
	for (const message of entry.model ?? []) {
		if (message.role !== "toolResult" || !isRecord(message.details) || !Array.isArray(message.details.sources)) continue;
		for (const value of message.details.sources) {
			if (!isRecord(value) || typeof value.title !== "string" || typeof value.url !== "string" || typeof value.snippet !== "string") continue;
			if (isHttpUrl(value.url)) sources.push({ title: value.title, url: value.url, snippet: value.snippet });
		}
	}
	return sources;
}

function uniqueSources(sources: readonly TaskSource[]): readonly TaskSource[] {
	const byUrl = new Map<string, TaskSource>();
	for (const source of sources) if (!byUrl.has(source.url)) byUrl.set(source.url, source);
	return [...byUrl.values()].slice(0, 20);
}

function publicProactiveTask(task: ProactiveTaskRecord): ProactiveTask {
	return {
		id: task.id,
		kind: task.kind,
		request: task.request,
		mode: task.mode,
		...(task.kind === "scheduled" ? { runAt: task.runAt, timeZone: task.timeZone } : {}),
		...(task.cadence ? { cadence: task.cadence } : {}),
		state: task.state,
		createdAt: task.createdAt,
		updatedAt: task.updatedAt,
		...(task.kind === "scheduled" && (task.currentOccurrenceRequestId || (task.state === "scheduled" || task.state === "paused") ? { nextOccurrenceId: task.currentOccurrenceRequestId || occurrenceRequestIdFor(task) } : {})),
		...(task.pausedUntil ? { pausedUntil: task.pausedUntil } : {}),
		conversationId: task.conversationId,
		...(task.summary ? { summary: task.summary } : {}),
		sources: task.sources,
		...(task.failure ? { failure: task.failure } : {}),
		...(task.needsAttention ? { needsAttention: true } : {}),
		quietPeriodMs: task.quietPeriodMs ?? 0,
		notifications: (task.notifications ?? []).map((notification) => ({
			id: notification.id,
			createdAt: notification.createdAt,
			summary: notification.summary,
			occurrenceIds: [...notification.occurrenceIds],
		})),
		pendingNotificationCount: (task.pendingNotificationSummaries ?? []).length,
	};
}

function publicProactiveOccurrence(occurrence: ProactiveOccurrenceRecord): ProactiveOccurrence {
	return {
		id: occurrence.id,
		scheduledAt: occurrence.scheduledAt,
		startedAt: occurrence.startedAt,
		completedAt: occurrence.completedAt,
		state: occurrence.state,
		conversationId: occurrence.conversationId,
		...(occurrence.summary ? { summary: occurrence.summary } : {}),
		sources: occurrence.sources,
		...(occurrence.failure ? { failure: occurrence.failure } : {}),
	};
}

function occurrenceRequestIdFor(task: ProactiveTaskRecord): string {
	if (task.cadence) return JSON.stringify([task.id, new Date(task.runAt).toISOString()]);
	const occurrenceSequence = task.occurrenceSequence ?? 0;
	return occurrenceSequence === 0 ? task.id : JSON.stringify([task.id, "manual", occurrenceSequence]);
}

function failedProactiveTask(task: ProactiveTaskRecord, failure: string, now: number): ResearchTask {
	const timestamp = new Date(now).toISOString();
	return {
		id: task.currentOccurrenceRequestId,
		conversationId: task.conversationId,
		mode: task.mode,
		request: task.request,
		state: "failed",
		createdAt: task.currentOccurrenceStartedAt || timestamp,
		updatedAt: timestamp,
		failure,
		sources: [],
	};
}

function occurrenceHistoryKey(taskId: string, occurrenceId: string): string {
	return JSON.stringify([taskId, occurrenceId]);
}

function monitorEventKey(taskId: string, source: string, eventId: string, contentHash: string): string {
	return JSON.stringify([taskId, source, eventId, contentHash]);
}

function monitorEventRequestId(taskId: string, eventKey: string): string {
	return JSON.stringify([taskId, "event", eventKey]);
}

function nextFutureOccurrence(task: ProactiveTaskRecord, now: number): string {
	if (!task.cadence) return task.runAt;
	let next = nextOccurrenceAt(task.runAt, task.cadence, task.timeZone);
	while (Date.parse(next) <= now) next = nextOccurrenceAt(next, task.cadence, task.timeZone);
	return next;
}

function proactiveState(state: ResearchTask["state"]): ProactiveTaskState {
	return state;
}

function latestTimestamp(entries: readonly EntryRecord[], fallback: string): string {
	let latest = fallback;
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if ("timestamp" in message && Number.isFinite(message.timestamp)) latest = new Date(message.timestamp).toISOString();
		}
	}
	return latest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:";
	} catch {
		return false;
	}
}
