// Public behavior of per-conversation JSONL session archives.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";

test("a conversation archive reopens its accepted submission from one coding-agent JSONL file", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-session-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const options = { cwd: directory, sessionDir: join(directory, "sessions"), conversationId: "conversation-42" };
	const archive = openPersonalAgentSessionArchive(options);
	const event = {
		type: "submission.accepted",
		eventId: "request-1",
		requestId: "request-1",
		mode: "chat",
		request: "Keep this accepted request in its conversation archive.",
		submittedAt: "2026-12-05T00:00:00.000Z",
	} as const;

	archive.append(event);

	const reopened = openPersonalAgentSessionArchive(options);
	assert.deepEqual(reopened.events(), [event]);
	const sessionFiles = await readdir(options.sessionDir);
	assert.equal(sessionFiles.length, 1);
	const lines = (await readFile(join(options.sessionDir, sessionFiles[0]!), "utf8")).trim().split("\n");
	const entries = lines.map((line) => JSON.parse(line) as { type: string; customType?: string; data?: unknown; message?: { role: string; content: string } });
	assert.equal(entries[0]?.type, "session");
	assert.ok(entries.some((entry) => entry.type === "message" && entry.message?.role === "user" && entry.message.content === event.request));
	assert.ok(entries.some((entry) => entry.type === "custom" && entry.customType === "personal-agent.state.v1"));
});
