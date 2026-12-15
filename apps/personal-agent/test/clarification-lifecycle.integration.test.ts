// Verifies pending clarification cards are tied to a live Durable task.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { createModelRuntime } from "../src/server/model.ts";
import { openDurableTaskService } from "../src/server/durable-tasks.ts";

test("pending clarification cards without a live Durable task are not listed", { timeout: 10_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-clarification-lifecycle-"));
	const sessions = join(directory, "sessions");
	await mkdir(sessions, { recursive: true });
	await writeFile(join(sessions, "clarifications.jsonl"), `${JSON.stringify({
		type: "clarification.requested",
		eventId: "orphan-clarification-event",
		conversationId: "26",
		requestId: "finished-request",
		callId: "orphan-call",
		taskId: 999,
		question: "Old question?",
		createdAt: "2026-12-15T02:16:00.000Z",
	})}\n`);
	const tasks = await openDurableTaskService(createModelRuntime({}), undefined, {
		storage: new MemoryStorage(),
		sessionArchiveDir: sessions,
		schedulerIntervalMs: 10,
	});
	t.after(async () => {
		await tasks.close();
		await rm(directory, { recursive: true, force: true });
	});

	assert.deepEqual(await tasks.listPendingClarifications(), []);
});
