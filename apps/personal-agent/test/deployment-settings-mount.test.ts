import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// Deployment defaults keep the issue #39 worker pool enabled and its state durable.
test("deployment enables persistent worker capacity and mounts durable state", async () => {
	const compose = await readFile(new URL("../deploy/aliyun-ecs/compose.yaml", import.meta.url), "utf8");
	assert.match(compose, /^\s+- \.\/:\/run\/personal-agent-config\s*$/mu);
	assert.doesNotMatch(compose, /^\s+- \.\/\.env:\/run\/personal-agent-config\/\.env\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_ID: \$\{AGENT_PERMISSION_MODEL_ID:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_ENDPOINT: \$\{AGENT_PERMISSION_MODEL_ENDPOINT:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_API_KEY: \$\{AGENT_PERMISSION_MODEL_API_KEY:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_MEMORY_DIR: \/var\/lib\/personal-agent\/memory\s*$/mu);
	assert.match(compose, /^\s+AGENT_STORAGE_PATH: \/var\/lib\/personal-agent\/state\/coordinator\.sqlite\s*$/mu);
	assert.match(compose, /^\s+AGENT_WORKER_COUNT: \$\{AGENT_WORKER_COUNT:-2\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_WORKER_DOMAINS: \$\{AGENT_WORKER_DOMAINS:-general\}\s*$/mu);
	assert.match(compose, /^\s+- \/srv\/personal-agent\/memory:\/var\/lib\/personal-agent\/memory\s*$/mu);
	assert.match(compose, /^\s+- \/srv\/personal-agent\/state:\/var\/lib\/personal-agent\/state\s*$/mu);
	assert.match(compose, /^\s+- \/srv\/personal-agent\/memory:\/var\/lib\/personal-agent\/memory:ro\s*$/mu);
});
