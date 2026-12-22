// Persists clarification requests and replies as append-only JSONL events.

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type ClarificationRequest = {
	readonly conversationId: string;
	readonly requestId: string;
	readonly callId: string;
	readonly taskId: number;
	readonly question: string;
	readonly createdAt: string;
	readonly actionName?: string;
};

export type Clarification =
	| (ClarificationRequest & { readonly state: "pending" })
	| (ClarificationRequest & { readonly state: "resolved"; readonly reply: string; readonly resolvedAt: string });

type RequestedEvent = ClarificationRequest & { readonly type: "clarification.requested"; readonly eventId: string };
type ResolvedEvent = { readonly type: "clarification.resolved"; readonly eventId: string; readonly conversationId: string; readonly requestId: string; readonly callId: string; readonly taskId: number; readonly reply: string; readonly resolvedAt: string };
type CancelledEvent = { readonly type: "clarification.cancelled"; readonly eventId: string; readonly conversationId: string; readonly requestId: string; readonly callId: string; readonly taskId: number };
type ClarificationEvent = RequestedEvent | ResolvedEvent | CancelledEvent;

/** Opens a durable clarification event log and reconstructs its current requests. */
export async function openClarificationStore(path: string): Promise<ClarificationStore> {
	const target = resolve(path);
	await mkdir(dirname(target), { recursive: true, mode: 0o700 });
	let contents = "";
	try {
		contents = await readFile(target, "utf8");
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
	}
	return new ClarificationStore(target, contents);
}

/** Stores clarification requests separately from permission decisions. */
export class ClarificationStore {
	private readonly path: string;
	private readonly clarifications = new Map<string, Clarification>();
	private mutation: Promise<void> = Promise.resolve();

	constructor(path: string, contents: string) {
		this.path = path;
		const lines = contents.split("\n");
		if (lines.at(-1) === "") lines.pop();
		for (const line of lines) this.apply(parseEvent(JSON.parse(line) as unknown));
	}

	/** Creates one durable pending clarification, returning the existing request on an exact retry. */
	create(request: ClarificationRequest): Promise<Clarification> {
		return this.serialize(async () => {
			const key = clarificationKey(request.conversationId, request.requestId, request.callId);
			const existing = this.clarifications.get(key);
			if (existing) {
				if (!sameRequest(existing, request)) throw new Error("The key already belongs to a different clarification.");
				return existing;
			}
			const pending: Clarification = { ...request, state: "pending" };
			const event: RequestedEvent = { ...request, type: "clarification.requested", eventId: randomUUID() };
			await this.append(event);
			this.clarifications.set(key, pending);
			return pending;
		});
	}

	/** Resolves a pending clarification once; an exact retry returns the first saved reply. */
	resolve(conversationId: string, requestId: string, callId: string, reply: string, resolvedAt: string): Promise<Clarification | undefined> {
		return this.serialize(async () => {
			const key = clarificationKey(conversationId, requestId, callId);
			const existing = this.clarifications.get(key);
			if (!existing) return undefined;
			if (existing.state === "resolved") {
				if (existing.reply !== reply) throw new Error("The clarification was already resolved with a different reply.");
				return existing;
			}
			const resolved: Clarification = { ...existing, state: "resolved", reply, resolvedAt };
			const event: ResolvedEvent = {
				type: "clarification.resolved",
				eventId: randomUUID(),
				conversationId,
				requestId,
				callId,
				taskId: existing.taskId,
				reply,
				resolvedAt,
			};
			await this.append(event);
			this.clarifications.set(key, resolved);
			return resolved;
		});
	}

	/** Reads the current state for one conversation request and tool call. */
	get(conversationId: string, requestId: string, callId: string): Clarification | undefined {
		return this.clarifications.get(clarificationKey(conversationId, requestId, callId));
	}

	/** Finds one request by its unique tool call ID, including a reply already accepted by the host. */
	findByCallId(conversationId: string, callId: string): Clarification | undefined {
		return [...this.clarifications.values()].find((item) => item.conversationId === conversationId && item.callId === callId);
	}

	/** Returns accepted user replies as intent for subsequent action reviews. */
	resolvedActionReplies(conversationId: string): readonly string[] {
		return [...this.clarifications.values()].flatMap((item) =>
			item.conversationId === conversationId && item.actionName !== undefined && item.state === "resolved"
				? [`User clarification reply: ${item.reply}`]
				: [],
		);
	}

