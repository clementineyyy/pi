import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("deployment mounts configuration and durable memory storage", async () => {
	const compose = await readFile(new URL("../deploy/aliyun-ecs/compose.yaml", import.meta.url), "utf8");
	assert.match(compose, /^\s+- \.\/:\/run\/personal-agent-config\s*$/mu);
	assert.doesNotMatch(compose, /^\s+- \.\/\.env:\/run\/personal-agent-config\/\.env\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_ID: \$\{AGENT_PERMISSION_MODEL_ID:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_ENDPOINT: \$\{AGENT_PERMISSION_MODEL_ENDPOINT:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_API_KEY: \$\{AGENT_PERMISSION_MODEL_API_KEY:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_MEMORY_DIR: \/var\/lib\/personal-agent\/memory\s*$/mu);
	assert.match(compose, /^\s+- \/srv\/personal-agent\/memory:\/var\/lib\/personal-agent\/memory\s*$/mu);
	assert.match(compose, /^\s+- \/srv\/personal-agent\/memory:\/var\/lib\/personal-agent\/memory:ro\s*$/mu);
});
