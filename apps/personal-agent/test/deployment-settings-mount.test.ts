import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("deployment mounts the configuration directory for atomic settings replacement", async () => {
	const compose = await readFile(new URL("../deploy/aliyun-ecs/compose.yaml", import.meta.url), "utf8");
	assert.match(compose, /^\s+- \.\/:\/run\/personal-agent-config\s*$/mu);
	assert.doesNotMatch(compose, /^\s+- \.\/\.env:\/run\/personal-agent-config\/\.env\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_ID: \$\{AGENT_PERMISSION_MODEL_ID:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_ENDPOINT: \$\{AGENT_PERMISSION_MODEL_ENDPOINT:-\}\s*$/mu);
	assert.match(compose, /^\s+AGENT_PERMISSION_MODEL_API_KEY: \$\{AGENT_PERMISSION_MODEL_API_KEY:-\}\s*$/mu);
});
