// Public HTTP/SSE recovery coverage for cloud-owned agent work (issue #3).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

type ModelCall = {
	readonly body: string;
	readonly response: ServerResponse;
	readonly aborted: Promise<void>;
};

type ModelResponse = (call: ModelCall) => Promise<void>;

test(
	"unfinished submissions restore the archived model context checkpoint before continuing",
	{ timeout: 30_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-checkpoint-recovery-"));
		const sessionDir = join(directory, "sessions");
		const conversationId = "checkpoint-conversation";
		const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId });
		archive.append({
			type: "submission.accepted",
			eventId: "submission:checkpoint-request",
			requestId: "checkpoint-request",
			mode: "chat",
			request: "Summarize the source file and retain the result.",
			submittedAt: new Date().toISOString(),
		});
		archive.appendMigratedMessage({
			type: "migration.message",
			eventId: "checkpoint:tool-call",
			requestId: "checkpoint-request",
			sourceEntryId: "3",
			messageIndex: 0,
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "call-read-source", name: "powershell", arguments: { command: "Get-Content source.txt" } }],
				api: "openai-completions",
				provider: "personal-agent",
				model: "checkpoint-test-model",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "toolUse",
				timestamp: Date.now(),
			},
		});
		archive.appendMigratedMessage({
			type: "migration.message",
			eventId: "checkpoint:tool-result",
			requestId: "checkpoint-request",
			sourceEntryId: "3",
			messageIndex: 1,
			message: {
				role: "toolResult",
				toolCallId: "call-read-source",
				toolName: "powershell",
				content: [{ type: "text", text: "The source file says: checkpoint evidence." }],
				isError: false,
				timestamp: Date.now(),
			},
		});
		archive.append({
			type: "submission.state",
			eventId: "submission-state:checkpoint-request:running",
			requestId: "checkpoint-request",
			state: "running",
			updatedAt: new Date().toISOString(),
		});
		archive.append({
			type: "task.checkpoint",
			eventId: "task-checkpoint:checkpoint-request:execution:running",
			taskId: "checkpoint-request",
			checkpoint: JSON.stringify({ state: "running", entry: 3 }),
			createdAt: new Date().toISOString(),
		});
		assert.ok(archive.modelMessages().some((message) => message.role === "toolResult"));

		const calls: ModelCall[] = [];
		const endpoint = createServer(async (request, response) => {
			if (request.method !== "POST" || request.url !== "/chat/completions") {
				response.writeHead(404).end();
				return;
			}
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			const call = { body, response, aborted: Promise.resolve() };
			calls.push(call);
			writeCompletion(response, "Checkpoint continuation completed.");
		});
		await listen(endpoint);

		const address = endpoint.address() as AddressInfo;
		const service = await startPersonalAgentServer({
			env: {
				AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
				AGENT_MODEL_ID: "checkpoint-test-model",
				AGENT_MODEL_API_KEY: "checkpoint-test-key",
				AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
				AGENT_SESSION_ARCHIVE_DIR: sessionDir,
			},
		});
		t.after(async () => {
			await service.close();
			await close(endpoint);
			await rm(directory, { recursive: true, force: true });
		});

		const call = await waitFor(() => calls[0]);
		const messages = (JSON.parse(call.body) as { readonly messages: readonly { readonly role: string; readonly content?: string | readonly { readonly type: string; readonly text?: string }[] }[] }).messages;
		assert.ok(
			messages.some((message) => message.role === "tool" && JSON.stringify(message.content).includes("checkpoint evidence")),
			JSON.stringify(messages),
		);
		const lastUser = [...messages].reverse().find((message) => message.role === "user");
		assert.ok(lastUser);
		assert.ok(JSON.stringify(lastUser.content).includes("Continue the interrupted task from checkpoint entry 3"));
		assert.ok(messages.some((message) => message.role === "user" && message.content === "Summarize the source file and retain the result."));
		await waitFor(async () => {
			const response = await fetch(`http://${service.host}:${service.port}/api/tasks/checkpoint-request`);
			return response.status === 200 && ((await response.json()) as ResearchTask).state === "succeeded" ? true : undefined;
		});
		const exported = await fetch(`http://${service.host}:${service.port}/api/export`).then((response) => response.json()) as {
			readonly files: readonly { readonly content: string }[];
		};
		const exportedTranscript = exported.files.map((file) => file.content).join("\n");
		assert.equal(exportedTranscript.split("checkpoint:tool-result").length - 1, 1, "reconstructed runtime context is not written back as a duplicate transcript");
	},
);

