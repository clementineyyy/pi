// Public deletion retry coverage for personal-agent persistence (issue #9).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage, type Storage } from "@earendil-works/pi-durable";
import { createModelRuntime } from "../src/server/model.ts";
import { openDurableTaskService } from "../src/server/durable-tasks.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ProactiveTask, ResearchTask } from "../src/shared/contracts.ts";

type EraseConversation = NonNullable<Storage["eraseConversation"]>;

// Regression for GitHub issue #9: a committed delete marker must not make a transient erase failure unretryable.
test("conversation deletion retries after its tombstone commits but Durable erase fails", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-delete-retry-"));
	const storage = new FailOnceEraseStorage();
	const model = createModelEndpoint();
	await listen(model);
	const address = model.address() as AddressInfo;
	const sessionArchiveDir = join(directory, "sessions");
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
		AGENT_MODEL_ID: "delete-retry-test-model",
		AGENT_MODEL_API_KEY: "delete-retry-test-key",
		AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir,
	};
	let tasks = await openDurableTaskService(createModelRuntime(env), undefined, {
		storage,
		sessionArchiveDir,
		schedulerIntervalMs: 60_000,
	});
	let service = await startPersonalAgentServer({ env, taskService: tasks });
	t.after(async () => {
		await service.close();
		await tasks.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "delete-retry-conversation", request: "Delete this conversation.", mode: "chat" }),
	});
	assert.equal(created.status, 202);
	const task = await created.json() as ResearchTask;
	const beforeDelete = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
		readonly manifest: readonly { readonly conversationId: string }[];
	};
	assert.ok(beforeDelete.manifest.some((entry) => entry.conversationId === task.conversationId));

	const firstAttempt = await fetch(`${origin}/api/conversations/${encodeURIComponent(task.conversationId)}`, { method: "DELETE" });
	assert.equal(firstAttempt.status, 500);
	const afterFailure = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
		readonly manifest: readonly { readonly conversationId: string }[];
	};
	assert.ok(afterFailure.manifest.some((entry) => entry.conversationId === task.conversationId), "the archive remains after the interrupted Durable erase");

	await service.close();
	await tasks.close().catch(() => {});
	tasks = await openDurableTaskService(createModelRuntime(env), undefined, {
		storage,
		sessionArchiveDir,
		schedulerIntervalMs: 60_000,
	});
	service = await startPersonalAgentServer({ env, taskService: tasks });
	const restartedOrigin = `http://${service.host}:${service.port}`;
	const afterRecoveryConversations = await fetch(`${restartedOrigin}/api/conversations`).then((response) => response.json()) as readonly { readonly conversationId: string }[];
	assert.equal(afterRecoveryConversations.some((conversation) => conversation.conversationId === task.conversationId), false);
	const afterRecoveryExport = await fetch(`${restartedOrigin}/api/export`).then((response) => response.json()) as {
		readonly manifest: readonly { readonly conversationId: string }[];
	};
	assert.equal(afterRecoveryExport.manifest.some((entry) => entry.conversationId === task.conversationId), false);
	const retry = await fetch(`${restartedOrigin}/api/conversations/${encodeURIComponent(task.conversationId)}`, { method: "DELETE" });
	assert.equal(retry.status, 200);
	assert.deepEqual(await retry.json(), { deleted: true });
	const afterRetry = await fetch(`${restartedOrigin}/api/export`).then((response) => response.json()) as {
		readonly manifest: readonly { readonly conversationId: string }[];
	};
	assert.equal(afterRetry.manifest.some((entry) => entry.conversationId === task.conversationId), false);
});

// Regression for GitHub issue #9: a task tombstone must drive cleanup after its task document has been retired.
test("proactive task deletion retries after retirement but Durable erase fails", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-task-delete-retry-"));
	const storage = new FailOnceEraseStorage();
	const model = createModelEndpoint();
	await listen(model);
	const address = model.address() as AddressInfo;
	const sessionArchiveDir = join(directory, "sessions");
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
		AGENT_MODEL_ID: "delete-retry-test-model",
		AGENT_MODEL_API_KEY: "delete-retry-test-key",
		AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir,
	};
	let tasks = await openDurableTaskService(createModelRuntime(env), undefined, {
		storage,
		sessionArchiveDir,
		schedulerIntervalMs: 60_000,
	});
	let service = await startPersonalAgentServer({ env, taskService: tasks });
	t.after(async () => {
		await service.close();
		await tasks.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await fetch(`${origin}/api/proactive-tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			requestId: "delete-retry-proactive-task",
			request: "Delete this scheduled task.",
			runAt: new Date(Date.now() + 60_000).toISOString(),
		}),
	});
	assert.equal(created.status, 202);
	const task = await created.json() as ProactiveTask;
	const archiveName = (await readdir(sessionArchiveDir)).find((name) => name.endsWith(".jsonl"));
	assert.ok(archiveName);

	const firstAttempt = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}`, { method: "DELETE" });
	assert.equal(firstAttempt.status, 500);
	assert.ok((await readdir(sessionArchiveDir)).includes(archiveName), "the archive remains after the interrupted Durable erase");

	await service.close();
	await tasks.close().catch(() => {});
	tasks = await openDurableTaskService(createModelRuntime(env), undefined, {
		storage,
		sessionArchiveDir,
		schedulerIntervalMs: 60_000,
	});
	service = await startPersonalAgentServer({ env, taskService: tasks });
	const restartedOrigin = `http://${service.host}:${service.port}`;
	assert.equal((await readdir(sessionArchiveDir)).includes(archiveName), false);
	assert.equal(await fetch(`${restartedOrigin}/api/proactive-tasks/${encodeURIComponent(task.id)}`).then((response) => response.status), 404);
});

class FailOnceEraseStorage extends MemoryStorage {
	private failNextErase = true;

	override async eraseConversation(...args: Parameters<EraseConversation>): Promise<Awaited<ReturnType<EraseConversation>>> {
		if (this.failNextErase) {
			this.failNextErase = false;
			throw new Error("Injected one-time conversation erase failure.");
		}
		return super.eraseConversation(...args);
	}

	override async close(_context: Parameters<Storage["close"]>[0]): Promise<void> {}
}

function createModelEndpoint(): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		for await (const _chunk of request) {}
		writeCompletion(response);
	});
}

function writeCompletion(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "Conversation deleted." }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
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
