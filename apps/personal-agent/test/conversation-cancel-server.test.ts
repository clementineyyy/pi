// Keeps the personal-agent server alive while a canceled submission changes its archived result.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("canceling a running conversation archives its final result without stopping the server", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-cancel-server-"));
	const pendingResponses = new Set<ServerResponse>();
	const model = createPendingModel(pendingResponses);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const fixedNow = Date.parse("2026-12-07T02:00:00.000Z");
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "conversation-cancel-server-model",
			AGENT_MODEL_API_KEY: "conversation-cancel-server-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { now: () => fixedNow, schedulerIntervalMs: 25 },
	});
	t.after(async () => {
		await service.close();
		for (const response of pendingResponses) response.destroy();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "cancel-server-request", request: "Wait for an answer that will be canceled." }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ResearchTask;
	await waitFor(() => pendingResponses.size > 0 ? true : undefined);

	const running = await fetch(`${origin}/api/tasks/${encodeURIComponent(created.id)}`);
	assert.equal(running.status, 200);
	assert.equal((await running.json() as ResearchTask).state, "running");

	const cancelled = await fetch(`${origin}/api/conversations/${encodeURIComponent(created.conversationId)}/cancel`, { method: "POST" });
	assert.equal(cancelled.status, 202);
	assert.deepEqual(await cancelled.json(), { cancelled: true });

	const terminal = await fetch(`${origin}/api/tasks/${encodeURIComponent(created.id)}`);
	assert.equal(terminal.status, 200);
	assert.equal((await terminal.json() as ResearchTask).state, "failed");
	await new Promise((resolve) => setTimeout(resolve, 100));
	assert.equal((await fetch(`${origin}/api/conversations`)).status, 200, "the server should keep serving requests after cancellation");
});

test("canceling a conversation terminates its PC process", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-cancel-pc-"));
	const pendingResponses = new Set<ServerResponse>();
	const model = createPendingModel(pendingResponses);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const broker = new PcCommandBroker();
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "conversation-cancel-pc-model",
			AGENT_MODEL_API_KEY: "conversation-cancel-pc-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		pcCommandBroker: broker,
	});
	t.after(async () => {
		await service.close();
		for (const response of pendingResponses) response.destroy();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "cancel-pc-request", request: "Wait while a PC process runs." }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ResearchTask;
	await waitFor(() => pendingResponses.size > 0 ? true : undefined);

	const first = broker.dispatch({ commandId: "cancel-pc-execute", kind: "execute", command: "Start-Sleep -Seconds 30" }, created.conversationId);
	assert.equal((await broker.next(500))?.kind, "execute");
	assert.equal(broker.report("cancel-pc-execute", { state: "running", processId: "cancel-pc-process", stdout: "", stderr: "" }), "accepted");
	await first;

	const cancellation = fetch(`${origin}/api/conversations/${encodeURIComponent(created.conversationId)}/cancel`, { method: "POST" });
	const termination = await broker.next(1_000);
	assert.deepEqual(termination, { commandId: `delete:${created.conversationId}:cancel-pc-process`, kind: "terminate", processId: "cancel-pc-process" });
	assert.equal(broker.report(termination.commandId, { state: "exited", processId: "cancel-pc-process", stdout: "", stderr: "", exitCode: 1 }), "accepted");
	assert.equal((await cancellation).status, 202);
});

test("a final failed task terminates its PC process", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-failed-pc-"));
	let releaseFailure = (): void => {};
	const failureGate = new Promise<void>((resolve) => { releaseFailure = resolve; });
	let modelRequests = 0;
	const model = createServer(async (request, response) => {
		if (request.method !== "POST") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Drain the model request before replying. */ }
		modelRequests += 1;
		await failureGate;
		response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Invalid API key" } }));
	});
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const broker = new PcCommandBroker();
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "failed-pc-model",
			AGENT_MODEL_API_KEY: "failed-pc-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		pcCommandBroker: broker,
	});
	t.after(async () => {
		releaseFailure();
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "failed-pc-request", request: "Use the PC, then handle a model failure." }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ResearchTask;
	await waitFor(() => modelRequests > 0 ? true : undefined);
	const execution = broker.dispatch({ commandId: "failed-pc-execute", kind: "execute", command: "Start-Sleep -Seconds 30" }, created.conversationId);
	assert.equal((await broker.next(500))?.kind, "execute");
	assert.equal(broker.report("failed-pc-execute", { state: "running", processId: "failed-pc-process", stdout: "", stderr: "" }), "accepted");
	await execution;

	releaseFailure();
	const termination = await broker.next(10_000);
	assert.deepEqual(termination, { commandId: `delete:${created.conversationId}:failed-pc-process`, kind: "terminate", processId: "failed-pc-process" });
	assert.equal(broker.report(termination.commandId, { state: "exited", processId: "failed-pc-process", stdout: "", stderr: "", exitCode: 1 }), "accepted");
	const failed = await waitFor(async () => {
		const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(created.id)}`);
		const task = await response.json() as ResearchTask;
		return task.state === "failed" ? task : undefined;
	});
	assert.match(failed.failure ?? "", /invalid api key/i);
});

function createPendingModel(pendingResponses: Set<ServerResponse>): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		for await (const _chunk of request) { /* Drain the model request before leaving it pending. */ }
		pendingResponses.add(response);
		response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
		response.once("close", () => pendingResponses.delete(response));
	});
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("The pending model request did not start.");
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
