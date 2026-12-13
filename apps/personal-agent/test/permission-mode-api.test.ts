import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";

// GitHub issue #41: users can switch between default auto mode and the existing approval mode.
test("permission mode is persisted and takes effect immediately", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-permission-mode-"));
	const server = await startPersonalAgentServer({ env: {
		AGENT_ENV_FILE_PATH: join(directory, ".env"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	} });
	t.after(async () => {
		await server.close();
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${server.host}:${server.port}`;
	assert.equal((await fetch(`${origin}/api/config`).then((response) => response.json() as Promise<{ permissionMode: string }>)).permissionMode, "auto");
	const saved = await fetch(`${origin}/api/permission-mode`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ permissionMode: "approval" }),
	});
	assert.equal(saved.status, 200);
	assert.equal((await saved.json() as { permissionMode: string }).permissionMode, "approval");
	const classifierSettings = await fetch(`${origin}/api/permission-model-settings`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ modelId: "separate-review-model", endpoint: "https://review.example/v1", apiKey: "review-key" }),
	});
	assert.equal(classifierSettings.status, 200);
	const config = await fetch(`${origin}/api/config`).then((response) => response.json() as Promise<{ permissionClassifierModelId: string; permissionClassifierModelEndpoint: string }>);
	assert.equal(config.permissionClassifierModelId, "separate-review-model");
	assert.equal(config.permissionClassifierModelEndpoint, "https://review.example/v1");
	const env = await readFile(join(directory, ".env"), "utf8");
	assert.match(env, /AGENT_PERMISSION_MODE="approval"/u);
	assert.match(env, /AGENT_PERMISSION_MODEL_ID="separate-review-model"/u);
	assert.match(env, /AGENT_PERMISSION_MODEL_API_KEY="review-key"/u);
	const invalid = await fetch(`${origin}/api/permission-mode`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ permissionMode: "bypass" }),
	});
	assert.equal(invalid.status, 400);
});
