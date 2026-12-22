// Exercises bounded worker scheduling through real worker processes and a controlled model endpoint.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PersonalAgentWorkerPool } from "../src/server/worker-pool.ts";
import type { CoordinatedTask } from "../src/server/worker-pool.ts";

test("the worker pool rejects an invalid depth in its restored task journal (issue #39)", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-pool-journal-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	await writeFile(join(directory, "coordinator-tasks.json"), JSON.stringify({ version: 1, tasks: [{
		input: { requestId: "bad-depth", request: "Invalid hierarchy." }, domain: "general", urgency: "normal", acceptedAt: new Date().toISOString(),
		state: "queued", publicConversationId: "task-bad-depth", depth: 2,
	}] }), "utf8");
	await assert.rejects(PersonalAgentWorkerPool.open({ workers: [{ id: "worker-a", domain: "general" }], stateDirectory: directory }), /journal is invalid/u);
});

test("an urgent queued task runs before an earlier normal task without exceeding the worker limit", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-pool-"));
	const firstResponse = deferred<ServerResponse>();
	const requests: { readonly body: string; readonly response: ServerResponse }[] = [];
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		requests.push({ body, response });
		if (requests.length === 1) {
			firstResponse.resolve(response);
			response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
			return;
		}
		writeAnswer(response, "The queued task completed.");
	});
	await listen(model);
	const address = model.address() as AddressInfo;
	const pool = await PersonalAgentWorkerPool.open({
		workers: [{ id: "worker-a", domain: "general" }],
		stateDirectory: join(directory, "pool"),
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "worker-pool-test-model",
			AGENT_MODEL_API_KEY: "worker-pool-test-key",
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "worker-session"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
		},
		schedulerIntervalMs: 10,
	});
	t.after(async () => {
		await pool.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const first = await pool.create({ requestId: "worker-pool-first", request: "Long running task", mode: "chat" });
	await firstResponse.promise;
	const normal = await pool.create({ requestId: "worker-pool-normal", request: "Normal task", mode: "chat" });
	const urgent = await pool.create({ requestId: "worker-pool-urgent", request: "Urgent task", mode: "chat" }, { urgency: "urgent" });
	assert.equal(normal.state, "queued");
	assert.equal(urgent.state, "queued");
	assert.equal(requests.length, 1, "one worker runs only one independent assignment at a time");

	writeAnswer(await firstResponse.promise, "The first task completed.");
	await waitForTask(pool, first.id);
	await waitFor(() => requests.length >= 2 ? requests[1] : undefined);
	assert.match(lastUserMessage(requests[1]!.body), /Urgent task/u);
	assert.doesNotMatch(lastUserMessage(requests[1]!.body), /Long running task|Normal task/u, "an independent task receives its own worker conversation");
	await waitForTask(pool, urgent.id);
	await waitFor(() => requests.length >= 3 ? requests[2] : undefined);
	assert.match(lastUserMessage(requests[2]!.body), /Normal task/u);
	assert.doesNotMatch(lastUserMessage(requests[2]!.body), /Long running task|Urgent task/u, "queued work does not inherit another task transcript");
	assert.equal((await waitForTask(pool, normal.id)).state, "succeeded");
});

test("independent assignments run concurrently up to the configured worker count", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-concurrency-"));
	const twoWorkersStarted = deferred<void>();
	const requests: { readonly body: string; readonly response: ServerResponse }[] = [];
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		requests.push({ body, response });
		response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
		if (requests.length === 2) twoWorkersStarted.resolve();
	});
	await listen(model);
	const address = model.address() as AddressInfo;
	const pool = await PersonalAgentWorkerPool.open({
		workers: [{ id: "worker-a", domain: "general" }, { id: "worker-b", domain: "general" }],
		stateDirectory: join(directory, "pool"),
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "worker-concurrency-test-model",
			AGENT_MODEL_API_KEY: "worker-concurrency-test-key",
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "worker-session"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
		},
		schedulerIntervalMs: 10,
	});
	t.after(async () => { await pool.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const first = await pool.create({ requestId: "concurrent-one", request: "First independent task.", mode: "chat" });
	const second = await pool.create({ requestId: "concurrent-two", request: "Second independent task.", mode: "chat" });
	const queued = await pool.create({ requestId: "concurrent-three", request: "Third independent task.", mode: "chat" });
	await twoWorkersStarted.promise;
	assert.equal(requests.length, 2);
	assert.equal(queued.state, "queued");
	writeAnswer(requests[0]!.response, "First complete.");
	writeAnswer(requests[1]!.response, "Second complete.");
	await Promise.all([waitForTask(pool, first.id), waitForTask(pool, second.id)]);
	await waitFor(() => requests.length === 3 ? requests[2] : undefined);
	assert.match(lastUserMessage(requests[2]!.body), /Third independent task/u);
	writeAnswer(requests[2]!.response, "Third complete.");
	assert.equal((await waitForTask(pool, "concurrent-three")).state, "succeeded");
});

function lastUserMessage(body: string): string {
	const messages = (JSON.parse(body) as { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] }).messages;
	const user = [...messages].reverse().find((message) => message.role === "user");
	return JSON.stringify(user?.content ?? "");
}

function writeAnswer(response: ServerResponse, content: string): void {
	if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

async function waitForTask(pool: PersonalAgentWorkerPool, id: string): Promise<CoordinatedTask> {
	return waitFor(async () => {
		const task = await pool.get(id);
		return task?.state === "succeeded" || task?.state === "failed" ? task : undefined;
	});
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
	}
	throw new Error("Timed out waiting for worker scheduling.");
}

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((complete) => { resolve = complete; });
	return { promise, resolve };
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", rejectListen);
			resolveListen();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolveClose, rejectClose) => {
		server.close((error) => error ? rejectClose(error) : resolveClose());
		server.closeAllConnections();
	});
}
