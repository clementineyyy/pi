// Verifies conversation titles arrive during the first model stream and survive manual renaming.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ResearchTask } from "../src/shared/contracts.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { withoutConversationTitleMarker } from "../src/server/conversation-title.ts";

test("conversation title metadata is removed wherever it appears in the answer", () => {
	assert.equal(
		withoutConversationTitleMarker("调研结果如下：<conversation_title>国内Personal Agent发展现状调研</conversation_title>\n## 现状\n内容"),
		"调研结果如下：\n## 现状\n内容",
	);
});

test("the first model response publishes a title before its answer and manual renaming persists", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-conversation-title-"));
	let signalTitle = (): void => {};
	let releaseAnswer = (): void => {};
	const titleWasSent = new Promise<void>((resolve) => { signalTitle = resolve; });
	const answerGate = new Promise<void>((resolve) => { releaseAnswer = resolve; });
	const modelRequests: string[] = [];
	const model = createStreamingModel(signalTitle, answerGate, modelRequests);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const env = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "conversation-title-test-model",
		AGENT_MODEL_API_KEY: "conversation-title-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	};
	let service = await startPersonalAgentServer({ env });
	t.after(async () => {
		releaseAnswer();
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "conversation-title-request", request: "请排查登录接口返回的 401 错误。" }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ResearchTask;
	await titleWasSent;

	const titled = await waitFor(async () => {
		const response = await fetch(`${origin}/api/tasks`);
		const tasks = await response.json() as readonly ResearchTask[];
		return tasks.find((task) => task.id === created.id && task.conversationTitle === "排查登录接口的 401 错误");
	});
	assert.match(modelRequests[0] ?? "", /conversation_title/u);
	assert.equal(titled.state, "running", "the title should be available while the model answer is still pending");
	assert.equal(titled.summary, undefined);

	const renamed = await fetch(`${origin}/api/conversations/${encodeURIComponent(created.conversationId)}/title`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "登录接口鉴权排查" }),
	});
	assert.equal(renamed.status, 200);
	assert.deepEqual(await renamed.json(), { title: "登录接口鉴权排查" });
	assert.equal((await fetch(`${origin}/api/conversations/${encodeURIComponent(created.conversationId)}/title`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "   " }),
	})).status, 400, "empty titles should be rejected");
	assert.equal((await fetch(`${origin}/api/conversations/${encodeURIComponent(created.conversationId)}/title`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ title: "x".repeat(81) }),
	})).status, 400, "titles longer than 80 characters should be rejected");

	releaseAnswer();
	const completed = await waitFor(async () => {
		const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(created.id)}`);
		const task = await response.json() as ResearchTask;
		return task.state === "succeeded" ? task : undefined;
	});
	assert.equal(completed.summary, "已修复登录接口的鉴权配置。");
	assert.equal(completed.conversationTitle, "登录接口鉴权排查");

	await service.close();
	service = await startPersonalAgentServer({ env });
	const restored = await fetch(`http://${service.host}:${service.port}/api/tasks/${encodeURIComponent(created.id)}`);
	assert.equal((await restored.json() as ResearchTask).conversationTitle, "登录接口鉴权排查");
	const followUpResponse = await fetch(`http://${service.host}:${service.port}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "conversation-title-follow-up", conversationId: created.conversationId, request: "继续说明如何验证修复。" }),
	});
	assert.equal(followUpResponse.status, 202);
	const followUp = await followUpResponse.json() as ResearchTask;
	const followUpCompleted = await waitFor(async () => {
		const response = await fetch(`http://${service.host}:${service.port}/api/tasks/${encodeURIComponent(followUp.id)}`);
		const current = await response.json() as ResearchTask;
		return current.state === "succeeded" ? current : undefined;
	});
	assert.equal(followUpCompleted.conversationTitle, "登录接口鉴权排查");
	assert.doesNotMatch(modelRequests[1] ?? "", /For this first user request only/u);
});

function createStreamingModel(signalTitle: () => void, answerGate: Promise<void>, modelRequests: string[]): Server {
	let sentTitle = false;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		modelRequests.push(body);
		if (sentTitle) return writeAnswer(response);
		sentTitle = true;
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		writeChunk(response, "<conversation_title>排查登录接口的 401 错误</conversation_title>\n");
		signalTitle();
		await answerGate;
		writeChunk(response, "已修复登录接口的鉴权配置。");
		writeChunk(response, undefined, "stop");
		response.end("data: [DONE]\n\n");
	});
}

function writeChunk(response: ServerResponse, content: string | undefined, finishReason: string | null = null): void {
	response.write(`data: ${JSON.stringify({
		id: "conversation-title-completion",
		object: "chat.completion.chunk",
		created: 1,
		model: "conversation-title-test-model",
		choices: [{ index: 0, delta: content === undefined ? {} : { role: "assistant", content }, finish_reason: finishReason }],
	})}\n\n`);
}

async function writeAnswer(response: ServerResponse): Promise<void> {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	writeChunk(response, "后续回答。");
	writeChunk(response, undefined, "stop");
	response.end("data: [DONE]\n\n");
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("Timed out waiting for the conversation title.");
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
