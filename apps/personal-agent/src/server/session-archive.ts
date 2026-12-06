// Coding-agent JSONL session archives for personal-agent state events.

import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent/core/session-manager";
import type { ProactiveNotification, ProactiveTask, TaskMode } from "../shared/contracts.ts";

const STATE_ENTRY_TYPE = "personal-agent.state.v1";

type SessionProactiveTask =
	| (ProactiveTask & { readonly kind: "scheduled"; readonly conversationId: string; readonly runAt: string; readonly timeZone: string })
	| (ProactiveTask & { readonly kind: "monitoring"; readonly conversationId: string; readonly runAt?: undefined; readonly timeZone?: undefined });

export type PersonalAgentSessionEvent =
	| {
			readonly type: "submission.accepted";
			readonly eventId: string;
			readonly requestId: string;
			readonly mode: TaskMode;
			readonly request: string;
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

	/** Returns the session's append-only personal-agent state events in archive order. */
	events(): readonly PersonalAgentSessionEvent[] {
		return [...this.eventsById.values()];
	}

	/** Returns the coding-agent session file path once the session has a conversation entry. */
	getSessionFile(): string | undefined {
		return this.session.getSessionFile();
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
			this.session.appendMessage({ role: "user", content: event.request, timestamp: Date.parse(event.submittedAt) });
			return;
		}
		if (event.type === "proactive.definition") {
			this.session.appendMessage({
				role: "user",
				content: event.definition.request,
				timestamp: Date.parse(event.definition.createdAt),
			});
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
			});
		}
	}
	return [...tasks.values()];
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
		case "submission.accepted":
			return typeof value.requestId === "string" && isTaskMode(value.mode) && typeof value.request === "string" && typeof value.submittedAt === "string";
		case "task.checkpoint":
			return typeof value.taskId === "string" && typeof value.checkpoint === "string" && typeof value.createdAt === "string";
		case "submission.state":
			return typeof value.requestId === "string" && isSubmissionState(value.state) && typeof value.updatedAt === "string";
		case "proactive.definition":
			return typeof value.taskId === "string" && isProactiveTask(value.definition);
		case "proactive.event":
			return typeof value.taskId === "string" && typeof value.source === "string" && typeof value.contentHash === "string" && typeof value.acceptedAt === "string";
		default:
			return false;
	}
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
		(value.quietPeriodMs !== undefined && (!Number.isSafeInteger(value.quietPeriodMs) || value.quietPeriodMs < 0 || value.quietPeriodMs > 2_592_000_000)) ||
		(value.notifications !== undefined && (!Array.isArray(value.notifications) || !value.notifications.every(isProactiveNotification))) ||
		(value.pendingNotificationCount !== undefined && (!Number.isSafeInteger(value.pendingNotificationCount) || value.pendingNotificationCount < 0))
	) return false;
	if (value.kind === "scheduled") return typeof value.runAt === "string" && typeof value.timeZone === "string";
	return value.kind === "monitoring" && value.runAt === undefined && value.timeZone === undefined;
}

function isProactiveCadence(value: unknown): value is NonNullable<ProactiveTask["cadence"]> {
	return isRecord(value) && (value.unit === "hours" || value.unit === "days" || value.unit === "weeks" || value.unit === "months" || value.unit === "years") && Number.isSafeInteger(value.interval) && value.interval > 0;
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
