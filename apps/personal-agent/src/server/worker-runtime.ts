// Starts and controls one isolated Personal Agent worker process.

import { fork, type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import type { CreateTaskRequest, ResearchTask } from "../shared/contracts.ts";
import type { PcApprovalRequest, PcCommand, PcCommandResult } from "./pc-companion.ts";
import type { WorkerChildResult } from "./worker-delegation-tool.ts";
import { isTaskFileReferences } from "./task-file-references.ts";
import { startPersonalAgentServer } from "./server.ts";

const START_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

export type PersonalAgentWorkerOptions = {
	readonly id: string;
	readonly stateDirectory: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly onDelegate?: (conversationId: string, callId: string, requests: readonly string[]) => Promise<readonly WorkerChildResult[]>;
};

type WorkerRequest =
	| { readonly type: "assign"; readonly id: number; readonly input: CreateTaskRequest }
	| { readonly type: "branchConversation"; readonly id: number; readonly conversationId: string; readonly requestId: string }
	| { readonly type: "get"; readonly id: number; readonly taskId: string }
	| { readonly type: "rename"; readonly id: number; readonly conversationId: string; readonly title: string }
	| { readonly type: "deleteConversation"; readonly id: number; readonly conversationId: string }
	| { readonly type: "cancelConversation"; readonly id: number; readonly conversationId: string }
	| { readonly type: "clearAccountData"; readonly id: number }
	| { readonly type: "list"; readonly id: number }
	| { readonly type: "stop"; readonly id: number };

type WorkerReply = { readonly type: "reply"; readonly id: number; readonly ok: true; readonly value: unknown }
	| { readonly type: "reply"; readonly id: number; readonly ok: false; readonly error: string };
type WorkerEvent = { readonly type: "ready"; readonly port: number } | { readonly type: "fatal"; readonly error: string };
type WorkerDelegationRequest = { readonly type: "delegate"; readonly id: number; readonly conversationId: string; readonly callId: string; readonly requests: readonly string[] };
type WorkerDelegationReply = { readonly type: "delegate-reply"; readonly id: number; readonly ok: true; readonly results: readonly WorkerChildResult[] }
	| { readonly type: "delegate-reply"; readonly id: number; readonly ok: false; readonly error: string };
type WorkerRequestInput =
	| { readonly type: "assign"; readonly input: CreateTaskRequest }
	| { readonly type: "branchConversation"; readonly conversationId: string; readonly requestId: string }
	| { readonly type: "get"; readonly taskId: string }
	| { readonly type: "rename"; readonly conversationId: string; readonly title: string }
	| { readonly type: "deleteConversation"; readonly conversationId: string }
	| { readonly type: "cancelConversation"; readonly conversationId: string }
	| { readonly type: "clearAccountData" }
	| { readonly type: "list" }
	| { readonly type: "stop" };

/** Starts one worker with private task storage and an authenticated loopback-only task API. */
export class PersonalAgentWorker {
	private readonly child: ChildProcess;
	private readonly port: number;
	private readonly companionToken: string | undefined;
	private readonly onDelegate: PersonalAgentWorkerOptions["onDelegate"];
	private nextRequestId = 0;
	private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
	private closing: Promise<void> | undefined;

	private constructor(child: ChildProcess, port: number, companionToken: string | undefined, onDelegate: PersonalAgentWorkerOptions["onDelegate"]) {
		this.child = child;
		this.port = port;
		this.companionToken = companionToken;
		this.onDelegate = onDelegate;
		child.on("message", (message: unknown) => this.receive(message));
		child.once("exit", (code, signal) => this.failPending(new Error(`Worker exited (${code ?? signal ?? "unknown"}).`)));
		child.once("error", (error) => this.failPending(error));
	}

	/** Starts a worker process and waits until its private Personal Agent service is ready. */
	static async start(options: PersonalAgentWorkerOptions): Promise<PersonalAgentWorker> {
		const id = workerId(options.id);
		const stateDirectory = resolve(options.stateDirectory);
		await mkdir(stateDirectory, { recursive: true });
		const env: NodeJS.ProcessEnv = {
			...process.env,
			...options.env,
			AGENT_HOST: "127.0.0.1",
			PORT: "0",
			AGENT_STORAGE_PATH: join(stateDirectory, "worker.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(stateDirectory, "sessions"),
			AGENT_CAPABILITY_PACKAGE_DIR: resolve(options.env?.AGENT_SESSION_ARCHIVE_DIR ?? process.env.AGENT_SESSION_ARCHIVE_DIR ?? ".personal-agent-data/sessions"),
			AGENT_WORKER_ID: id,
		};
		const child = fork(fileURLToPath(new URL("./worker-process.ts", import.meta.url)), [], {
			cwd: process.cwd(),
			env,
			execArgv: process.execArgv,
			stdio: ["ignore", "inherit", "inherit", "ipc"],
		});
		try {
			const event = await waitForWorkerEvent(child, START_TIMEOUT_MS);
			if (event.type === "fatal") throw new Error(`Worker ${id} failed to start: ${event.error}`);
			return new PersonalAgentWorker(child, event.port, env.AGENT_PC_COMPANION_TOKEN, options.onDelegate);
		} catch (error) {
			child.kill();
			throw error;
		}
	}

	/** Assigns a task to this worker's private service. */
	async assign(input: CreateTaskRequest): Promise<ResearchTask> {
		return decodeResearchTask(await this.request({ type: "assign", input }));
	}

	/** Forks one worker conversation through the selected user message. */
	async branchConversation(conversationId: string, requestId: string): Promise<string | undefined> {
		const value = await this.request({ type: "branchConversation", conversationId, requestId });
		if (!isRecord(value) || typeof value.conversationId !== "string") return undefined;
		return value.conversationId;
	}

	/** Reads one task assigned to this worker. */
	async get(taskId: string): Promise<ResearchTask | undefined> {
		const value = await this.request({ type: "get", taskId });
		return value === null ? undefined : decodeResearchTask(value);
	}

	/** Lists the tasks currently stored by this worker. */
	async list(): Promise<readonly ResearchTask[]> {
		const value = await this.request({ type: "list" });
		if (!Array.isArray(value)) throw new Error("Worker returned an invalid task list.");
		return value.map(decodeResearchTask);
	}

	/** Renames a conversation owned by this worker. */
	async renameConversation(conversationId: string, title: string): Promise<string | undefined> {
		const value = await this.request({ type: "rename", conversationId, title });
		return isRecord(value) && typeof value.title === "string" ? value.title : undefined;
	}

	/** Deletes a conversation owned by this worker. */
	async deleteConversation(conversationId: string): Promise<boolean> {
		const value = await this.request({ type: "deleteConversation", conversationId });
		return isRecord(value) && value.deleted === true;
	}

	/** Cancels active work in a conversation owned by this worker. */
	async cancelConversation(conversationId: string): Promise<boolean> {
		const value = await this.request({ type: "cancelConversation", conversationId });
		return isRecord(value) && value.cancelled === true;
	}

	/** Clears all stored user data in this isolated worker process. */
	async clearAccountData(): Promise<void> {
		await this.request({ type: "clearAccountData" });
	}

	/** Waits for a PC command queued by this worker's governed task service. */
	async nextPcCommand(timeoutMs: number): Promise<PcCommand | undefined> {
		const value = await this.companionRequest(`/api/companion/commands/next?timeoutMs=${timeoutMs}`, { method: "GET" });
		return value === null ? undefined : decodePcCommand(value);
	}

	/** Delivers a PC command result to the worker that owns its pending execution. */
	async reportPcCommand(commandId: string, result: PcCommandResult): Promise<"accepted" | "unknown"> {
		const value = await this.companionRequest(`/api/companion/commands/${encodeURIComponent(commandId)}/result`, { method: "POST", body: JSON.stringify(result) });
		if (!isRecord(value) || (value.accepted !== true && value.accepted !== false)) throw new Error("Worker returned an invalid PC command result response.");
		return value.accepted ? "accepted" : "unknown";
	}

	/** Acknowledges a completed PC command in the owning worker. */
	async acknowledgePcCommand(commandId: string): Promise<boolean> {
		return await this.companionRequest(`/api/companion/commands/${encodeURIComponent(commandId)}/ack`, { method: "POST" }) === null;
	}

	/** Sends a PC process state update to the worker that owns the process. */
	async updatePcProcess(processId: string, result: PcCommandResult): Promise<boolean> {
		await this.companionRequest(`/api/companion/processes/${encodeURIComponent(processId)}`, { method: "POST", body: JSON.stringify(result) });
		return true;
	}

	/** Lists approvals waiting in this worker's governed capability service. */
	async pendingApprovals(): Promise<readonly PcApprovalRequest[]> {
		return await this.readWorkerApi<PcApprovalRequest[]>("/api/approvals");
	}

	/** Delivers a command-bound approval decision to this worker. */
	async decideApproval(commandId: string, command: string, approved: boolean): Promise<"accepted" | "mismatch" | "unknown"> {
		try {
			await this.readWorkerApi(`/api/approvals/${encodeURIComponent(commandId)}`, { method: "POST", body: JSON.stringify({ command, approved }) });
			return "accepted";
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (message.includes("changed after it was shown")) return "mismatch";
			if (message.includes("no longer pending")) return "unknown";
			throw error;
		}
	}

	private async companionRequest(path: string, init: RequestInit): Promise<unknown> {
		if (!this.companionToken) throw new Error("The worker PC companion is not configured.");
		return await this.readWorkerApi(path, { ...init, headers: { Authorization: `Bearer ${this.companionToken}`, ...(init.headers ?? {}) } });
	}

	private async readWorkerApi<T = unknown>(path: string, init: RequestInit = {}): Promise<T> {
		const response = await fetch(`http://127.0.0.1:${this.port}${path}`, init);
		if (response.status === 204) return null as T;
		const value: unknown = await response.json();
		if (!response.ok) {
			const message = isRecord(value) && typeof value.error === "string" ? value.error : `Worker API returned HTTP ${response.status}.`;
			throw new Error(message);
		}
		return value as T;
	}

	/** Stops the worker service and waits for its process to exit. */
	close(): Promise<void> {
		if (this.closing) return this.closing;
		this.closing = this.stop();
		return this.closing;
	}

	private async request(request: WorkerRequestInput): Promise<unknown> {
		if (this.child.exitCode !== null || this.child.signalCode !== null) throw new Error("Worker is no longer running.");
		const id = ++this.nextRequestId;
		const message = { ...request, id } as WorkerRequest;
		const response = new Promise<unknown>((resolveReply, rejectReply) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				rejectReply(new Error("Worker request timed out."));
			}, REQUEST_TIMEOUT_MS);
			this.pending.set(id, { resolve: resolveReply, reject: rejectReply, timer });
		});
		try {
			this.child.send(message, (error) => {
				if (!error) return;
				const pending = this.pending.get(id);
				if (!pending) return;
				clearTimeout(pending.timer);
				this.pending.delete(id);
				pending.reject(error);
			});
		} catch (error) {
			const pending = this.pending.get(id);
			if (pending) {
				clearTimeout(pending.timer);
				this.pending.delete(id);
			}
			throw error;
		}
		return response;
	}

	private receive(value: unknown): void {
		const delegation = workerDelegationRequest(value);
		if (delegation) {
			void this.answerDelegation(delegation);
			return;
		}
		const message = workerReply(value);
		if (!message) {
			this.failPending(new Error("Worker sent an invalid IPC message."));
			return;
		}
		const pending = this.pending.get(message.id);
		if (!pending) return;
		clearTimeout(pending.timer);
		this.pending.delete(message.id);
		if (message.ok) pending.resolve(message.value);
		else pending.reject(new Error(message.error));
	}

	private async answerDelegation(request: WorkerDelegationRequest): Promise<void> {
		let reply: WorkerDelegationReply;
		try {
			if (!this.onDelegate) throw new Error("The parent worker cannot delegate child tasks from this process.");
			const results = await this.onDelegate(request.conversationId, request.callId, request.requests);
			reply = { type: "delegate-reply", id: request.id, ok: true, results };
		} catch (error) {
			reply = { type: "delegate-reply", id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		if (this.child.connected) this.child.send(reply);
	}

	private failPending(error: Error): void {
		for (const pending of this.pending.values()) {
			clearTimeout(pending.timer);
			pending.reject(error);
		}
		this.pending.clear();
	}

	private async stop(): Promise<void> {
		if (this.child.exitCode !== null || this.child.signalCode !== null) return;
		try {
			await this.request({ type: "stop" });
		} catch {
			this.child.kill();
		}
		await new Promise<void>((resolveExit) => {
			if (this.child.exitCode !== null || this.child.signalCode !== null) return resolveExit();
			let killTimer: NodeJS.Timeout | undefined;
			const timer = setTimeout(() => {
				this.child.kill();
				killTimer = setTimeout(() => {
					this.child.kill("SIGKILL");
					resolveExit();
				}, 2_000);
			}, STOP_TIMEOUT_MS);
			this.child.once("exit", () => {
				clearTimeout(timer);
				if (killTimer) clearTimeout(killTimer);
				resolveExit();
			});
		});
	}
}

/** Opens a worker-local task API and serves parent IPC requests until shutdown. */
export async function runPersonalAgentWorkerProcess(): Promise<void> {
	let nextDelegationId = 0;
	const pendingDelegations = new Map<number, { resolve(results: readonly WorkerChildResult[]): void; reject(error: Error): void }>();
	const server = await startPersonalAgentServer({
		hostname: "127.0.0.1",
		port: 0,
		env: process.env,
		taskServiceOptions: {
			workerTaskDelegation: (conversationId, callId, requests) => new Promise<readonly WorkerChildResult[]>((resolveResults, rejectResults) => {
				const id = ++nextDelegationId;
				pendingDelegations.set(id, { resolve: resolveResults, reject: rejectResults });
				process.send?.({ type: "delegate", id, conversationId, callId, requests } satisfies WorkerDelegationRequest);
			}),
		},
	});
	process.send?.({ type: "ready", port: server.port } satisfies WorkerEvent);
	let closing: Promise<void> | undefined;
	const close = (): Promise<void> => {
		if (closing) return closing;
		closing = server.close();
		return closing;
	};
	process.once("SIGINT", () => void close());
	process.once("SIGTERM", () => void close());
	process.on("message", (value: unknown) => {
		const delegationReply = workerDelegationReply(value);
		if (delegationReply) {
			const pending = pendingDelegations.get(delegationReply.id);
			if (!pending) return;
			pendingDelegations.delete(delegationReply.id);
			if (delegationReply.ok) pending.resolve(delegationReply.results);
			else pending.reject(new Error(delegationReply.error));
			return;
		}
		const request = workerRequest(value);
		if (!request) {
			process.send?.({ type: "fatal", error: "Parent sent an invalid IPC request." } satisfies WorkerEvent);
			return;
		}
		void handleWorkerRequest(request, server.port).then(async (reply) => {
			process.send?.(reply);
			if (request.type === "stop") {
				await close();
				process.disconnect();
			}
		});
	});
}

function workerDelegationRequest(value: unknown): WorkerDelegationRequest | undefined {
	const requests = isRecord(value) ? value.requests : undefined;
	if (!isRecord(value) || value.type !== "delegate" || !Number.isSafeInteger(value.id) || typeof value.id !== "number" || value.id < 1 ||
		typeof value.conversationId !== "string" || typeof value.callId !== "string" || !Array.isArray(requests) || !requests.every(isString)) return undefined;
	if (requests.length < 1 || requests.length > 8 || requests.some((request) => request.length < 1 || request.length > 4_000)) return undefined;
	return { type: "delegate", id: value.id, conversationId: value.conversationId, callId: value.callId, requests };
}

function workerDelegationReply(value: unknown): WorkerDelegationReply | undefined {
	if (!isRecord(value) || value.type !== "delegate-reply" || !Number.isSafeInteger(value.id) || typeof value.id !== "number") return undefined;
	if (value.ok === false && typeof value.error === "string") return { type: "delegate-reply", id: value.id, ok: false, error: value.error };
	if (value.ok !== true || !Array.isArray(value.results) || !value.results.every(isWorkerChildResult)) return undefined;
	return { type: "delegate-reply", id: value.id, ok: true, results: value.results };
}

function isWorkerChildResult(value: unknown): value is WorkerChildResult {
	return isRecord(value) && typeof value.request === "string" && (value.state === "succeeded" || value.state === "failed") && typeof value.result === "string";
}

function isString(value: unknown): value is string {
	return typeof value === "string";
}

async function handleWorkerRequest(request: WorkerRequest, port: number): Promise<WorkerReply> {
	try {
		if (request.type === "stop") return { type: "reply", id: request.id, ok: true, value: null };
		const origin = `http://127.0.0.1:${port}`;
		if (request.type === "assign") {
			const response = await fetch(`${origin}/api/tasks`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(request.input),
			});
			return await readWorkerResponse(request.id, response);
		}
		if (request.type === "branchConversation") {
			const response = await fetch(`${origin}/api/conversations/${encodeURIComponent(request.conversationId)}/branches`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ requestId: request.requestId }),
			});
			return await readWorkerResponse(request.id, response);
		}
		if (request.type === "rename") {
			const response = await fetch(`${origin}/api/conversations/${encodeURIComponent(request.conversationId)}/title`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: request.title }),
			});
			return await readWorkerResponse(request.id, response);
		}
		if (request.type === "deleteConversation" || request.type === "cancelConversation") {
			const response = await fetch(`${origin}/api/conversations/${encodeURIComponent(request.conversationId)}${request.type === "cancelConversation" ? "/cancel" : ""}`, {
				method: request.type === "deleteConversation" ? "DELETE" : "POST",
			});
			return await readWorkerResponse(request.id, response);
		}
		if (request.type === "clearAccountData") {
			const response = await fetch(`${origin}/api/account`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ confirmation: "注销账户" }),
			});
			return await readWorkerResponse(request.id, response);
		}
		const path = request.type === "get" ? `/api/tasks/${encodeURIComponent(request.taskId)}` : "/api/tasks";
		const response = await fetch(`${origin}${path}`);
		if (request.type === "get" && response.status === 404) return { type: "reply", id: request.id, ok: true, value: null };
		return await readWorkerResponse(request.id, response);
	} catch (error) {
		return { type: "reply", id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

async function readWorkerResponse(id: number, response: Response): Promise<WorkerReply> {
	const value: unknown = await response.json();
	if (!response.ok) {
		const message = isRecord(value) && typeof value.error === "string" ? value.error : `Worker task API returned HTTP ${response.status}.`;
		return { type: "reply", id, ok: false, error: message };
	}
	return { type: "reply", id, ok: true, value };
}

async function waitForWorkerEvent(child: ChildProcess, timeoutMs: number): Promise<WorkerEvent> {
	return await new Promise<WorkerEvent>((resolveEvent, rejectEvent) => {
		const timer = setTimeout(() => finish(undefined, new Error("Worker startup timed out.")), timeoutMs);
		const message = (value: unknown): void => {
			const event = workerEvent(value);
			if (event) finish(event);
		};
		const exited = (code: number | null, signal: NodeJS.Signals | null): void => finish(undefined, new Error(`Worker exited before readiness (${code ?? signal ?? "unknown"}).`));
		const failed = (error: Error): void => finish(undefined, error);
		const finish = (event?: WorkerEvent, error?: Error): void => {
			clearTimeout(timer);
			child.off("message", message);
			child.off("exit", exited);
			child.off("error", failed);
			if (error) rejectEvent(error);
			else if (event) resolveEvent(event);
		};
		child.on("message", message);
		child.once("exit", exited);
		child.once("error", failed);
	});
}

function workerRequest(value: unknown): WorkerRequest | undefined {
	if (!isRecord(value) || !Number.isSafeInteger(value.id) || typeof value.id !== "number" || value.id < 1) return undefined;
	if (value.type === "stop" || value.type === "list") return { type: value.type, id: value.id };
	if (value.type === "clearAccountData") return { type: "clearAccountData", id: value.id };
	if (value.type === "get" && typeof value.taskId === "string") return { type: "get", id: value.id, taskId: value.taskId };
	if (value.type === "rename" && typeof value.conversationId === "string" && typeof value.title === "string")
		return { type: "rename", id: value.id, conversationId: value.conversationId, title: value.title };
	if ((value.type === "deleteConversation" || value.type === "cancelConversation") && typeof value.conversationId === "string")
		return { type: value.type, id: value.id, conversationId: value.conversationId };
	if (value.type === "assign" && isCreateTaskRequest(value.input)) return { type: "assign", id: value.id, input: value.input };
	if (value.type === "branchConversation" && typeof value.conversationId === "string" && typeof value.requestId === "string")
		return { type: "branchConversation", id: value.id, conversationId: value.conversationId, requestId: value.requestId };
	return undefined;
}

function workerReply(value: unknown): WorkerReply | undefined {
	if (!isRecord(value) || value.type !== "reply" || !Number.isSafeInteger(value.id) || typeof value.id !== "number") return undefined;
	if (value.ok === true) return { type: "reply", id: value.id, ok: true, value: value.value };
	if (value.ok === false && typeof value.error === "string") return { type: "reply", id: value.id, ok: false, error: value.error };
	return undefined;
}

function workerEvent(value: unknown): WorkerEvent | undefined {
	if (!isRecord(value)) return undefined;
	if (value.type === "ready" && typeof value.port === "number" && Number.isInteger(value.port) && value.port > 0 && value.port <= 65_535)
		return { type: "ready", port: value.port };
	if (value.type === "fatal" && typeof value.error === "string") return { type: "fatal", error: value.error };
	return undefined;
}

function isCreateTaskRequest(value: unknown): value is CreateTaskRequest {
	return isRecord(value) && typeof value.requestId === "string" && value.requestId.length > 0 &&
		typeof value.request === "string" && (value.mode === undefined || value.mode === "chat" || value.mode === "research") &&
		(value.conversationId === undefined || typeof value.conversationId === "string") &&
		(value.delivery === undefined || value.delivery === "steer" || value.delivery === "followUp") &&
		(value.fileReferences === undefined || isTaskFileReferences(value.fileReferences));
}

function decodeResearchTask(value: unknown): ResearchTask {
	if (!isRecord(value) || typeof value.id !== "string" || typeof value.conversationId !== "string" ||
		typeof value.request !== "string" || (value.mode !== "chat" && value.mode !== "research") ||
		(value.state !== "queued" && value.state !== "running" && value.state !== "succeeded" && value.state !== "failed") ||
		typeof value.createdAt !== "string" || typeof value.updatedAt !== "string" || !Array.isArray(value.sources))
		throw new Error("Worker returned an invalid task record.");
	return value as unknown as ResearchTask;
}

function decodePcCommand(value: unknown): PcCommand {
	if (!isRecord(value) || typeof value.commandId !== "string") throw new Error("Worker returned an invalid PC command.");
	if (value.kind === "execute" && typeof value.command === "string" && (value.cwd === undefined || typeof value.cwd === "string"))
		return { commandId: value.commandId, kind: "execute", command: value.command, ...(value.cwd === undefined ? {} : { cwd: value.cwd }) };
	if (value.kind === "wait" && typeof value.processId === "string" && typeof value.stdoutOffset === "number" && Number.isSafeInteger(value.stdoutOffset) && typeof value.stderrOffset === "number" && Number.isSafeInteger(value.stderrOffset) && typeof value.waitMs === "number" && Number.isSafeInteger(value.waitMs))
		return { commandId: value.commandId, kind: "wait", processId: value.processId, stdoutOffset: value.stdoutOffset, stderrOffset: value.stderrOffset, waitMs: value.waitMs };
	if (value.kind === "stdin" && typeof value.processId === "string" && typeof value.input === "string")
		return { commandId: value.commandId, kind: "stdin", processId: value.processId, input: value.input };
	if (value.kind === "terminate" && typeof value.processId === "string") return { commandId: value.commandId, kind: "terminate", processId: value.processId };
	throw new Error("Worker returned an invalid PC command.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function workerId(value: string): string {
	const id = value.trim();
	if (!/^[a-z0-9][a-z0-9_-]{0,63}$/iu.test(id)) throw new Error("Worker id must be a stable identifier.");
	return id;
}
