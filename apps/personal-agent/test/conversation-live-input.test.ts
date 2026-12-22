// Keeps messages sent during an active conversation in the current agent run.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("a message sent while a conversation is running steers the same run", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-live-input-"));
	const firstResponse = deferred<ServerResponse>();
	const requests: Record<string, unknown>[] = [];
	let modelRequests = 0;
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
		modelRequests += 1;
		if (modelRequests === 1) {
			firstResponse.resolve(response);
			response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
			return;
		}
		writeAssistantAnswer(response, "The updated answer is ready.");
	});
	await listen(model);
	const address = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "live-input-test-model",
			AGENT_MODEL_API_KEY: "live-input-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const first = await submit(origin, { requestId: "live-input-first", request: "Start a long task." });
	await firstResponse.promise;
	const updateResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "live-input-update", request: "Also include the latest test result.", conversationId: first.conversationId }),
	});
	assert.equal(updateResponse.status, 202);
	const update = await updateResponse.json() as ResearchTask;
	assert.equal(update.conversationId, first.conversationId);

	const initialResponse = await firstResponse.promise;
	writeAssistantAnswer(initialResponse, "The original work has begun.");
	await waitFor(() => modelRequests === 2 ? true : undefined);
	const messages = requests[1]?.messages;
	assert.ok(Array.isArray(messages));
	assert.equal(messages.some((message) => isMessage(message) && message.content === "Also include the latest test result."), true);
});

test("a follow-up message starts after the current answer", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-follow-up-"));
	const firstResponse = deferred<ServerResponse>();
	const requests: Record<string, unknown>[] = [];
	let modelRequests = 0;
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
		modelRequests += 1;
		if (modelRequests === 1) {
			firstResponse.resolve(response);
			response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
			return;
		}
		writeAssistantAnswer(response, "The follow-up is complete.");
	});
	await listen(model);
	const address = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "follow-up-test-model",
			AGENT_MODEL_API_KEY: "follow-up-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const first = await submit(origin, { requestId: "follow-up-first", request: "Finish this answer first." });
	await firstResponse.promise;
	const followUp = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "follow-up-next", request: "Then check one more detail.", conversationId: first.conversationId, delivery: "followUp" }),
	});
	assert.equal(followUp.status, 202);

	writeAssistantAnswer(await firstResponse.promise, "The current answer is complete.");
	await waitFor(() => modelRequests === 2 ? true : undefined);
	const messages = requests[1]?.messages;
	assert.ok(Array.isArray(messages));
	assert.equal(messages.some((message) => isMessage(message) && message.content === "Then check one more detail."), true);
});

function submit(origin: string, body: { requestId: string; request: string }): Promise<ResearchTask> {
	return fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	}).then(async (response) => {
		assert.equal(response.status, 202);
		return response.json() as Promise<ResearchTask>;
	});
}

function writeAssistantAnswer(response: ServerResponse, content: string): void {
	if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

function isMessage(value: unknown): value is { readonly content: unknown } {
	return value !== null && typeof value === "object" && "content" in value;
}

function deferred<T>() {
	let resolve = (_value: T): void => {};
	const promise = new Promise<T>((complete) => { resolve = complete; });
	return { promise, resolve };
}

async function waitFor<T>(read: () => T | undefined): Promise<T> {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		const value = read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("The second model request did not start.");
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
