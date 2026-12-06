// Covers generated cloud file registration and proactive-task cleanup for issue #9.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModelRuntime } from "../src/server/model.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { openDurableTaskService } from "../src/server/durable-tasks.ts";
import type { ProactiveTask } from "../src/shared/contracts.ts";

test("generated files are registered in JSONL before exposure and removed with their proactive task", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-generated-file-"));
	const outputRoot = join(directory, "generated");
	const sessions = join(directory, "sessions");
	const model = createModelEndpoint();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const env = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "generated-file-test-model",
		AGENT_MODEL_API_KEY: "generated-file-test-key",
		AGENT_SESSION_ARCHIVE_DIR: sessions,
		AGENT_CLOUD_OUTPUT_DIR: outputRoot,
	};
	const tasks = await openDurableTaskService(createModelRuntime(env), undefined, {
		sessionArchiveDir: sessions,
		generatedCloudFilesDir: outputRoot,
	});
	const service = await startPersonalAgentServer({
		env,
		taskService: tasks,
	});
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
			requestId: "generated-file-task",
			request: "Write the requested report to a cloud file.",
			runAt: new Date(Date.now() - 1_000).toISOString(),
		}),
	});
	assert.equal(created.status, 202);
	const task = await created.json() as ProactiveTask;
	const completed = await waitFor(async () => {
		const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}`);
		return response.status === 200 && (await response.json() as ProactiveTask).state === "succeeded";
	});
	assert.equal(completed, true);
	const files = await readdir(outputRoot);
	assert.equal(files.length, 1);
	const generatedPath = join(outputRoot, files[0]!);
	assert.ok((await stat(generatedPath)).isFile());
	const exportResponse = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
		readonly files: readonly { readonly content: string }[];
	};
	const archive = exportResponse.files.map((file) => file.content).join("\n");
	assert.ok(archive.includes("cloud-file.generated"));
	assert.ok(archive.includes(files[0]!));

	const removed = await tasks.deleteProactiveTask(task.id);
	assert.equal(removed?.state, "deleted");
	await assert.rejects(() => stat(generatedPath), { code: "ENOENT" });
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
			tool_calls: [{ index: 0, id: "generated-file-call-1", type: "function", function: { name: "write_cloud_file", arguments: JSON.stringify({ fileName: "report.txt", content: "Generated report contents." }) } }],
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
		id: "generated-file-test-completion",
		object: "chat.completion.chunk",
		created: 1,
		model: "generated-file-test-model",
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
