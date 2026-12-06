// Verifies conversation deletion removes session and generated data without deleting PC source files for issue #9.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModelRuntime } from "../src/server/model.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { openDurableTaskService } from "../src/server/durable-tasks.ts";
import type { ProactiveTask } from "../src/shared/contracts.ts";

type ExportSnapshot = {
	readonly files: readonly { readonly content: string }[];
	readonly manifest: readonly { readonly conversationId: string; readonly sourcePath: string }[];
};

// GitHub issue #9: task deletion must erase its complete product data while preserving user-owned PC files.
test("deleting a conversation erases its archive, index visibility, Durable task, and generated cloud file but keeps PC sources", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-conversation-deletion-"));
	const outputRoot = join(directory, "generated");
	const sessions = join(directory, "sessions");
	const pcSourcePath = join(directory, "pc-source.txt");
	await writeFile(pcSourcePath, "User-owned PC source.");
	const model = createModelEndpoint();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const env = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "conversation-deletion-test-model",
		AGENT_MODEL_API_KEY: "conversation-deletion-test-key",
		AGENT_SESSION_ARCHIVE_DIR: sessions,
		AGENT_CLOUD_OUTPUT_DIR: outputRoot,
	};
	const tasks = await openDurableTaskService(createModelRuntime(env), undefined, {
		sessionArchiveDir: sessions,
		generatedCloudFilesDir: outputRoot,
		schedulerIntervalMs: 10,
	});
	const service = await startPersonalAgentServer({ env, taskService: tasks });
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
			requestId: "conversation-deletion-generated-file-task",
			request: "Save the requested report to a cloud file.",
			runAt: new Date(Date.now() - 1_000).toISOString(),
			fileReferences: [{ pcPath: pcSourcePath }],
		}),
	});
	assert.equal(created.status, 202);
	const task = await created.json() as ProactiveTask;
	assert.ok(task.conversationId);
	const conversationId = task.conversationId;
	const completed = await waitFor(async () => {
		const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}`);
		return response.status === 200 && (await response.json() as ProactiveTask).state === "succeeded";
	});
	assert.equal(completed, true);
	const generatedFiles = await readdir(outputRoot);
	assert.equal(generatedFiles.length, 1);
	const generatedPath = join(outputRoot, generatedFiles[0]!);
	assert.ok((await stat(generatedPath)).isFile());
	const beforeExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as ExportSnapshot;
	const archiveManifestEntry = beforeExport.manifest.find((entry) => entry.conversationId === conversationId);
	assert.ok(archiveManifestEntry);
	const archivePath = archiveManifestEntry.sourcePath;
	assert.ok((await readFile(archivePath, "utf8")).includes("cloud-file.generated"));

	const deleted = await fetch(`${origin}/api/conversations/${encodeURIComponent(conversationId)}`, { method: "DELETE" });
	assert.equal(deleted.status, 200);
	assert.deepEqual(await deleted.json(), { deleted: true });
	await assert.rejects(() => stat(archivePath), { code: "ENOENT" });
	await assert.rejects(() => stat(generatedPath), { code: "ENOENT" });
	assert.equal(await readFile(pcSourcePath, "utf8"), "User-owned PC source.");

	const conversations = await fetch(`${origin}/api/conversations`).then((response) => response.json()) as readonly { readonly conversationId: string }[];
	assert.equal(conversations.some((conversation) => conversation.conversationId === conversationId), false);
	const afterExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as ExportSnapshot;
	assert.equal(afterExport.manifest.some((entry) => entry.conversationId === conversationId), false);
	assert.equal(afterExport.files.some((file) => file.content.includes(conversationId)), false);
	assert.ok((await stat(join(sessions, "session-index.sqlite"))).isFile());

	const taskResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}`);
	const taskHistoryResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}/history`);
	const proactiveTasks = await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json()) as readonly ProactiveTask[];
	assert.deepEqual({
		taskStatus: taskResponse.status,
		historyStatus: taskHistoryResponse.status,
		taskListed: proactiveTasks.some((candidate) => candidate.id === task.id),
	}, {
		taskStatus: 404,
		historyStatus: 404,
		taskListed: false,
	});
});

function createModelEndpoint(): Server {
	let callCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		for await (const _chunk of request) {}
		if (callCount++ === 0) writeToolCall(response);
		else writeAnswer(response);
	});
}

function writeToolCall(response: ServerResponse): void {
	writeChunk(response, { delta: { role: "assistant" }, finish_reason: null });
	writeChunk(response, {
		delta: {
			tool_calls: [{ index: 0, id: "conversation-deletion-call-1", type: "function", function: { name: "write_cloud_file", arguments: JSON.stringify({ fileName: "report.txt", content: "Generated report contents." }) } }],
		},
		finish_reason: null,
	});
	writeChunk(response, { delta: {}, finish_reason: "tool_calls" });
	response.end("data: [DONE]\n\n");
}

function writeAnswer(response: ServerResponse): void {
	writeChunk(response, { delta: { role: "assistant", content: "The report is saved." }, finish_reason: null });
	writeChunk(response, { delta: {}, finish_reason: "stop" });
	response.end("data: [DONE]\n\n");
}

function writeChunk(response: ServerResponse, choice: object): void {
	if (!response.headersSent) response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({
		id: "conversation-deletion-test-completion",
		object: "chat.completion.chunk",
		created: 1,
		model: "conversation-deletion-test-model",
		choices: [{ index: 0, ...choice }],
	})}\n\n`);
}

async function waitFor(read: () => boolean | Promise<boolean>): Promise<boolean> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		if (await read()) return true;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for the generated file task.");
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
