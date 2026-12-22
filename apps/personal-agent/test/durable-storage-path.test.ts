// Verifies that Personal Agent uses its configured Durable storage path.

import assert from "node:assert/strict";
import { stat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";

test("the configured durable storage path is opened and closed with the service", { timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-durable-storage-"));
	const databasePath = join(directory, "agent.sqlite");
	const options = {
		env: {
			AGENT_MODEL_ENDPOINT: "http://127.0.0.1:1",
			AGENT_MODEL_ID: "storage-path-test-model",
			AGENT_MODEL_API_KEY: "storage-path-test-key",
			AGENT_STORAGE_PATH: databasePath,
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
	};
	let service = await startPersonalAgentServer(options);
	t.after(async () => {
		await service.close();
		await rm(directory, { recursive: true, force: true });
	});

	const database = await stat(databasePath);
	assert.ok(database.isFile());
	assert.ok(database.size > 0);
	await service.close();
	service = await startPersonalAgentServer(options);
	assert.equal((await stat(databasePath)).isFile(), true);
});
