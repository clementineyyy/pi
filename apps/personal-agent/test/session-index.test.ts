// Rebuildable session index behavior for mixed JSONL files in the session directory.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openPersonalAgentSessionIndex } from "../src/server/session-index.ts";

test("session index refresh ignores the clarification event log", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-session-index-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const sessionDir = join(directory, "sessions");
	const first = await openPersonalAgentSessionIndex(sessionDir, directory);
	first.close();
	await writeFile(join(sessionDir, "clarifications.jsonl"), `${JSON.stringify({
		type: "clarification.requested",
		eventId: "clarification-1",
		conversationId: "conversation-1",
		requestId: "request-1",
		callId: "call-1",
		taskId: 1,
		question: "Which file?",
		createdAt: "2026-12-14T00:00:00.000Z",
	})}\n`);

	const reopened = await openPersonalAgentSessionIndex(sessionDir, directory);
	assert.deepEqual(reopened.list(), []);
	reopened.close();
});

test("session index rebuild ignores the clarification event log", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-session-index-rebuild-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const sessionDir = join(directory, "sessions");
	await mkdir(sessionDir);
	await writeFile(join(sessionDir, "clarifications.jsonl"), `${JSON.stringify({
		type: "clarification.requested",
		eventId: "clarification-1",
		conversationId: "conversation-1",
		requestId: "request-1",
		callId: "call-1",
		taskId: 1,
		question: "Which file?",
		createdAt: "2026-12-14T00:00:00.000Z",
	})}\n`);

	const index = await openPersonalAgentSessionIndex(sessionDir, directory);
	assert.deepEqual(index.list(), []);
	index.close();
});
