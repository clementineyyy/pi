// Coding-agent JSONL session archives for personal-agent state events.

import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent/core/session-manager";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import type { CapabilityUse, ExecutionStep, ProactiveNotification, ProactiveTask, TaskFileReference, TaskMode } from "../shared/contracts.ts";
import type { CapabilityCatalogTruncationRecord } from "./capabilities/prompt-catalog.ts";
import { isGeneratedCloudFileReference, type GeneratedCloudFileReference } from "./generated-cloud-files.ts";
import { formatTaskRequestForModel, isTaskFileReferences } from "./task-file-references.ts";

const STATE_ENTRY_TYPE = "personal-agent.state.v1";

type SessionProactiveTask =
	| (ProactiveTask & { readonly kind: "scheduled"; readonly conversationId: string; readonly runAt: string; readonly timeZone: string })
	| (ProactiveTask & { readonly kind: "monitoring"; readonly conversationId: string; readonly runAt?: undefined; readonly timeZone?: undefined });

export type PersonalAgentSessionEvent =
	| GeneratedCloudFileReference
	| {
			readonly type: "submission.accepted";
			readonly eventId: string;
			readonly requestId: string;
			readonly mode: TaskMode;
			readonly request: string;
			readonly fileReferences?: readonly TaskFileReference[];
			readonly submittedAt: string;
	  }
	| {
			readonly type: "task.checkpoint";
			readonly eventId: string;
			readonly taskId: string;
			readonly checkpoint: string;
			readonly createdAt: string;
	  }
	| {
			readonly type: "submission.state";
			readonly eventId: string;
			readonly requestId: string;
			readonly state: "queued" | "running" | "succeeded" | "failed";
			readonly updatedAt: string;
	  }
	| {
			readonly type: "submission.result";
			readonly eventId: string;
			readonly requestId: string;
			readonly summary?: string;
			readonly sources: readonly { readonly title: string; readonly url: string; readonly snippet: string }[];
			readonly failure?: string;
			readonly updatedAt: string;
	  }
	| {
			readonly type: "execution.step";
			readonly eventId: string;
			readonly requestId: string;
			readonly step: ExecutionStep;
	  }
	| {
			readonly type: "proactive.definition";
			readonly eventId: string;
			readonly taskId: string;
			readonly definition: SessionProactiveTask;
	  }
	| {
			readonly type: "proactive.event";
			readonly eventId: string;
			readonly taskId: string;
			readonly source: string;
			readonly contentHash: string;
			readonly acceptedAt: string;
	  }
	| {
			readonly type: "proactive.record";
			readonly eventId: string;
			readonly taskId: string;
			readonly recordType: "task" | "monitor-event" | "occurrence";
			readonly recordKey: string;
			readonly record: JsonObject;
			readonly recordedAt: string;
	  }
	| {
			readonly type: "migration.document";
			readonly eventId: string;
			readonly documentKind: "personal-agent.proactive-task" | "personal-agent.proactive-occurrence" | "personal-agent.proactive-monitor-event";
			readonly documentKey: string;
			readonly document: JsonObject;
			readonly migratedAt: string;
	  }
	| (CapabilityCatalogTruncationRecord & { readonly eventId: string })
	| {
			readonly type: "capability.context.updated";
			readonly eventId: string;
			readonly packages: readonly string[];
			readonly capabilities: readonly string[];
			readonly recentFiles: readonly { readonly packageId: string; readonly capabilityId?: string; readonly path: string }[];
	  }
	| {
			readonly type: "migration.message";
			readonly eventId: string;
			readonly requestId?: string;
			readonly sourceEntryId: string;
			readonly messageIndex: number;
			readonly message: Message;
	  };

export type PersonalAgentSessionArchiveOptions = {
	readonly cwd: string;
	readonly sessionDir: string;
	readonly conversationId: string;
	readonly sessionPath?: string;
};

export type PersonalAgentSessionTask = {
	readonly taskId: string;
	readonly kind: "submission" | "proactive";
	readonly request: string;
	readonly acceptedAt: string;
	readonly state?: string;
	readonly updatedAt: string;
	readonly fileReferences?: readonly TaskFileReference[];
};

