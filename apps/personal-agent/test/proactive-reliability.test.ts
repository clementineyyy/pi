// Public HTTP acceptance for proactive retries, attention, and quiet-period notifications (issue #2).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import type { ProactiveOccurrence, ProactiveTask } from "../src/shared/contracts.ts";

test("a timed-out proactive occurrence is repaired and its result is immediately visible after reconnect", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-repair-"));
	const calls: string[] = [];
	const model = createModelEndpoint(calls, [async (call) => {
		if (/previous execution failed/i.test(call.body)) writeCompletion(call.response, "Recovered after timeout.");
		else await call.aborted;
	}]);
	await listen(model);
	const broker = new PcCommandBroker();
	let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
	t.after(async () => { await service?.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions") },
		pcCommandBroker: broker,
		taskServiceOptions: { schedulerIntervalMs: 5, proactiveTimeoutMs: { chat: 1_000 } },
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await createTask(origin, { requestId: "timeout-repair", request: "Summarize current priorities.", runAt: new Date(Date.now() + 100).toISOString() });
	await waitFor(async () => calls.length === 1 ? true : undefined);
	const execution = broker.dispatch({ commandId: "timeout-pc-execute", kind: "execute", command: "Start-Sleep -Seconds 30" }, created.conversationId);
	assert.equal((await broker.next(500))?.kind, "execute");
	assert.equal(broker.report("timeout-pc-execute", { state: "running", processId: "timeout-pc-process", stdout: "", stderr: "" }), "accepted");
	await execution;
	const termination = await broker.next(3_000);
	assert.deepEqual(termination, { commandId: `delete:${created.conversationId}:timeout-pc-process`, kind: "terminate", processId: "timeout-pc-process" });
	assert.equal(broker.report(termination.commandId, { state: "exited", processId: "timeout-pc-process", stdout: "", stderr: "", exitCode: 1 }), "accepted");
	const completed = await waitFor(async () => {
		const task = await readTask(origin, created.id);
		return task.state === "succeeded" ? task : undefined;
	});
	assert.equal(completed.state, "succeeded");
	assert.ok(calls.length >= 2, "a timed-out generation and its repair should reach the model");
	assert.ok(calls.slice(1).some((call) => /previous execution failed/i.test(call)), "the retry includes the previous error for repair");
	assert.equal(completed.summary, "Recovered after timeout.");
	assert.equal(completed.notifications?.length, 1);
	assert.equal(completed.notifications?.[0]?.summary, "Recovered after timeout.");
	const history = await readHistory(origin, created.id);
	assert.equal(history.length, 1, "repair attempts settle as one logical occurrence");
	assert.equal(history[0]?.id, created.id);
});

test("three timed-out repair attempts pause the task and create an immediate attention notification", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-retry-limit-"));
	const calls: string[] = [];
	const model = createModelEndpoint(calls, [async (call) => await call.aborted]);
	await listen(model);
	let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
	t.after(async () => { await service?.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions") },
		taskServiceOptions: { schedulerIntervalMs: 5, proactiveTimeoutMs: { chat: 30 } },
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await createTask(origin, { requestId: "timeout-exhaustion", request: "Check current priorities.", runAt: new Date(Date.now() + 100).toISOString() });
	const paused = await waitFor(async () => {
		const task = await readTask(origin, created.id);
		return task.needsAttention ? task : undefined;
	});
	assert.equal(paused.state, "paused");
	assert.equal(calls.length, 4, "the task runs one initial attempt plus three retries");
	assert.match(paused.failure ?? "", /timed out/i);
	assert.equal(paused.notifications?.length, 1);
	assert.match(paused.notifications?.[0]?.summary ?? "", /需要处理/u);
	const history = await readHistory(origin, created.id);
	assert.equal(history.length, 1);
	assert.equal(history[0]?.state, "failed");
});

test("permanent authentication failure pauses without repair retries", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-permanent-failure-"));
	const calls: string[] = [];
	const model = createServer(async (request, response) => {
		if (request.method !== "POST") return response.writeHead(404).end();
		for await (const chunk of request) calls.push(chunk.toString());
		response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Invalid API key" } }));
	});
	await listen(model);
	let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
	t.after(async () => { await service?.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions") },
		taskServiceOptions: { schedulerIntervalMs: 5 },
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await createTask(origin, { requestId: "permanent-auth-failure", request: "Check current priorities.", runAt: new Date(Date.now() + 100).toISOString() });
	const paused = await waitFor(async () => {
		const task = await readTask(origin, created.id);
		return task.needsAttention ? task : undefined;
	});
	assert.equal(paused.state, "paused");
	assert.equal(paused.notifications?.length, 1);
	assert.match(paused.failure ?? "", /(?:401|invalid api key)/i);
	assert.ok(calls.length >= 1);
	assert.ok(calls.length <= 4, "permanent auth errors do not create proactive repair submissions");
});

// issue #2: a user must be able to resume a failed one-time task with a fresh durable occurrence.
test("resuming a failed one-time task starts a new occurrence after its permanent error is fixed", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-manual-resume-"));
	let failWithAuthentication = true;
	let calls = 0;
	const model = createServer(async (request, response) => {
		if (request.method !== "POST") return response.writeHead(404).end();
		for await (const _chunk of request) {
			// Consume each generation request before returning its scripted response.
		}
		calls += 1;
		if (failWithAuthentication) {
			response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Invalid API key" } }));
			return;
		}
		writeCompletion(response, "Recovered after manual resume.");
	});
	await listen(model);
	let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
	t.after(async () => { await service?.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions") },
		taskServiceOptions: { schedulerIntervalMs: 5 },
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await createTask(origin, { requestId: "manual-resume", request: "Check current priorities.", runAt: new Date(Date.now() + 100).toISOString() });
	await waitFor(async () => (await readTask(origin, created.id)).needsAttention ? true : undefined);
	failWithAuthentication = false;
	const resumedResponse = await fetch(`${origin}/api/proactive-tasks/${created.id}/resume`, { method: "POST" });
	assert.equal(resumedResponse.status, 200);
	assert.equal((await resumedResponse.json() as ProactiveTask).state, "scheduled");
	const completed = await waitFor(async () => {
		const task = await readTask(origin, created.id);
		return task.state === "succeeded" ? task : undefined;
	});
	assert.equal(completed.summary, "Recovered after manual resume.");
	assert.ok(calls >= 2, "the resumed task should submit a fresh request after the original authentication error");
	const history = await readHistory(origin, created.id);
	assert.equal(history.length, 2);
	assert.notEqual(history[0]?.id, history[1]?.id, "manual resumption creates a distinct occurrence id");
});

// issue #2: canceling an occurrence that has started must stop it and preserve a canceled history record.
test("canceling a running occurrence aborts it and records one canceled result", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-cancel-running-"));
	const calls: string[] = [];
	const model = createModelEndpoint(calls, [async (call) => await call.aborted]);
	await listen(model);
	let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
	t.after(async () => { await service?.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions") },
		taskServiceOptions: { schedulerIntervalMs: 5, proactiveTimeoutMs: { chat: 300_000 } },
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await createTask(origin, { requestId: "cancel-running", request: "Check current priorities.", runAt: new Date(Date.now() + 100).toISOString() });
	await waitFor(() => calls.length > 0 ? true : undefined);
	const response = await fetch(`${origin}/api/proactive-tasks/${created.id}/cancel`, { method: "POST" });
	assert.equal(response.status, 200);
	const history = await waitFor(async () => {
		const entries = await readHistory(origin, created.id);
		return entries.length === 1 ? entries : undefined;
	});
	assert.equal(history[0]?.state, "cancelled");
	assert.equal((await readTask(origin, created.id)).state, "cancelled");
	assert.ok(calls.every((call) => !/previous execution failed/i.test(call)), "canceling one occurrence must not start a repair attempt");
});

test("quiet-period notifications merge changed monitoring results and arrive in the task snapshot", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-quiet-period-"));
	const calls: string[] = [];
	const model = createModelEndpoint(calls, [
		async (call) => writeCompletion(call.response, "Creator posted a new video."),
		async (call) => writeCompletion(call.response, "Creator updated the video description."),
		async (call) => writeCompletion(call.response, "Creator updated the video description."),
	]);
	await listen(model);
	let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
	t.after(async () => { await service?.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	let clock = Date.now();
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions") },
		taskServiceOptions: { now: () => clock, schedulerIntervalMs: 5 },
	});
	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/proactive-tasks`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "quiet-monitor", request: "Watch for creator uploads.", kind: "monitoring", quietPeriodMs: 60_000 }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ProactiveTask;
	await postEvent(origin, created.id, "video-1", "New video");
	await waitFor(async () => (await readHistory(origin, created.id)).length === 1 ? true : undefined);
	await postEvent(origin, created.id, "video-1", "Updated description");
	await waitFor(async () => (await readHistory(origin, created.id)).length === 2 ? true : undefined);
	await postEvent(origin, created.id, "video-2", "A separate observation with no new result");
	await waitFor(async () => (await readHistory(origin, created.id)).length === 3 ? true : undefined);
	const deferred = await readTask(origin, created.id);
	assert.equal(deferred.pendingNotificationCount, 2);
	assert.equal(deferred.notifications?.length, 0);
	clock += 60_000;
	const delivered = await waitFor(async () => {
		const task = await readTask(origin, created.id);
		return task.notifications?.length === 1 && task.pendingNotificationCount === 0 ? task : undefined;
	});
	assert.match(delivered.notifications?.[0]?.summary ?? "", /Creator posted a new video\./u);
	assert.match(delivered.notifications?.[0]?.summary ?? "", /Creator updated the video description\./u);
	assert.equal(delivered.notifications?.[0]?.occurrenceIds.length, 2);
});

async function createTask(origin: string, body: { readonly requestId: string; readonly request: string; readonly runAt: string }): Promise<ProactiveTask> {
	const response = await fetch(`${origin}/api/proactive-tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
	assert.equal(response.status, 202);
	return await response.json() as ProactiveTask;
}

async function readTask(origin: string, id: string): Promise<ProactiveTask> {
	return await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(id)}`).then((response) => response.json()) as ProactiveTask;
}

async function readHistory(origin: string, id: string): Promise<ProactiveOccurrence[]> {
	return await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(id)}/history`).then((response) => response.json()) as ProactiveOccurrence[];
}

async function postEvent(origin: string, taskId: string, eventId: string, content: string): Promise<void> {
	const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(taskId)}/events`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ source: "creator-feed", eventId, content }),
	});
	assert.equal(response.status, 202);
}

type ModelCall = { readonly body: string; readonly response: ServerResponse; readonly aborted: Promise<void> };
type ModelReply = (call: ModelCall) => Promise<void>;

function createModelEndpoint(calls: string[], replies: readonly ModelReply[]): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		calls.push(body);
		let resolveAborted = (): void => {};
		const aborted = new Promise<void>((resolve) => { resolveAborted = resolve; });
		response.once("close", () => { if (!response.writableEnded) resolveAborted(); });
		const call = { body, response, aborted };
		const reply = replies[calls.length - 1];
		try {
			if (reply) await reply(call);
			else await replies.at(-1)?.(call) ?? writeCompletion(response, "Completed.");
		} catch {
			if (!response.destroyed && !response.headersSent) response.writeHead(500).end();
		}
	});
}

function writeCompletion(response: ServerResponse, summary: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 0, model: "controlled-test-model", choices: [{ index: 0, delta: { role: "assistant", content: summary }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 0, model: "controlled-test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("Timed out waiting for proactive reliability behavior.");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => error ? reject(error) : resolve());
		server.closeAllConnections();
	});
}
