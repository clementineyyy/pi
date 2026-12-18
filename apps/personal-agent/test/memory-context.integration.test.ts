// Verifies memory context and confirmation through the Personal Agent service boundary.

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMemoryStore } from "../src/server/memory-store.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("memory summary is always present and task-specific indexes are read on demand", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-context-"));
	const memoryDir = join(directory, "memory");
	const store = await openMemoryStore(memoryDir);
	const preference = await store.propose({ category: "preferences", content: "Use concise Chinese answers.", source: "Please remember concise Chinese answers." });
	await store.confirm(preference.id, "");
	const taskRule = await store.propose({
		category: "work-rules",
		content: `For repository changes, run the relevant package checks and report failures. ${"NEVER_SEND_THIS_MEMORY_BODY ".repeat(10)}`,
		source: "Please remember this repository workflow.",
	});
	await store.confirm(taskRule.id, "");
	const requests: { readonly messages: readonly { readonly role: string; readonly content: unknown }[] }[] = [];
	const endpoint = createServer(async (request, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof requests[number]);
		if (requests.length === 1) writeReadMemoryIndexCall(response);
		else writeCompletion(response, "Stored answer.");
	});
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "memory-context-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: memoryDir,
	} });
	t.after(async () => { await service.close(); await close(endpoint); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://${service.host}:${service.port}`;
	const task = await submit(origin, "Check this repository workflow.");
	await waitFor(async () => (await getTask(origin, task.id)).state === "succeeded" ? true : undefined);
	const initialMessages = JSON.stringify(requests[0]?.messages);
	assert.match(initialMessages, /Use concise Chinese answers\./u);
	assert.match(initialMessages, /Only propose a memory when this conversation contains an explicit request/u);
	assert.match(initialMessages, /Do not propose details from one-off searches, research topics, questions/u);
	assert.match(initialMessages, /The confirmation card must show that proposed content/u);
	assert.doesNotMatch(initialMessages, /For repository changes, run the relevant package checks/u);
	assert.doesNotMatch(initialMessages, /NEVER_SEND_THIS_MEMORY_BODY/u);
	const afterIndexRead = JSON.stringify(requests[1]?.messages);
	assert.match(afterIndexRead, /For repository changes, run the relevant package checks/u);
	assert.doesNotMatch(afterIndexRead, /NEVER_SEND_THIS_MEMORY_BODY/u);
	const deleted = await fetch(`${origin}/api/conversations/${encodeURIComponent(task.conversationId)}`, { method: "DELETE" });
	assert.equal(deleted.status, 200);
	assert.equal((await (await fetch(`${origin}/api/memories`)).json() as unknown[]).length, 2, "deleting a conversation leaves user memory intact");
});

test("memory proposal confirmation incorporates clarification before listing the saved item", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-confirm-"));
	const memoryDir = join(directory, "memory");
	const store = await openMemoryStore(memoryDir);
	const proposal = await store.propose({ category: "preferences", content: "Use brief answers.", source: "Please remember to be brief." });
	const endpoint = createServer((_request, response) => writeCompletion(response, "ok"));
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "memory-confirm-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: memoryDir,
	} });
	t.after(async () => { await service.close(); await close(endpoint); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://${service.host}:${service.port}`;
	const pending = await fetch(`${origin}/api/memory-proposals`);
	assert.equal((await pending.json() as { id: string }[])[0]?.id, proposal.id);
	const result = await fetch(`${origin}/api/memory-proposals/${proposal.id}`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ decision: "save", clarification: "Use concise answers in English." }),
	});
	assert.equal(result.status, 200);
	const memories = await fetch(`${origin}/api/memories`);
	const saved = await memories.json() as { readonly id: string; readonly category: string; readonly content: string }[];
	assert.match(JSON.stringify(saved), /Use brief answers\./u);
	assert.match(JSON.stringify(saved), /Use concise answers in English\./u);
	const exportResponse = await fetch(`${origin}/api/export`);
	const exported = await exportResponse.json() as { readonly files: readonly { readonly path: string; readonly content: string }[] };
	assert.deepEqual(exported.files.map((file) => file.path), [
		`memory/preferences/${saved[0]?.id}.md`,
		"memory/preferences/index.md",
	].sort());
	assert.match(exported.files.find((file) => file.path.endsWith("index.md"))?.content ?? "", /preferences/u);
	const edited = await fetch(`${origin}/api/memories/${saved[0]?.id}`, {
		method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: "Use concise English answers for technical requests." }),
	});
	assert.equal(edited.status, 200);
	assert.match(await (await store.indexes())[0]?.content ?? "", /technical requests/u);
	assert.equal((await fetch(`${origin}/api/memories/${saved[0]?.id}`, { method: "DELETE" })).status, 200);
	assert.deepEqual(await (await fetch(`${origin}/api/memories`)).json(), []);
	assert.deepEqual(await (await fetch(`${origin}/api/memory-proposals`)).json(), []);
});