export type PersonalAgentSessionSnapshot = {
	readonly conversationId: string;
	readonly sessionId: string;
	readonly sessionPath: string;
	readonly preview: string;
	readonly title?: string;
	readonly cwd: string;
	readonly modelProvider?: string;
	readonly modelId?: string;
	readonly recency: string;
	readonly tasks: readonly PersonalAgentSessionTask[];
	readonly fileSize: number;
	readonly fileModifiedAt: number;
};

/** Opens the coding-agent JSONL archive assigned to one personal-agent conversation. */
export function openPersonalAgentSessionArchive(options: PersonalAgentSessionArchiveOptions): PersonalAgentSessionArchive {
	const sessionId = sessionIdFor(options.conversationId);
	const path = options.sessionPath ?? SessionManager.findById(options.cwd, sessionId, options.sessionDir);
	const session = path
		? SessionManager.open(path, options.sessionDir, options.cwd)
		: SessionManager.create(options.cwd, options.sessionDir, { id: sessionId });
	return new PersonalAgentSessionArchive(options.conversationId, session);
}

/** Opens a personal-agent archive by path during a rebuild of its disposable index. */
export function openPersonalAgentSessionArchiveAtPath(path: string, cwd: string, sessionDir: string): PersonalAgentSessionArchive | undefined {
	const session = SessionManager.open(path, sessionDir, cwd);
	const conversationId = conversationIdFromEntries(session.getEntries());
	return conversationId === undefined ? undefined : new PersonalAgentSessionArchive(conversationId, session);
}

/** Appends typed state to one coding-agent session and replays it after reopening. */
export class PersonalAgentSessionArchive {
	private readonly conversationId: string;
	private readonly session: SessionManager;
	private readonly eventsById = new Map<string, PersonalAgentSessionEvent>();

	constructor(conversationId: string, session: SessionManager) {
		this.conversationId = conversationId;
		this.session = session;
		for (const entry of session.getEntries()) {
			const event = eventFromEntry(entry);
			if (event) this.eventsById.set(event.eventId, event);
		}
		const storedConversationId = conversationIdFromEntries(session.getEntries());
		if (storedConversationId !== undefined && storedConversationId !== conversationId)
			throw new Error("The JSONL archive belongs to a different personal-agent conversation.");
	}

	/** Appends an event once; conflicting reuse of an event ID is rejected. */
	append(event: PersonalAgentSessionEvent): void {
		const previous = this.eventsById.get(event.eventId);
		if (previous) {
			if (JSON.stringify(previous) !== JSON.stringify(event)) throw new Error("The event id already belongs to different session state.");
			return;
		}
		if (this.session.getEntryCount() === 0) this.appendInitialMessage(event);
		this.session.appendCustomEntry(STATE_ENTRY_TYPE, { conversationId: this.conversationId, event });
		this.eventsById.set(event.eventId, event);
	}

	/** Records one changed execution step and projects the latest state for every step in the task. */
	recordExecutionStep(requestId: string, step: ExecutionStep): void {
		const previous = this.executionSteps(requestId).find((candidate) => candidate.id === step.id);
		if (previous?.summary === step.summary && previous.state === step.state &&
			JSON.stringify(previous.capabilityUse) === JSON.stringify(step.capabilityUse)) return;
		this.append({
			type: "execution.step",
			eventId: `execution-step:${randomUUID()}`,
			requestId,
			step,
		});
	}

	/** Returns task steps in first-seen order, with each step's latest summary and state. */
	executionSteps(requestId: string): readonly ExecutionStep[] {
		const steps = new Map<string, ExecutionStep>();
		for (const event of this.eventsById.values())
			if (event.type === "execution.step" && event.requestId === requestId) steps.set(event.step.id, event.step);
		return [...steps.values()];
	}

