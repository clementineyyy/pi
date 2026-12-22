// Exercises task assignment and isolation through persistent worker processes.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PersonalAgentWorker } from "../src/server/worker-runtime.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("persistent workers accept tasks independently and stop cleanly", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-workers-"));
	const model = createModelServer();
	await listen(model);
	const address = model.address() as AddressInfo;
	const modelEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
		AGENT_MODEL_ID: "worker-runtime-model",
		AGENT_MODEL_API_KEY: "worker-runtime-key",
	};
	const first = await PersonalAgentWorker.start({ id: "worker-a", stateDirectory: join(directory, "worker-a"), env: modelEnv });
	const second = await PersonalAgentWorker.start({ id: "worker-b", stateDirectory: join(directory, "worker-b"), env: modelEnv });
	t.after(async () => {
		await first.close();
		await second.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const created = await first.assign({ requestId: "worker-task-a", request: "Summarize a task." });
	assert.equal(created.request, "Summarize a task.");
	assert.equal((await second.list()).length, 0);
	const completed = await waitForTask(first, created.id);
	assert.equal(completed.state, "succeeded");
	assert.equal((await first.list()).length, 1);
});

function createModelServer(): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the model request body. */ }
		writeAnswer(response, "The worker completed its task.");
	});
}

function writeAnswer(response: ServerResponse, content: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

async function waitForTask(worker: PersonalAgentWorker, id: string): Promise<ResearchTask> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const task = await worker.get(id);
		if (task?.state === "succeeded" || task?.state === "failed") return task;
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
	}
	throw new Error("The worker did not finish its assigned task.");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", rejectListen);
			resolveListen();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolveClose, rejectClose) => {
		server.close((error) => error ? rejectClose(error) : resolveClose());
		server.closeAllConnections();
	});
}