	/** Removes pending cards after the conversation's work is explicitly cancelled. */
	cancelPending(conversationId: string): Promise<void> {
		return this.serialize(async () => {
			for (const item of this.pending(conversationId)) {
				await this.append({
					type: "clarification.cancelled",
					eventId: randomUUID(),
					conversationId: item.conversationId,
					requestId: item.requestId,
					callId: item.callId,
					taskId: item.taskId,
				});
				this.clarifications.delete(clarificationKey(item.conversationId, item.requestId, item.callId));
			}
		});
	}

	/** Returns pending requests for a conversation in their original creation order. */
	pending(conversationId: string): readonly Extract<Clarification, { readonly state: "pending" }>[] {
		return [...this.clarifications.values()].filter((item): item is Extract<Clarification, { readonly state: "pending" }> =>
			item.conversationId === conversationId && item.state === "pending",
		);
	}

	/** Returns all pending clarifications in their original creation order. */
	pendingAll(): readonly Extract<Clarification, { readonly state: "pending" }>[] {
		return [...this.clarifications.values()].filter((item): item is Extract<Clarification, { readonly state: "pending" }> => item.state === "pending");
	}

	/** Removes all clarification content during account deletion. */
	clear(): Promise<void> {
		return this.serialize(async () => {
			this.clarifications.clear();
			await rm(this.path, { force: true });
		});
	}

	private async serialize<T>(operation: () => Promise<T>): Promise<T> {
		const previous = this.mutation;
		let release!: () => void;
		this.mutation = new Promise<void>((resolveMutation) => { release = resolveMutation; });
		await previous;
		try {
			return await operation();
		} finally {
			release();
		}
	}

	private async append(event: ClarificationEvent): Promise<void> {
		await appendFile(this.path, `${JSON.stringify(event)}\n`, { encoding: "utf8", mode: 0o600 });
	}

	private apply(event: ClarificationEvent): void {
		const key = clarificationKey(event.conversationId, event.requestId, event.callId);
		if (event.type === "clarification.requested") {
			if (this.clarifications.has(key)) throw new Error("The clarification log contains a duplicate request.");
			const { type: _type, eventId: _eventId, ...request } = event;
			this.clarifications.set(key, { ...request, state: "pending" });
			return;
		}
		const existing = this.clarifications.get(key);
		if (!existing || existing.state === "resolved") throw new Error("The clarification log contains a reply without one pending request.");
		if (event.type === "clarification.cancelled") {
			this.clarifications.delete(key);
			return;
		}
		this.clarifications.set(key, { ...existing, state: "resolved", reply: event.reply, resolvedAt: event.resolvedAt });
	}
}

function clarificationKey(conversationId: string, requestId: string, callId: string): string {
	return JSON.stringify([conversationId, requestId, callId]);
}

function sameRequest(clarification: Clarification, request: ClarificationRequest): boolean {
	return clarification.conversationId === request.conversationId && clarification.requestId === request.requestId &&
		clarification.callId === request.callId && clarification.taskId === request.taskId &&
		clarification.question === request.question && clarification.createdAt === request.createdAt &&
		clarification.actionName === request.actionName;
}

function parseEvent(value: unknown): ClarificationEvent {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		throw new Error("The clarification log contains an invalid event.");
	// JSON event records are plain objects after the local log trust-boundary check above.
	const record = value as Record<string, unknown>;
	if (typeof record.eventId !== "string" || typeof record.type !== "string" ||
		typeof record.conversationId !== "string" || typeof record.requestId !== "string" || typeof record.callId !== "string" ||
		typeof record.taskId !== "number" || !Number.isSafeInteger(record.taskId))
		throw new Error("The clarification log contains an invalid event.");
	if (record.type === "clarification.requested" && typeof record.question === "string" && typeof record.createdAt === "string")
		return {
			type: "clarification.requested",
			eventId: record.eventId,
			conversationId: record.conversationId,
			requestId: record.requestId,
			callId: record.callId,
			taskId: record.taskId,
			question: record.question,
			createdAt: record.createdAt,
			...(typeof record.actionName === "string" ? { actionName: record.actionName } : {}),
		};
	if (record.type === "clarification.resolved" && typeof record.reply === "string" && typeof record.resolvedAt === "string")
		return {
			type: "clarification.resolved",
			eventId: record.eventId,
			conversationId: record.conversationId,
			requestId: record.requestId,
			callId: record.callId,
			taskId: record.taskId,
			reply: record.reply,
			resolvedAt: record.resolvedAt,
		};
	if (record.type === "clarification.cancelled")
		return {
			type: "clarification.cancelled",
			eventId: record.eventId,
			conversationId: record.conversationId,
			requestId: record.requestId,
			callId: record.callId,
			taskId: record.taskId,
		};
	throw new Error("The clarification log contains an invalid event.");
}
