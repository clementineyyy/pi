// Public HTTP coverage for durable execution steps and PC wait states (GitHub issue #32).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("blocked and clarification execution states survive archive recovery", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-terminal-progress-"));
	const sessionDir = join(directory, "sessions");
	t.after(() => rm(directory, { recursive: true, force: true }));
	const options = { cwd: process.cwd(), sessionDir, conversationId: "terminal-progress-conversation" };
	const archive = openPersonalAgentSessionArchive(options);
	archive.append({
		type: "submission.accepted",
		eventId: "submission:terminal-progress-request",
		requestId: "terminal-progress-request",
		mode: "chat",
		request: "Check whether blocked progress is retained.",
		submittedAt: "2026-12-17T00:00:00.000Z",
	});
	const steps = [
		{ id: "tool:blocked-call", summary: "安全策略阻止了能力调用", state: "blocked" as const },
		{ id: "tool:clarification-call", summary: "等待用户补充收件人", state: "waiting_clarification" as const },
	].map((step) => ({ ...step, updatedAt: "2026-12-17T00:00:00.000Z" }));
	for (const step of steps) archive.recordExecutionStep("terminal-progress-request", step);

	const recovered = openPersonalAgentSessionArchive(options).executionSteps("terminal-progress-request");
	assert.deepEqual(recovered, steps);
});

test("issue #32: PC execution steps show approval, offline, completion, and survive a service restart", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-progress-"));
	const command = "Write-Output 'api_key=sample-secret-value'";
	const model = createToolModel(command);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const broker = new PcCommandBroker();
	const env = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "execution-progress-model",
		AGENT_MODEL_API_KEY: "execution-progress-key",
		AGENT_PERMISSION_MODE: "approval",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	};
	let service = await startPersonalAgentServer({ env, pcCommandBroker: broker, taskServiceOptions: { schedulerIntervalMs: 25 } });
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "execution-progress-request", request: "Run the approved command on my PC." }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ResearchTask;

	const approval = await waitFor(async () => {
		const approvals = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly { readonly command: string; readonly commandId: string }[];
		return approvals.find((item) => item.command === command);
	});
	let task = await readTask(origin, created.id);
	assert.equal(task.steps?.at(-1)?.state, "waiting_approval");
	assert.equal(task.steps?.find((step) => step.summary === "正在思考…")?.state, "completed", "the thinking step should complete when the approval step appears");
	assert.equal(JSON.stringify(task.steps).includes("sample-secret-value"), false, "the persisted progress summary must redact secret-like command values");

	const decision = await fetch(`${origin}/api/approvals/${encodeURIComponent(approval.commandId)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command, approved: true }),
	});
	assert.equal(decision.status, 202);

	task = await waitFor(async () => {
		const current = await readTask(origin, created.id);
		return current.steps?.some((step) => step.state === "waiting_pc") ? current : undefined;
	});
	assert.ok(task.steps?.some((step) => step.state === "waiting_pc"));
	const queued = await broker.next(10_000);
	assert.equal(queued?.kind, "execute");
	assert.equal(queued.command, command);
	assert.equal(broker.report(queued.commandId, { state: "exited", stdout: "api_key=sample-secret-value", stderr: "", exitCode: 0 }), "accepted");

	task = await waitFor(async () => {
		const current = await readTask(origin, created.id);
		return current.state === "succeeded" ? current : undefined;
	});
	assert.ok(task.steps?.some((step) => step.state === "completed"));
	assert.equal(JSON.stringify(task.steps).includes("sample-secret-value"), false, "tool output must not enter progress history");
	assert.equal(JSON.stringify(task.steps).includes("private chain of thought"), false, "model reasoning must not enter progress history");

	await service.close();
	service = await startPersonalAgentServer({ env, pcCommandBroker: broker, taskServiceOptions: { schedulerIntervalMs: 25 } });
	const restored = await readTask(`http://${service.host}:${service.port}`, created.id);
	assert.deepEqual(restored.steps, task.steps, "the task snapshot should restore its archived steps after reopening the service");
});

