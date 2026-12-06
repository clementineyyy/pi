// Public data export coverage for personal-agent JSONL sessions (issue #9).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

// Regression coverage for GitHub issue #9.
test("data export contains per-session JSONL and a path manifest without the SQLite index", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-export-"));
	const sessionArchiveDir = join(directory, "sessions");
	const endpoint = createServer((_request, response) => writeCompletion(response, "An exported assistant answer."));
	await listen(endpoint);
	const modelAddress = endpoint.address() as AddressInfo;
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "export-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir,
	};
	const service = await startPersonalAgentServer({ env });
	t.after(async () => {
		await service.close();
		await close(endpoint);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const task = await submit(origin, { requestId: "export-request-1", request: "Export this conversation." });
	await waitFor(async () => (await getTask(origin, task.id)).state === "succeeded" ? true : undefined);
	const response = await fetch(`${origin}/api/export`);
	assert.equal(response.status, 200);
	const exported = await response.json() as {
		readonly format: string;
		readonly files: readonly { readonly path: string; readonly content: string }[];
		readonly manifest: readonly { readonly path: string; readonly sourcePath: string; readonly conversationId: string; readonly sessionId: string }[];
	};
	assert.equal(exported.format, "pi-personal-agent-export-v1");
	assert.equal(exported.files.length, 1);
	assert.equal(exported.manifest.length, 1);
	const file = exported.files[0]!;
	const manifestEntry = exported.manifest[0]!;
	assert.equal(file.path, `sessions/${manifestEntry.sessionId}.jsonl`);
	assert.equal(manifestEntry.conversationId, task.conversationId);
	assert.ok(isAbsolute(manifestEntry.sourcePath));
	assert.match(file.content, /Export this conversation\./u);
	assert.match(file.content, /personal-agent\.state\.v1/u);
	const entries = file.content.trim().split("\n").map((line) => JSON.parse(line) as { readonly type: string; readonly message?: { readonly role: string; readonly content: unknown } });
	assert.equal(entries.filter((entry) => entry.type === "message" && entry.message?.role === "user" && JSON.stringify(entry.message.content).includes("Export this conversation.")).length, 1);
	assert.doesNotMatch(JSON.stringify(exported), /session-index\.sqlite/u);
});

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

function writeCompletion(response: ServerResponse, answer: string): void {
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
	});
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-export",
		object: "chat.completion.chunk",
		created: 0,
		model: "export-test-model",
		choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }],
	})}\n\n`);
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-export",
		object: "chat.completion.chunk",
		created: 0,
		model: "export-test-model",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	})}\n\n`);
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