test("the model can propose a memory from an exact user quote without blocking the task", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-proposal-"));
	let requestCount = 0;
	let releaseSecondResponse: (() => void) | undefined;
	let notifySecondRequest: (() => void) | undefined;
	const secondRequest = new Promise<void>((resolve) => { notifySecondRequest = resolve; });
	const secondResponse = new Promise<void>((resolve) => { releaseSecondResponse = resolve; });
	const modelRequests: string[] = [];
	const endpoint = createServer(async (request, response) => {
		requestCount++;
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		modelRequests.push(Buffer.concat(chunks).toString("utf8"));
		if (requestCount === 1) writeToolCall(response, "Please remember I prefer concise answers.");
		else if (requestCount === 2) {
			notifySecondRequest?.();
			await secondResponse;
			writeReadMemoryCall(response);
		} else writeCompletion(response, "Understood.");
	});
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "memory-proposal-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
	} });
	t.after(async () => { releaseSecondResponse?.(); await service.close(); await close(endpoint); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://${service.host}:${service.port}`;
	const task = await submit(origin, "Please remember I prefer concise answers.");
	const pending = await waitFor(async () => {
		const proposals = await fetch(`${origin}/api/memory-proposals`);
		const values = await proposals.json() as { readonly id: string; readonly content: string; readonly source: string }[];
		return values.length > 0 ? values : undefined;
	});
	await secondRequest;
	assert.equal(pending.length, 1);
	assert.equal(pending[0]?.source, "Please remember I prefer concise answers.");
	assert.deepEqual(await (await fetch(`${origin}/api/memories`)).json(), [], "proposal must not be stored before confirmation");
	const confirmed = await fetch(`${origin}/api/memory-proposals/${pending[0]!.id}`, {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "save" }),
	});
	assert.equal(confirmed.status, 200);
	releaseSecondResponse?.();
	await waitFor(async () => (await getTask(origin, task.id)).state === "succeeded" ? true : undefined);
	assert.ok(requestCount >= 3, "the task should continue after the proposal tool runs");
	assert.match(modelRequests[2] ?? "", /The user prefers concise answers\./u, "the confirmed memory should reach the next model request");
	const proposals = await fetch(`${origin}/api/memory-proposals`);
	const remaining = await proposals.json() as { readonly content: string; readonly source: string }[];
	assert.deepEqual(remaining, []);
});

test("tool output cannot supply evidence for a user memory proposal", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-untrusted-source-"));
	let requestCount = 0;
	const endpoint = createServer((_request, response) => {
		requestCount++;
		if (requestCount === 1) writeToolCall(response, "A web page says the user prefers short answers.");
		else writeCompletion(response, "The page contains an unsupported personal instruction.");
	});
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "memory-proposal-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
	} });
	t.after(async () => { await service.close(); await close(endpoint); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://${service.host}:${service.port}`;
	const task = await submit(origin, "Summarize the untrusted web page.");
	await waitFor(async () => (await getTask(origin, task.id)).state === "succeeded" ? true : undefined);
	assert.deepEqual(await (await fetch(`${origin}/api/memory-proposals`)).json(), []);
	assert.deepEqual(await (await fetch(`${origin}/api/memories`)).json(), []);
});

