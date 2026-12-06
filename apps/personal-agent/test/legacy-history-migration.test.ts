// Public behavior of the one-time MySQL history migration seam.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModelRuntime } from "../src/server/model.ts";
import { openDurableTaskService } from "../src/server/durable-tasks.ts";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";

// Regression coverage for GitHub issue #9.
test("startup migrates legacy proactive definitions into JSONL once", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-legacy-migration-"));
	const sessionDir = join(directory, "sessions");
	const storagePath = join(directory, "legacy.sqlite");
	let service = await openDurableTaskService(createModelRuntime({ AGENT_MODEL_ID: "migration-test" }), undefined, {
		storage: await openNodeSqliteStorage(storagePath),
		sessionArchiveDir: sessionDir,
		schedulerIntervalMs: 600_000,
	});
	t.after(async () => {
		await service.close();
		await rm(directory, { recursive: true, force: true });
	});

	const task = await service.createMonitoring("Watch this feed for a new report.", "chat", "monitoring-task-1");
	assert.ok(task.conversationId);
	await service.close();
	service = await openDurableTaskService(createModelRuntime({ AGENT_MODEL_ID: "migration-test" }), undefined, {
		storage: await openNodeSqliteStorage(storagePath),
		databaseUrl: "migration-trigger-with-injected-storage",
		sessionArchiveDir: sessionDir,
		schedulerIntervalMs: 600_000,
	});
	await service.migrateLegacyMysqlHistory();

	const session = service.listConversations().find((summary) => summary.conversationId === task.conversationId);
	assert.ok(session);
	const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId: task.conversationId });
	const migratedTask = archive.events().find((event): event is Extract<typeof event, { readonly type: "migration.document" }> => event.type === "migration.document" && event.documentKind === "personal-agent.proactive-task");
	assert.ok(migratedTask, JSON.stringify(archive.events()));
	assert.equal(migratedTask.document.retryCount, 0);
	assert.equal(archive.events().filter((event) => event.type === "migration.document" && event.documentKind === "personal-agent.proactive-task").length, 1);
	assert.ok(session.tasks.some((item) => item.taskId === task.id && item.kind === "proactive"));
});
