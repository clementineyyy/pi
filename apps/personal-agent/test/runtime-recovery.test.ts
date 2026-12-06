// Public HTTP/SSE recovery coverage for cloud-owned agent work (issue #3).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

type ModelCall = {
	readonly body: string;
	readonly response: ServerResponse;
	readonly aborted: Promise<void>;
};

type ModelResponse = (call: ModelCall) => Promise<void>;

test(
	"cloud tasks keep running after client disconnect and resume after a process restart",
	{ timeout: 45_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-recovery-"));
		const databasePath = join(directory, "agent.sqlite");
		const sessionArchiveDir = join(directory, "sessions");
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
			AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir,
		};
		let service = await startPersonalAgentServer({ env });
		let origin = `http://${service.host}:${service.port}`;

		try {
			const firstRequest = {
				requestId: "disconnect-request-1",
				request: "Finish even when the browser closes.",
			};
			const firstTask = await submit(origin, firstRequest);
			const archiveFiles = (await readdir(sessionArchiveDir)).filter((file) => file.endsWith(".jsonl"));
			assert.equal(archiveFiles.length, 1);
			const archivedEntries = (await readFile(join(sessionArchiveDir, archiveFiles[0]!), "utf8"))
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { type: string; customType?: string; data?: { event?: { requestId?: string; type?: string } } });
			assert.ok(archivedEntries.some((entry) => entry.type === "custom" && entry.customType === "personal-agent.state.v1" && entry.data?.event?.type === "submission.accepted" && entry.data.event.requestId === firstRequest.requestId));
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

test("the service does not start when its session archive directory cannot host the index", { timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-archive-failure-"));
	const archivePath = join(directory, "archive-is-a-file");
	await writeFile(archivePath, "not a directory");
	let modelCalls = 0;
	const endpoint = createServer((_request, response) => {
		modelCalls++;
		response.writeHead(500).end("The model must not be called for an unarchived task.");
	});
	await listen(endpoint);
	const address = endpoint.address() as AddressInfo;
	t.after(async () => {
		await close(endpoint);
		await rm(directory, { recursive: true, force: true });
	});
	await assert.rejects(() => startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "controlled-test-model",
			AGENT_MODEL_API_KEY: "controlled-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: archivePath,
		},
	}));
	assert.equal(modelCalls, 0);
	assert.equal(endpoint.listening, true);
});

test("conversation metadata is rebuilt from JSONL when the SQLite index is missing or corrupt", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-index-recovery-"));
	const sessionArchiveDir = join(directory, "sessions");
	const endpoint = createServer((_request, response) => writeCompletion(response, "A durable preview from the assistant."));
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "indexed-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir,
	};
	let service = await startPersonalAgentServer({ env });
	let origin = `http://${service.host}:${service.port}`;
	t.after(async () => {
		await service.close();
		await close(endpoint);
		await rm(directory, { recursive: true, force: true });
	});

	const accepted = await submit(origin, {
		requestId: "indexed-request-1",
		request: "Find this conversation from its indexed metadata.",
	});
	await waitFor(async () => (await getTask(origin, accepted.id)).state === "succeeded" ? true : undefined);
	const beforeRestart = await listConversations(origin);
	assert.equal(beforeRestart.length, 1);
	assert.equal(beforeRestart[0]?.conversationId, accepted.conversationId);
	assert.equal(beforeRestart[0]?.preview, "Find this conversation from its indexed metadata.");

	await service.close();
	service = await startPersonalAgentServer({ env });
	origin = `http://${service.host}:${service.port}`;
	assert.deepEqual(await listConversations(origin), beforeRestart);

	await service.close();
	await writeFile(join(sessionArchiveDir, "session-index.sqlite"), "not a SQLite database");
	service = await startPersonalAgentServer({ env });
	origin = `http://${service.host}:${service.port}`;
	assert.deepEqual(await listConversations(origin), beforeRestart);
});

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

async function listConversations(origin: string): Promise<readonly {
	readonly conversationId: string;
	readonly sessionId: string;
	readonly preview: string;
	readonly modelId?: string;
	readonly recency: string;
}[]> {
	const response = await fetch(`${origin}/api/conversations`);
	assert.equal(response.status, 200);
	return await response.json() as readonly {
		readonly conversationId: string;
		readonly sessionId: string;
		readonly preview: string;
		readonly modelId?: string;
		readonly recency: string;
	}[];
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