// Regression coverage for GitHub issue #9.
test(
	"cloud tasks keep running after client disconnect and resume after a process restart",
	{ timeout: 45_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-recovery-"));
		const databasePath = join(directory, "agent.sqlite");
		const responses: ModelResponse[] = [];
		const calls: ModelCall[] = [];
		const endpoint = createServer(async (request, response) => {
			if (request.method !== "POST" || request.url !== "/chat/completions") {
				response.writeHead(404).end();
				return;
			}
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			let resolveAborted = (): void => {};
			const aborted = new Promise<void>((resolve) => {
				resolveAborted = resolve;
			});
			response.once("close", () => {
				if (!response.writableEnded) resolveAborted();
			});
			const call = { body, response, aborted };
			calls.push(call);
			const respond = responses.shift();
			if (!respond) {
				response.writeHead(500).end("No scripted model response.");
				return;
			}
			try {
				await respond(call);
			} catch (error) {
				if (!response.destroyed && !response.headersSent) response.writeHead(500).end(String(error));
			}
		});
		await listen(endpoint);
		t.after(async () => {
			await close(endpoint);
			await rm(directory, { recursive: true, force: true });
		});

		const firstAnswer = deferred<void>();
		responses.push(async (call) => {
			await firstAnswer.promise;
			writeCompletion(call.response, "This finished while the client was disconnected.");
		});

		const restartAnswer = deferred<void>();
		responses.push(async (call) => {
			await call.aborted;
		});
		responses.push(async (call) => {
			await restartAnswer.promise;
			writeCompletion(call.response, "This task resumed after restart.");
		});

		const modelAddress = endpoint.address() as AddressInfo;
		const env: NodeJS.ProcessEnv = {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "controlled-test-model",
			AGENT_MODEL_API_KEY: "controlled-test-key",
			AGENT_STORAGE_PATH: databasePath,
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		};
		let service = await startPersonalAgentServer({ env });
		let origin = `http://${service.host}:${service.port}`;

		try {
			const firstRequest = {
				requestId: "disconnect-request-1",
				request: "Finish even when the browser closes.",
			};
			const firstTask = await submit(origin, firstRequest);
			await waitFor(() => calls.length >= 1);

			const disconnectedClient = new SseReader(await fetch(conversationEventsUrl(origin, firstTask.conversationId)));
			const connectedClient = new SseReader(await fetch(conversationEventsUrl(origin, firstTask.conversationId)));
			for (const client of [disconnectedClient, connectedClient]) {
				const initialSnapshot = await client.next();
				assert.equal(initialSnapshot.event, "snapshot");
				assert.ok(taskInSnapshot(initialSnapshot.data, firstTask.id));
			}
			await disconnectedClient.cancel();

			firstAnswer.resolve();
			const liveUpdate = await connectedClient.next();
			assert.equal(liveUpdate.event, "task");
			assert.equal((liveUpdate.data as ResearchTask).state, "succeeded");
			assert.equal((liveUpdate.data as ResearchTask).summary, "This finished while the client was disconnected.");
			await connectedClient.cancel();

			const reconnectedClient = new SseReader(await fetch(conversationEventsUrl(origin, firstTask.conversationId)));
			const caughtUpSnapshot = await reconnectedClient.next();
			assert.equal(caughtUpSnapshot.event, "snapshot");
			assert.ok(taskInSnapshot(caughtUpSnapshot.data, firstTask.id));
			assert.equal((caughtUpSnapshot.data as ResearchTask[]).find((task) => task.id === firstTask.id)?.state, "succeeded");
			await reconnectedClient.cancel();

			const exported = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
				readonly files: readonly { readonly content: string }[];
			};
			const exportedSession = exported.files.find((file) => file.content.includes(firstTask.conversationId));
			assert.ok(exportedSession, "the accepted conversation is present in the session export");
			assert.ok(exportedSession.content.includes("This finished while the client was disconnected."), "the exact assistant model message is archived");
			assert.ok(exportedSession.content.includes("submission.state"), "the completed submission state is archived");

			const restartRequest = {
				requestId: "restart-request-2",
				request: "Resume this work after the cloud process restarts.",
			};
			const acceptedBeforeRestart = await submit(origin, restartRequest);
			await waitFor(() => calls.length >= 2);
			const beforeRestart = await getTask(origin, acceptedBeforeRestart.id);
			assert.equal(beforeRestart.state, "running");

			await service.close();
			service = await startPersonalAgentServer({ env });
			origin = `http://${service.host}:${service.port}`;
			const retried = await submit(origin, restartRequest);
			assert.equal(retried.id, acceptedBeforeRestart.id);
			await waitFor(() => calls.length >= 3);
			assert.equal(calls.length, 3, "retrying after restart must not start a duplicate model call");
			const resumedCall = calls[2]!;
			restartAnswer.resolve();
			await waitFor(() => resumedCall.response.writableEnded ? true : undefined);
			const completedAfterRestart = await waitFor(async () => {
				const task = await getTask(origin, acceptedBeforeRestart.id);
				return task.state === "succeeded" ? task : undefined;
			});
			assert.equal(completedAfterRestart.summary, "This task resumed after restart.");
			const reopenedExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
				readonly files: readonly { readonly content: string }[];
			};
			assert.ok(reopenedExport.files.some((file) => file.content.includes("This task resumed after restart.")), "the transcript remains in JSONL after reopening the service");

			const recoveredStream = new SseReader(await fetch(conversationEventsUrl(origin, acceptedBeforeRestart.conversationId)));
			const recoveredSnapshot = await recoveredStream.next();
			assert.equal(recoveredSnapshot.event, "snapshot");
			assert.ok(taskInSnapshot(recoveredSnapshot.data, acceptedBeforeRestart.id));
			const recoveredTask = (recoveredSnapshot.data as ResearchTask[]).find((task) => task.id === acceptedBeforeRestart.id);
			assert.equal(recoveredTask?.state, "succeeded");
			assert.equal(recoveredTask?.summary, "This task resumed after restart.");
			await recoveredStream.cancel();

			const allTasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
			assert.equal(allTasks.filter((task) => task.id === restartRequest.requestId).length, 1);
			assert.equal(calls.length, 3, "one initial model call and one resumed call should exist for the retried request");
		} finally {
			await service.close();
		}
	},
);

