import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createModelRuntime } from "../src/server/model.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";

// GitHub issue #42: model requests to Envoy carry only a non-secret placeholder.
test("model requests use the configured proxy endpoint without a real credential", async () => {
	let seenAuthorization: string | undefined;
	let seenPath: string | undefined;
	const server = createServer((request, response) => {
		seenAuthorization = request.headers.authorization;
		seenPath = request.url;
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({
			id: "proxy-test",
			object: "chat.completion.chunk",
			created: 0,
			model: "test-model",
			choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }],
		})}\n\n`);
		response.write(`data: ${JSON.stringify({
			id: "proxy-test",
			object: "chat.completion.chunk",
			created: 0,
			model: "test-model",
			choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
		})}\n\n`);
		response.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	try {
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("Expected local TCP listener.");
		const runtime = createModelRuntime({
			AGENT_MODEL_ID: "test-model",
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}/model/v1`,
			AGENT_MODEL_API_KEY: "credential-proxy-placeholder",
		});
		await runtime.models.streamSimple(runtime.model, {
			messages: [{ role: "user", content: "Hello", timestamp: Date.now() }],
		}).result();
		assert.equal(seenAuthorization, "Bearer credential-proxy-placeholder");
		assert.equal(seenPath, "/model/v1/chat/completions");
	} finally {
		server.close();
		await once(server, "close");
	}
});

test("proxy-only deployment rejects secrets at startup and settings API", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-credential-proxy-"));
	const env = {
		AGENT_CREDENTIAL_PROXY_ONLY: "true",
		AGENT_MODEL_ID: "test-model",
		AGENT_MODEL_ENDPOINT: "http://credential-proxy:10000/model/v1",
		AGENT_MODEL_API_KEY: "credential-proxy-placeholder",
		AGENT_ENV_FILE_PATH: join(directory, ".env"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	};
	await assert.rejects(startPersonalAgentServer({ env: { ...env, AGENT_MODEL_API_KEY: "real-secret" } }), /non-secret placeholder/u);
	await assert.rejects(startPersonalAgentServer({ env: { ...env, AGENT_SEARCH_MCP_TOKEN: "real-search-secret" } }), /search credential|search token|non-secret placeholder/u);
	const server = await startPersonalAgentServer({ env });
	t.after(async () => {
		await server.close();
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${server.host}:${server.port}`;
	for (const [path, body] of [
		["/api/model-settings", { modelId: "test-model", endpoint: env.AGENT_MODEL_ENDPOINT, apiKey: "real-secret" }],
		["/api/model-settings", { modelId: "test-model", endpoint: "https://api.example.com/v1" }],
		["/api/permission-model-settings", { modelId: "classifier", endpoint: "http://credential-proxy:10000/classifier/v1", apiKey: "real-secret" }],
		["/api/search-settings", { endpoint: "https://search.example.com/mcp", apiKey: "real-secret" }],
	] as const) {
		const response = await fetch(`${origin}${path}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		assert.equal(response.status, 400);
	}
	const allowed = await fetch(`${origin}/api/model-settings`, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ modelId: "next-model", endpoint: env.AGENT_MODEL_ENDPOINT }),
	});
	assert.equal(allowed.status, 200);
	const saved = await readFile(env.AGENT_ENV_FILE_PATH, "utf8");
	assert.doesNotMatch(saved, /real-secret/u);
});
