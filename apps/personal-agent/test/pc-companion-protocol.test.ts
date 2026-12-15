// Public HTTP coverage for authenticated PC command delivery (issue #18).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("authenticated companion receives a command once and returns its result", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-companion-protocol-"));
	const broker = new PcCommandBroker();
	const server = await startPersonalAgentServer({
		env: { AGENT_STORAGE_PATH: join(directory, "agent.sqlite") },
		authorize: () => true,
		pcCommandBroker: broker,
		pcCompanionToken: "test-companion-token",
	});
	t.after(async () => {
		await server.close();
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${server.host}:${server.port}`;
	const execution = broker.dispatch({ commandId: "call-18-1", kind: "execute", command: "Get-Location" });

	const unauthorized = await fetch(`${origin}/api/companion/commands/next`);
	assert.equal(unauthorized.status, 401);
	const headers = { Authorization: "Bearer test-companion-token" };
	const missingHealthToken = await fetch(`${origin}/api/companion/health`);
	assert.equal(missingHealthToken.status, 401);
	const rejectedHealth = await fetch(`${origin}/api/companion/health`, {
		headers: { Authorization: "Bearer wrong-token" },
	});
	assert.equal(rejectedHealth.status, 401);
	const health = await fetch(`${origin}/api/companion/health`, { headers });
	assert.equal(health.status, 204);
	assert.equal(await health.text(), "");
	const pickup = await fetch(`${origin}/api/companion/commands/next`, { headers });
	assert.equal(pickup.status, 200);
	assert.deepEqual(await pickup.json(), { commandId: "call-18-1", kind: "execute", command: "Get-Location" });

	const result = {
		state: "exited" as const,
		processId: "process-18-1",
		stdout: "C:\\work\\pi",
		stderr: "",
		exitCode: 0,
	};
	const reported = await fetch(`${origin}/api/companion/commands/call-18-1/result`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify(result),
	});
	assert.equal(reported.status, 202);
	assert.deepEqual(await execution, result);
	const approvalRequest = {
		commandId: "call-18-approval",
		taskId: "durable-tool-1",
		conversationId: "conversation-1",
		command: "Get-ChildItem C:\\work\\pi",
		createdAt: new Date().toISOString(),
	};
	const approval = broker.requestApproval(approvalRequest, undefined);
	const pending = await fetch(`${origin}/api/approvals`).then((response) => response.json());
	assert.deepEqual(pending, [approvalRequest]);
	const mismatch = await fetch(`${origin}/api/approvals/${approvalRequest.commandId}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command: "Get-ChildItem C:\\", approved: true }),
	});
	assert.equal(mismatch.status, 409);
	const decision = await fetch(`${origin}/api/approvals/${approvalRequest.commandId}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command: approvalRequest.command, approved: true }),
	});
	assert.equal(decision.status, 202);
	assert.equal(await approval, true);
	const duplicate = await fetch(`${origin}/api/companion/commands/call-18-1/result`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify(result),
	});
	assert.equal(duplicate.status, 200);
});

test("deleting a conversation terminates its running PC process and leaves the companion online", async () => {
	const broker = new PcCommandBroker();
	const first = broker.dispatch({ commandId: "deleted-call", kind: "execute", command: "Start-Sleep -Seconds 30" }, "deleted-conversation");
	assert.deepEqual(await broker.next(10), { commandId: "deleted-call", kind: "execute", command: "Start-Sleep -Seconds 30" });
	assert.equal(broker.report("deleted-call", { state: "running", processId: "deleted-process", stdout: "", stderr: "" }), "accepted");
	assert.equal((await first).processId, "deleted-process");

	const deletion = broker.cancelConversation("deleted-conversation");
	const terminate = await broker.next(10);
	assert.deepEqual(terminate, { commandId: "delete:deleted-conversation:deleted-process", kind: "terminate", processId: "deleted-process" });
	assert.equal(broker.report(terminate!.commandId, { state: "exited", processId: "deleted-process", stdout: "", stderr: "", exitCode: 1 }), "accepted");
	await deletion;

	const next = broker.dispatch({ commandId: "new-call", kind: "execute", command: "Get-Location" }, "new-conversation");
	assert.deepEqual(await broker.next(10), { commandId: "new-call", kind: "execute", command: "Get-Location" });
	assert.equal(broker.isOnline(), true);
	broker.report("new-call", { state: "exited", processId: "new-process", stdout: "C:\\work", stderr: "", exitCode: 0 });
	await next;
});

test("a cloud task invokes the authenticated PC companion and uses its result", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-companion-agent-"));
	const modelResponses: ((response: ServerResponse) => void)[] = [
		(response) => writeToolCall(response, "Get-ChildItem C:\\work"),
		(response) => writeAnswer(response, "The PC reported Tuesday."),
	];
	const modelServer = createServer(async (request, response) => {
		for await (const _chunk of request) { /* Drain the model request before replying. */ }
		modelResponses.shift()?.(response);
	});
	const broker = new PcCommandBroker();
	await listen(modelServer);
	const modelPort = (modelServer.address() as AddressInfo).port;
	const server = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelPort}`,
			AGENT_MODEL_ID: "controlled-model",
			AGENT_MODEL_API_KEY: "test-key",
			AGENT_PERMISSION_MODE: "approval",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		authorize: () => true,
		pcCommandBroker: broker,
		pcCompanionToken: "test-companion-token",
	});
	t.after(async () => {
		await server.close();
		await close(modelServer);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${server.host}:${server.port}`;
	const acceptedResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "pc-agent-request-1", request: "List a folder on my PC." }),
	});
	const acceptedBody = await acceptedResponse.json() as ResearchTask | { readonly error: string };
	assert.equal(acceptedResponse.status, 202, JSON.stringify(acceptedBody));
	const accepted = acceptedBody as ResearchTask;
	assert.ok(accepted.id);
	const approval = await waitFor(async () => {
		const pending = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly { readonly commandId: string; readonly command: string }[];
		return pending[0];
	});
	assert.equal(approval.command, "Get-ChildItem C:\\work");
	const mismatch = await fetch(`${origin}/api/approvals/${encodeURIComponent(approval.commandId)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command: "Get-ChildItem C:\\", approved: true }),
	});
	assert.equal(mismatch.status, 409);
	const decision = await fetch(`${origin}/api/approvals/${encodeURIComponent(approval.commandId)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command: approval.command, approved: true }),
	});
	assert.equal(decision.status, 202);
	const headers = { Authorization: "Bearer test-companion-token" };
	const next = await waitFor(async () => {
		const response = await fetch(`${origin}/api/companion/commands/next`, { headers });
		return await response.json() as { readonly commandId: string; readonly kind: string; readonly command: string } | null || undefined;
	});
	assert.equal(next.kind, "execute");
	assert.equal(next.command, "Get-ChildItem C:\\work");
	const report = await fetch(`${origin}/api/companion/commands/${encodeURIComponent(next.commandId)}/result`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({ state: "exited", processId: "test-process-1", stdout: "Tuesday", stderr: "", exitCode: 0 }),
	});
	assert.equal(report.status, 202);
	const completed = await waitFor(async () => {
		const task = await fetch(`${origin}/api/tasks/${encodeURIComponent(accepted.id)}`).then((response) => response.json()) as ResearchTask;
		return task.state === "succeeded" ? task : undefined;
	});
	assert.equal(completed.summary, "The PC reported Tuesday.");
});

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

function writeToolCall(response: ServerResponse, command: string): void {
	writeChunk(response, { delta: { role: "assistant" }, finish_reason: null });
	writeChunk(response, {
		delta: {
			tool_calls: [{ index: 0, id: "pc-call-1", type: "function", function: { name: "powershell", arguments: JSON.stringify({ command }) } }],
		},
		finish_reason: null,
	});
	writeChunk(response, { delta: {}, finish_reason: "tool_calls" });
	response.end("data: [DONE]\n\n");
}

function writeAnswer(response: ServerResponse, answer: string): void {
	writeChunk(response, { delta: { role: "assistant", content: answer }, finish_reason: null });
	writeChunk(response, { delta: {}, finish_reason: "stop" });
	response.end("data: [DONE]\n\n");
}

function writeChunk(response: ServerResponse, choice: object): void {
	if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-pc-companion-test",
		object: "chat.completion.chunk",
		created: 1,
		model: "controlled-model",
		choices: [{ index: 0, ...choice }],
	})}\n\n`);
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("Timed out waiting for the PC companion task exchange.");
}