	/** Appends a legacy Durable model message once, repairing an interrupted migration on reopen. */
	appendMigratedMessage(event: Extract<PersonalAgentSessionEvent, { readonly type: "migration.message" }>): void {
		const previous = this.eventsById.get(event.eventId);
		if (previous && JSON.stringify(previous) !== JSON.stringify(event)) throw new Error("The event id already belongs to different session state.");
		if (!previous && this.session.getEntryCount() === 0) {
			this.session.appendMessage(event.message);
			this.session.appendCustomEntry(STATE_ENTRY_TYPE, { conversationId: this.conversationId, event });
			this.eventsById.set(event.eventId, event);
			return;
		}
		if (!previous) {
			this.session.appendCustomEntry(STATE_ENTRY_TYPE, { conversationId: this.conversationId, event });
			this.eventsById.set(event.eventId, event);
		}
		const entries = this.session.getEntries();
		const markerIndex = entries.findIndex((entry) => eventFromEntry(entry)?.eventId === event.eventId);
		const before = markerIndex > 0 ? entries[markerIndex - 1] : undefined;
		const after = markerIndex >= 0 ? entries[markerIndex + 1] : undefined;
		if (hasMessage(before, event.message) || hasMessage(after, event.message)) return;
		if (hasSeededUserMessage(entries, event, this.eventsById)) return;
		this.session.appendMessage(event.message);
	}

	/** Returns the session's append-only personal-agent state events in archive order. */
	events(): readonly PersonalAgentSessionEvent[] {
		return [...this.eventsById.values()];
	}

	/** Returns the exact message sequence persisted in this coding-agent session. */
	modelMessages(): readonly Message[] {
		return this.session.getEntries().flatMap((entry) => {
			if (entry.type !== "message") return [];
			const message = entry.message;
			return message.role === "system" || message.role === "user" || message.role === "assistant" || message.role === "toolResult"
				? [message]
				: [];
		});
	}

	/** Returns the coding-agent session file path once the session has a conversation entry. */
	getSessionFile(): string | undefined {
		return this.session.getSessionFile();
	}

	/** Returns the durable session name used as the conversation title. */
	title(): string | undefined {
		return this.session.getSessionName();
	}

	/** Appends a durable session name used as the conversation title. */
	setTitle(title: string): void {
		this.session.appendSessionInfo(title);
	}

	/** Returns session metadata and task state that can be reconstructed from this JSONL archive. */
	snapshot(): PersonalAgentSessionSnapshot {
		const sessionPath = this.session.getSessionFile();
		const header = this.session.getHeader();
		if (sessionPath === undefined || header === null) throw new Error("The personal-agent session archive has no persisted session header.");
		const entries = this.session.getEntries();
		let preview = "";
		let recency = header.timestamp;
		for (const entry of entries) {
			if (entry.timestamp > recency) recency = entry.timestamp;
			if (entry.type === "message" && (entry.message.role === "user" || entry.message.role === "assistant")) {
				const text = messageText(entry.message.content);
				if (text) preview = text;
			}
		}
		const model = this.session.buildSessionProjection().model;
		const stats = statSync(sessionPath);
		return {
			conversationId: this.conversationId,
			sessionId: this.session.getSessionId(),
			sessionPath: resolve(sessionPath),
			preview,
			...(this.session.getSessionName() ? { title: this.session.getSessionName() } : {}),
			cwd: header.cwd,
			...(model ? { modelProvider: model.provider, modelId: model.modelId } : {}),
			recency,
			tasks: indexTasks(this.events()),
			fileSize: stats.size,
			fileModifiedAt: stats.mtimeMs,
		};
	}

	private appendInitialMessage(event: PersonalAgentSessionEvent): void {
		if (event.type === "submission.accepted") {
			this.session.appendMessage({ role: "user", content: formatTaskRequestForModel(event.request, event.fileReferences), timestamp: Date.parse(event.submittedAt) });
			return;
		}
		if (event.type === "proactive.definition") {
			this.session.appendMessage({
				role: "user",
				content: formatTaskRequestForModel(event.definition.request, event.definition.fileReferences),
				timestamp: Date.parse(event.definition.createdAt),
			});
			return;
		}
		if (event.type === "migration.document") {
			const request = event.document.request;
			this.session.appendMessage({
				role: "user",
				content: typeof request === "string" ? request : "Migrated personal-agent task history.",
				timestamp: Date.parse(event.migratedAt),
			});
			return;
		}
		if (event.type === "proactive.record") {
			const request = event.record.request;
			this.session.appendMessage({
				role: "user",
				content: typeof request === "string" ? request : "Personal-agent proactive execution history.",
				timestamp: Date.parse(event.recordedAt),
			});
			return;
		}
		if (event.type === "migration.message") {
			this.session.appendMessage(event.message);
			return;
		}
		throw new Error("A session archive must begin with an accepted submission or proactive task definition.");
	}
}