test("a running PowerShell step follows the final wait_process result", { timeout: 30_000 }, async (t) => {
	for (const exitCode of [0, 7]) {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-running-progress-"));
		const command = `Write-Output 'process-${exitCode}'`;
		const processId = `execution-progress-process-${exitCode}`;
		const model = createRunningToolModel(command, processId);
		await listen(model);
		const modelAddress = model.address() as AddressInfo;
		const broker = new PcCommandBroker();
		const env = {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "execution-progress-model",
			AGENT_MODEL_API_KEY: "execution-progress-key",
			AGENT_PERMISSION_MODE: "approval",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		};
		const service = await startPersonalAgentServer({ env, pcCommandBroker: broker, taskServiceOptions: { schedulerIntervalMs: 25 } });
		try {
			const origin = `http://${service.host}:${service.port}`;
			const createdResponse = await fetch(`${origin}/api/tasks`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ requestId: `running-progress-${exitCode}`, request: "Run a process and wait for its result." }),
			});
			assert.equal(createdResponse.status, 202);
			const created = await createdResponse.json() as ResearchTask;

			const approval = await waitFor(async () => {
				const approvals = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly { readonly command: string; readonly commandId: string }[];
				return approvals.find((item) => item.command === command);
			});
			const decision = await fetch(`${origin}/api/approvals/${encodeURIComponent(approval.commandId)}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ command, approved: true }),
			});
			assert.equal(decision.status, 202);

			const execute = await broker.next(10_000);
			assert.ok(execute);
			assert.equal(execute.kind, "execute");
			if (execute.kind !== "execute") throw new Error("Expected the PowerShell command to be dispatched.");
			assert.equal(broker.report(execute.commandId, { state: "running", processId, stdout: "", stderr: "" }), "accepted");

			const wait = await broker.next(10_000);
			assert.ok(wait);
			assert.equal(wait.kind, "wait");
			if (wait.kind !== "wait") throw new Error("Expected the model to wait for the running process.");
			const runningTask = await readTask(origin, created.id);
			assert.equal(runningTask.steps?.find((step) => step.summary.startsWith("运行 PowerShell："))?.state, "running");
			assert.ok(runningTask.steps?.filter((step) => step.summary === "正在思考…").length >= 2);
			assert.ok(runningTask.steps?.filter((step) => step.summary === "正在思考…").every((step) => step.state === "completed"), "each thinking step should complete before the next tool step appears");
			assert.equal(broker.report(wait.commandId, {
				state: "exited",
				processId,
				stdout: "True",
				stderr: "",
				exitCode,
				stdoutOffset: 4,
				stderrOffset: 0,
			}), "accepted");

			const finishedTask = await waitFor(async () => {
				const current = await readTask(origin, created.id);
				return current.state === "succeeded" || current.state === "failed" ? current : undefined;
			});
			assert.equal(
				finishedTask.steps?.find((step) => step.summary.startsWith("运行 PowerShell："))?.state,
				exitCode === 0 ? "completed" : "failed",
			);
		} finally {
			await service.close();
			await close(model);
			await rm(directory, { recursive: true, force: true });
		}
	}
});

function createToolModel(command: string): Server {
	let requestCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const messages = (JSON.parse(body) as { readonly messages: readonly { readonly role: string }[] }).messages;
		requestCount += 1;
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
		writeChunk(response, { delta: { role: "assistant" }, finish_reason: null });
		if (messages.some((message) => message.role === "tool")) {
			writeChunk(response, { delta: { content: "The PC command completed." }, finish_reason: "stop" });
		} else {
			writeChunk(response, {
				delta: {
					content: "private chain of thought",
					tool_calls: [{
						index: 0,
						id: `execution-progress-call-${requestCount}`,
						type: "function",
						function: { name: "powershell", arguments: JSON.stringify({ command }) },
					}],
				},
				finish_reason: null,
			});
			writeChunk(response, { delta: {}, finish_reason: "tool_calls" });
		}
		response.end("data: [DONE]\n\n");
	});
}

function createRunningToolModel(command: string, processId: string): Server {
	let requestCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the model request body. */ }
		requestCount += 1;
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
		writeChunk(response, { delta: { role: "assistant" }, finish_reason: null });
		if (requestCount === 1) {
			writeToolCall(response, "powershell", { command }, requestCount);
		} else if (requestCount === 2) {
			writeToolCall(response, "wait_process", { processId, stdoutOffset: 0, stderrOffset: 0, waitMs: 10 }, requestCount);
		} else {
			writeChunk(response, { delta: { content: "The process finished." }, finish_reason: "stop" });
		}
		response.end("data: [DONE]\n\n");
	});
}

function writeToolCall(response: ServerResponse, name: string, args: object, requestCount: number): void {
	writeChunk(response, {
		delta: {
			tool_calls: [{
				index: 0,
				id: `execution-progress-running-call-${requestCount}`,
				type: "function",
				function: { name, arguments: JSON.stringify(args) },
			}],
		},
		finish_reason: null,
	});
	writeChunk(response, { delta: {}, finish_reason: "tool_calls" });
}

function writeChunk(response: ServerResponse, choice: object): void {
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-execution-progress-test",
		object: "chat.completion.chunk",
		created: 1,
		model: "execution-progress-model",
		choices: [{ index: 0, ...choice }],
	})}\n\n`);
}

async function readTask(origin: string, id: string): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`);
	assert.equal(response.status, 200);
	return await response.json() as ResearchTask;
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for execution progress.");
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
