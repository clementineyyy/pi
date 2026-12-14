// Public behavior of durable clarification requests.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openClarificationStore } from "../src/server/clarification-store.ts";

// GitHub issue #41: clarification replies must survive worker restarts and resume only the matching request.
test("a clarification survives reopening and resolves once", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-clarification-store-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "clarifications.jsonl");
	const store = await openClarificationStore(path);
	const pending = await store.create({ conversationId: "conversation-1", requestId: "request-1", callId: "call-1", taskId: 1, question: "Which folder should I use?", createdAt: "2026-12-13T00:00:00.000Z" });
	assert.equal(pending.state, "pending");
	const first = await store.resolve("conversation-1", "request-1", "call-1", "Use src/", "2026-12-13T00:01:00.000Z");
	const repeated = await store.resolve("conversation-1", "request-1", "call-1", "Use src/", "2026-12-13T00:02:00.000Z");
	assert.deepEqual(repeated, first, "a retry returns the first durable answer");
	const reopened = await openClarificationStore(path);
	assert.deepEqual(reopened.get("conversation-1", "request-1", "call-1"), first);
	assert.equal((await readFile(path, "utf8")).trim().split("\n").length, 2, "retries do not append duplicate state");
});

test("a different question cannot reuse the same pending clarification key", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-clarification-store-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const store = await openClarificationStore(join(directory, "clarifications.jsonl"));
	await store.create({ conversationId: "conversation-1", requestId: "request-1", callId: "call-1", taskId: 1, question: "Which folder?", createdAt: "2026-12-13T00:00:00.000Z" });
	await assert.rejects(() => store.create({ conversationId: "conversation-1", requestId: "request-1", callId: "call-1", taskId: 1, question: "Which branch?", createdAt: "2026-12-13T00:00:00.000Z" }), /different clarification/u);
});

test("resolution rejects a different reply after the first answer is saved", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-clarification-store-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const store = await openClarificationStore(join(directory, "clarifications.jsonl"));
	await store.create({ conversationId: "conversation-1", requestId: "request-1", callId: "call-1", taskId: 1, question: "Which folder?", createdAt: "2026-12-13T00:00:00.000Z" });
	await store.resolve("conversation-1", "request-1", "call-1", "src/", "2026-12-13T00:01:00.000Z");
	await assert.rejects(() => store.resolve("conversation-1", "request-1", "call-1", "tests/", "2026-12-13T00:02:00.000Z"), /already resolved/u);
});

// GitHub issue #42: cancelled work cannot leave a stale card or accept its later reply.
test("cancelling one conversation removes only its pending cards across restart", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-clarification-store-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "clarifications.jsonl");
	const store = await openClarificationStore(path);
	const createdAt = "2026-12-14T00:00:00.000Z";
	await store.create({ conversationId: "conversation-a", requestId: "request-1", callId: "call-1", taskId: 1, question: "First?", createdAt });
	await store.create({ conversationId: "conversation-b", requestId: "request-2", callId: "call-2", taskId: 2, question: "Second?", createdAt });
	await store.cancelPending("conversation-a");
	assert.equal(store.pending("conversation-a").length, 0);
	assert.equal(await store.resolve("conversation-a", "request-1", "call-1", "Late answer", createdAt), undefined);
	assert.equal(store.pending("conversation-b").length, 1);
	const reopened = await openClarificationStore(path);
	assert.equal(reopened.pending("conversation-a").length, 0);
	assert.equal(reopened.pending("conversation-b")[0]?.callId, "call-2");
});