function sessionIdFor(conversationId: string): string {
	const digest = createHash("sha256").update(conversationId).digest("hex").slice(0, 32);
	return `personal-agent-${digest}`;
}

function messageText(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	return typeof content === "string" ? content : content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n");
}

function indexTasks(events: readonly PersonalAgentSessionEvent[]): PersonalAgentSessionTask[] {
	const tasks = new Map<string, PersonalAgentSessionTask>();
	for (const event of events) {
		if (event.type === "submission.accepted") {
			tasks.set(event.requestId, {
				taskId: event.requestId,
				kind: "submission",
				request: event.request,
				acceptedAt: event.submittedAt,
				updatedAt: event.submittedAt,
				...(event.fileReferences ? { fileReferences: event.fileReferences } : {}),
			});
		} else if (event.type === "submission.state") {
			const previous = tasks.get(event.requestId);
			if (previous) tasks.set(event.requestId, { ...previous, state: event.state, updatedAt: event.updatedAt });
		} else if (event.type === "proactive.definition") {
			tasks.set(event.taskId, {
				taskId: event.taskId,
				kind: "proactive",
				request: event.definition.request,
				acceptedAt: event.definition.createdAt,
				state: event.definition.state,
				updatedAt: event.definition.updatedAt,
				...(event.definition.fileReferences ? { fileReferences: event.definition.fileReferences } : {}),
			});
		} else if (event.type === "migration.document" && event.documentKind === "personal-agent.proactive-task") {
			const task = migratedTaskSummary(event.document);
			if (task) tasks.set(task.taskId, task);
		} else if (event.type === "proactive.record" && event.recordType === "task") {
			const task = migratedTaskSummary(event.record);
			if (task) tasks.set(task.taskId, task);
		}
	}
	return [...tasks.values()];
}

function migratedTaskSummary(document: JsonObject): PersonalAgentSessionTask | undefined {
	if (typeof document.id !== "string" || typeof document.request !== "string" || typeof document.createdAt !== "string" || typeof document.updatedAt !== "string") return undefined;
	return {
		taskId: document.id,
		kind: "proactive",
		request: document.request,
		acceptedAt: document.createdAt,
		...(typeof document.state === "string" ? { state: document.state } : {}),
		updatedAt: document.updatedAt,
	};
}

function eventFromEntry(entry: SessionEntry): PersonalAgentSessionEvent | undefined {
	if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE || !isRecord(entry.data)) return undefined;
	const { conversationId, event } = entry.data;
	if (typeof conversationId !== "string" || !isPersonalAgentSessionEvent(event)) return undefined;
	return event;
}

function conversationIdFromEntries(entries: readonly SessionEntry[]): string | undefined {
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== STATE_ENTRY_TYPE || !isRecord(entry.data)) continue;
		if (typeof entry.data.conversationId === "string") return entry.data.conversationId;
	}
	return undefined;
}