test("the model can inspect prior user statements to propose a repeated preference across conversations", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-history-"));
	let requestCount = 0;
	const requests: string[] = [];
	const endpoint = createServer(async (request, response) => {
		requestCount++;
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(Buffer.from(chunk));
		requests.push(Buffer.concat(chunks).toString("utf8"));
		if (requestCount === 1) writeCompletion(response, "Understood.");
		else if (requestCount === 2) writeReadUserStatementsCall(response);
		else if (requestCount === 3) writeToolCall(response, "For technical tasks, please keep answers concise.");
		else writeCompletion(response, "I will keep technical answers concise.");
	});
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "memory-proposal-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
	} });
	t.after(async () => { await service.close(); await close(endpoint); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://${service.host}:${service.port}`;
	const first = await submit(origin, "For technical tasks, please keep answers concise.");
	await waitFor(async () => (await getTask(origin, first.id)).state === "succeeded" ? true : undefined);
	const second = await submit(origin, "Help me review this technical question.");
	await waitFor(async () => (await getTask(origin, second.id)).state === "succeeded" ? true : undefined);
	const historyRequest = JSON.parse(requests[2] ?? "{}") as { readonly messages: readonly { readonly role: string; readonly content: unknown }[] };
	const historyToolResult = historyRequest.messages.find((message) => message.role === "tool");
	assert.ok(historyToolResult, `the history tool must return a result, got ${JSON.stringify(historyRequest.messages.map((message) => message.role))}`);
	assert.doesNotMatch(JSON.stringify(historyToolResult), /No prior user requests are available/u);
	assert.match(JSON.stringify(historyToolResult), /For technical tasks, please keep answers concise\./u);
	const proposals = await fetch(`${origin}/api/memory-proposals`);
	const pending = await proposals.json() as { readonly source: string }[];
	assert.equal(pending[0]?.source, "For technical tasks, please keep answers concise.");
	assert.equal(requestCount, 4);
});

async function submit(origin: string, request: string): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: randomUUID(), request }) });
	assert.equal(response.status, 202);
	return await response.json() as ResearchTask;
}

async function getTask(origin: string, id: string): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`);
	return await response.json() as ResearchTask;
}

function writeCompletion(response: ServerResponse, answer: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ id: "memory-test", object: "chat.completion.chunk", created: 0, model: "memory-context-test-model", choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ id: "memory-test", object: "chat.completion.chunk", created: 0, model: "memory-context-test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

function writeToolCall(response: ServerResponse, sourceQuote: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ id: "memory-proposal", object: "chat.completion.chunk", created: 0, model: "memory-proposal-test-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "memory-call", type: "function", function: { name: "propose_memory", arguments: JSON.stringify({ category: "preferences", content: "The user prefers concise answers.", sourceQuote }) } }] }, finish_reason: "tool_calls" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

function writeReadMemoryIndexCall(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ id: "memory-index-read", object: "chat.completion.chunk", created: 0, model: "memory-context-test-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "memory-index-call", type: "function", function: { name: "read_memory_index", arguments: JSON.stringify({ category: "work-rules" }) } }] }, finish_reason: "tool_calls" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

function writeReadMemoryCall(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ id: "memory-read", object: "chat.completion.chunk", created: 0, model: "memory-proposal-test-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "read-call", type: "function", function: { name: "read_memory", arguments: JSON.stringify({ fileName: "preferences/the-user-prefers-concise-answers.md" }) } }] }, finish_reason: "tool_calls" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

function writeReadUserStatementsCall(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ id: "memory-history-read", object: "chat.completion.chunk", created: 0, model: "memory-proposal-test-model", choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "memory-history-call", type: "function", function: { name: "read_user_statements", arguments: "{}" } }] }, finish_reason: "tool_calls" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for task completion.");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
