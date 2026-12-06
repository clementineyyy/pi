// End-to-end coverage for task file references across submissions and proactive work.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ProactiveTask, ResearchTask, TaskFileReference } from "../src/shared/contracts.ts";

test("file references reach task prompts and JSONL archives for regular, scheduled, and monitoring work", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-file-references-"));
	const pcFile = join(directory, "pc-only.txt");
	await writeFile(pcFile, "Keep this source file.");
	const references: readonly TaskFileReference[] = [
		{ cloudPath: "/workspace/report.pdf", pcPath: pcFile },
		{ pcPath: pcFile },
	];
	const calls: string[] = [];
	const model = createModelEndpoint(calls);
	await listen(model);
	const address = model.address() as AddressInfo;
	let now = Date.now();
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "file-reference-test-model",
			AGENT_MODEL_API_KEY: "file-reference-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { now: () => now, schedulerIntervalMs: 10 },
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;

	const regular = await postJson<ResearchTask>(origin, "/api/tasks", {
		requestId: "files-regular",
		request: "Summarize the attached files.",
		fileReferences: references,
	});
	assert.deepEqual(regular.fileReferences, references);
	await waitFor(() => calls.length === 1);
	await waitFor(async () => (await getTask(origin, regular.id)).state === "succeeded");

	const scheduledAt = new Date(now + 60_000).toISOString();
	const scheduled = await postJson<ProactiveTask>(origin, "/api/proactive-tasks", {
		requestId: "files-scheduled",
		request: "Review these files later.",
		runAt: scheduledAt,
		fileReferences: references,
	});
	assert.deepEqual(scheduled.fileReferences, references);
	now += 60_000;
	await waitFor(() => calls.length === 2);
	await waitFor(async () => (await getProactiveTask(origin, scheduled.id)).state === "succeeded");

	const monitoring = await postJson<ProactiveTask>(origin, "/api/proactive-tasks", {
		requestId: "files-monitoring",
		kind: "monitoring",
		request: "Check each new item against these files.",
		fileReferences: references,
	});
	assert.deepEqual(monitoring.fileReferences, references);
	const eventResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(monitoring.id)}/events`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ source: "test", eventId: "item-1", content: "A new item arrived." }),
	});
	assert.equal(eventResponse.status, 202);
	await waitFor(() => calls.length === 3);
	await waitFor(async () => (await getProactiveTask(origin, monitoring.id)).state === "scheduled");

	for (const body of calls) {
		const request = JSON.parse(body) as { readonly messages: readonly { readonly content: string }[] };
		const context = request.messages.map((message) => message.content).join("\n");
		assert.ok(context.includes("/workspace/report.pdf"));
		assert.ok(context.includes(pcFile));
		assert.ok(context.includes("use the PC companion"));
		assert.ok(context.includes("wait and resume when the PC reconnects"));
	}
	const exported = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
		readonly files: readonly { readonly content: string }[];
	};
	const sessionText = exported.files.map((file) => file.content).join("\n");
	assert.ok(sessionText.includes("/workspace/report.pdf"));
	assert.ok(sessionText.includes(JSON.stringify(pcFile).slice(1, -1)));
	assert.ok(sessionText.includes('"fileReferences"'));
	assert.equal(await readFile(pcFile, "utf8"), "Keep this source file.", "file references do not move or delete the PC source file");
});

test("the HTTP boundary rejects relative cloud and PC paths", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-file-reference-validation-"));
	const model = createServer((_request, response) => response.writeHead(500).end());
	await listen(model);
	const address = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "file-reference-test-model",
			AGENT_MODEL_API_KEY: "file-reference-test-key",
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
	for (const fileReferences of [[{ cloudPath: "relative/report.pdf" }], [{ pcPath: "Users\\owner\\report.pdf" }]]) {
		const response = await fetch(`${origin}/api/tasks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: `invalid-${Math.random()}`, request: "Reject a relative path.", fileReferences }),
		});
		assert.equal(response.status, 400);
	}
});

function createModelEndpoint(calls: string[]): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		calls.push(body);
		writeCompletion(response);
	});
}

function writeCompletion(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ id: "file-reference-completion", object: "chat.completion.chunk", created: 0, model: "file-reference-test-model", choices: [{ index: 0, delta: { role: "assistant", content: "Reviewed." }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ id: "file-reference-completion", object: "chat.completion.chunk", created: 0, model: "file-reference-test-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

async function postJson<T>(origin: string, path: string, value: unknown): Promise<T> {
	const response = await fetch(`${origin}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(value),
	});
	assert.equal(response.status, 202);
	return await response.json() as T;
}

async function getTask(origin: string, id: string): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`);
	assert.equal(response.status, 200);
	return await response.json() as ResearchTask;
}

async function getProactiveTask(origin: string, id: string): Promise<ProactiveTask> {
	const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(id)}`);
	assert.equal(response.status, 200);
	return await response.json() as ProactiveTask;
}

async function waitFor(read: () => boolean | Promise<boolean>): Promise<void> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		if (await read()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for model request.");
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