function isPersonalAgentSessionEvent(value: unknown): value is PersonalAgentSessionEvent {
	if (!isRecord(value) || typeof value.eventId !== "string" || typeof value.type !== "string") return false;
	switch (value.type) {
		case "cloud-file.generated":
			return isGeneratedCloudFileReference(value);
		case "submission.accepted":
			return typeof value.requestId === "string" && isTaskMode(value.mode) && typeof value.request === "string" &&
				(value.fileReferences === undefined || isTaskFileReferences(value.fileReferences)) && typeof value.submittedAt === "string";
		case "task.checkpoint":
			return typeof value.taskId === "string" && typeof value.checkpoint === "string" && typeof value.createdAt === "string";
		case "submission.state":
			return typeof value.requestId === "string" && isSubmissionState(value.state) && typeof value.updatedAt === "string";
		case "submission.result":
			return typeof value.requestId === "string" && Array.isArray(value.sources) && value.sources.every(isTaskSource) && (value.summary === undefined || typeof value.summary === "string") && (value.failure === undefined || typeof value.failure === "string") && typeof value.updatedAt === "string";
		case "execution.step":
			return typeof value.requestId === "string" && isExecutionStep(value.step);
		case "proactive.definition":
			return typeof value.taskId === "string" && isProactiveTask(value.definition);
		case "proactive.event":
			return typeof value.taskId === "string" && typeof value.source === "string" && typeof value.contentHash === "string" && typeof value.acceptedAt === "string";
		case "proactive.record":
			return typeof value.taskId === "string" && (value.recordType === "task" || value.recordType === "monitor-event" || value.recordType === "occurrence") && typeof value.recordKey === "string" && isRecord(value.record) && typeof value.recordedAt === "string";
		case "migration.document":
			return (value.documentKind === "personal-agent.proactive-task" || value.documentKind === "personal-agent.proactive-occurrence" || value.documentKind === "personal-agent.proactive-monitor-event") && typeof value.documentKey === "string" && isRecord(value.document) && typeof value.migratedAt === "string";
		case "capability-catalog.truncated":
			return Number.isSafeInteger(value.contextWindowTokens) && Number.isSafeInteger(value.budgetTokens) &&
				Number.isSafeInteger(value.originalEstimatedTokens) && Number.isSafeInteger(value.includedEstimatedTokens) &&
				Array.isArray(value.shortenedPackageIds) && value.shortenedPackageIds.every((id) => typeof id === "string") &&
				Array.isArray(value.namesOnlyPackageIds) && value.namesOnlyPackageIds.every((id) => typeof id === "string");
		case "capability.context.updated":
			return Array.isArray(value.packages) && value.packages.every((id) => typeof id === "string") &&
				Array.isArray(value.capabilities) && value.capabilities.every((id) => typeof id === "string") &&
				Array.isArray(value.recentFiles) && value.recentFiles.every((file) => isRecord(file) &&
					typeof file.packageId === "string" && typeof file.path === "string" &&
					(file.capabilityId === undefined || typeof file.capabilityId === "string"));
		case "migration.message":
			return (value.requestId === undefined || typeof value.requestId === "string") && typeof value.sourceEntryId === "string" && typeof value.messageIndex === "number" && Number.isSafeInteger(value.messageIndex) && value.messageIndex >= 0 && isMessage(value.message);
		default:
			return false;
	}
}

function isExecutionStep(value: unknown): value is ExecutionStep {
	return isRecord(value) && typeof value.id === "string" && typeof value.summary === "string" &&
		(value.state === "running" || value.state === "waiting_approval" || value.state === "waiting_clarification" || value.state === "waiting_pc" || value.state === "blocked" || value.state === "completed" || value.state === "failed") &&
		typeof value.updatedAt === "string" && (value.capabilityUse === undefined || isCapabilityUse(value.capabilityUse));
}

function isCapabilityUse(value: unknown): value is CapabilityUse {
	return isRecord(value) && typeof value.packageName === "string" &&
		typeof value.capabilityName === "string" && typeof value.operationName === "string";
}

function isTaskMode(value: unknown): value is TaskMode {
	return value === "chat" || value === "research";
}

function isSubmissionState(value: unknown): value is "queued" | "running" | "succeeded" | "failed" {
	return value === "queued" || value === "running" || value === "succeeded" || value === "failed";
}