class SseReader {
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
	private readonly decoder = new TextDecoder();
	private buffered = "";

	constructor(response: Response) {
		assert.equal(response.status, 200);
		assert.ok(response.body);
		this.reader = response.body.getReader();
	}

	async next(): Promise<{ readonly event: string; readonly data: unknown }> {
		for (;;) {
			const end = this.buffered.indexOf("\n\n");
			if (end >= 0) {
				const block = this.buffered.slice(0, end);
				this.buffered = this.buffered.slice(end + 2);
				const event = block.split("\n").find((line) => line.startsWith("event: "))?.slice(7) ?? "message";
				const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
				if (data !== undefined) return { event, data: JSON.parse(data) as unknown };
				continue;
			}
			const { done, value } = await this.reader.read();
			if (done) throw new Error("The SSE stream ended before the expected event.");
			this.buffered += this.decoder.decode(value, { stream: true });
		}
	}

	cancel(): Promise<void> {
		return this.reader.cancel();
	}
}

async function submit(origin: string, request: { readonly requestId: string; readonly request: string }): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(request),
	});
	assert.equal(response.status, 202);
	return await response.json() as ResearchTask;
}

async function getTask(origin: string, id: string): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`);
	assert.equal(response.status, 200);
	return await response.json() as ResearchTask;
}

function conversationEventsUrl(origin: string, conversationId: string): string {
	return `${origin}/api/conversations/${encodeURIComponent(conversationId)}/events`;
}

function taskInSnapshot(snapshot: unknown, taskId: string): boolean {
	return Array.isArray(snapshot) && snapshot.some((task) => task !== null && typeof task === "object" && "id" in task && task.id === taskId);
}

function writeCompletion(response: ServerResponse, answer: string): void {
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
	});
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-recovery",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-test-model",
		choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }],
	})}\n\n`);
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-recovery",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-test-model",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	})}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
	let resolvePromise: (value: T) => void = () => {};
	const promise = new Promise<T>((resolve) => {
		resolvePromise = resolve;
	});
	return { promise, resolve: resolvePromise };
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for the recovery condition.");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}