function isProactiveTask(value: unknown): value is SessionProactiveTask {
	if (
		!isRecord(value) ||
		typeof value.id !== "string" ||
		typeof value.request !== "string" ||
		!isTaskMode(value.mode) ||
		(value.fileReferences !== undefined && !isTaskFileReferences(value.fileReferences)) ||
		!isProactiveTaskState(value.state) ||
		typeof value.createdAt !== "string" ||
		typeof value.updatedAt !== "string" ||
		typeof value.conversationId !== "string" ||
		!Array.isArray(value.sources) ||
		!value.sources.every(isTaskSource) ||
		(value.cadence !== undefined && !isProactiveCadence(value.cadence)) ||
		(value.nextOccurrenceId !== undefined && typeof value.nextOccurrenceId !== "string") ||
		(value.pausedUntil !== undefined && typeof value.pausedUntil !== "string") ||
		(value.summary !== undefined && typeof value.summary !== "string") ||
		(value.failure !== undefined && typeof value.failure !== "string") ||
		(value.needsAttention !== undefined && typeof value.needsAttention !== "boolean") ||
		(value.quietPeriodMs !== undefined && (typeof value.quietPeriodMs !== "number" || !Number.isSafeInteger(value.quietPeriodMs) || value.quietPeriodMs < 0 || value.quietPeriodMs > 2_592_000_000)) ||
		(value.notifications !== undefined && (!Array.isArray(value.notifications) || !value.notifications.every(isProactiveNotification))) ||
		(value.pendingNotificationCount !== undefined && (typeof value.pendingNotificationCount !== "number" || !Number.isSafeInteger(value.pendingNotificationCount) || value.pendingNotificationCount < 0))
	) return false;
	if (value.kind === "scheduled") return typeof value.runAt === "string" && typeof value.timeZone === "string";
	return value.kind === "monitoring" && value.runAt === undefined && value.timeZone === undefined;
}

function isProactiveCadence(value: unknown): value is NonNullable<ProactiveTask["cadence"]> {
	return isRecord(value) && (value.unit === "hours" || value.unit === "days" || value.unit === "weeks" || value.unit === "months" || value.unit === "years") && typeof value.interval === "number" && Number.isSafeInteger(value.interval) && value.interval > 0;
}

function isProactiveTaskState(value: unknown): value is ProactiveTask["state"] {
	return value === "scheduled" || value === "queued" || value === "running" || value === "succeeded" || value === "failed" || value === "paused" || value === "cancelled" || value === "deleted";
}

function isTaskSource(value: unknown): value is { readonly title: string; readonly url: string; readonly snippet: string } {
	return isRecord(value) && typeof value.title === "string" && typeof value.url === "string" && typeof value.snippet === "string";
}

function isProactiveNotification(value: unknown): value is ProactiveNotification {
	return isRecord(value) && typeof value.id === "string" && typeof value.createdAt === "string" && typeof value.summary === "string" && Array.isArray(value.occurrenceIds) && value.occurrenceIds.every((id) => typeof id === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMessage(value: unknown): value is Message {
	return isRecord(value) && (value.role === "system" || value.role === "user" || value.role === "assistant" || value.role === "toolResult") && "content" in value;
}

function hasMessage(entry: SessionEntry | undefined, expected: Message): boolean {
	return entry?.type === "message" && JSON.stringify(entry.message) === JSON.stringify(expected);
}

function hasSeededUserMessage(
	entries: readonly SessionEntry[],
	event: Extract<PersonalAgentSessionEvent, { readonly type: "migration.message" }>,
	eventsById: ReadonlyMap<string, PersonalAgentSessionEvent>,
): boolean {
	if (event.requestId === undefined || event.message.role !== "user") return false;
	const submission = [...eventsById.values()].find((candidate): candidate is Extract<PersonalAgentSessionEvent, { readonly type: "submission.accepted" }> =>
		candidate.type === "submission.accepted" && candidate.requestId === event.requestId,
	);
	if (!submission) return false;
	const acceptedIndex = entries.findIndex((entry) => eventFromEntry(entry)?.eventId === submission.eventId);
	const seededMessage = acceptedIndex > 0 ? entries[acceptedIndex - 1] : undefined;
	return seededMessage?.type === "message" &&
		seededMessage.message.role === "user" &&
		messageText(seededMessage.message.content) === formatTaskRequestForModel(submission.request, submission.fileReferences) &&
		messageText(event.message.content) === formatTaskRequestForModel(submission.request, submission.fileReferences);
}
