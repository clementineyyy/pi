import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openMemoryStore } from "../src/server/memory-store.ts";

test("confirmed memories are Markdown files with updated category indexes and a concise summary", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const store = await openMemoryStore(directory);
	const proposal = await store.propose({ category: "preferences", content: "Use concise Chinese answers.", source: "Please remember to answer concisely in Chinese." });
	assert.equal((await readdir(directory)).includes("preferences"), false);
	assert.equal(await store.confirm(proposal.id, ""), true);
	const files = await readdir(join(directory, "preferences"));
	assert.deepEqual(files, ["index.md", "use-concise-chinese-answers.md"]);
	assert.match(await readFile(join(directory, "preferences", "index.md"), "utf8"), /use-concise-chinese-answers\.md/u);
	assert.match(await store.summary(), /Use concise Chinese answers\./u);
	assert.deepEqual(await store.pending(), []);
});

test("pending proposals survive reopening and rejection stores no memory", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-pending-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const first = await openMemoryStore(directory);
	const proposal = await first.propose({ category: "work-rules", content: "Run tests before reporting.", source: "Always run tests before reporting." });
	const reopened = await openMemoryStore(directory);
	assert.equal((await reopened.pending())[0]?.id, proposal.id);
	assert.equal(await reopened.reject(proposal.id), true);
	assert.deepEqual(await reopened.list(), []);
});

test("memories can be created, categorized, dated, and edited as Markdown", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "personal-agent-memory-edit-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const store = await openMemoryStore(directory);
	const created = await store.create({ category: "preferences", content: "Use short answers.", createdAt: "2026-02-03T12:00:00.000Z" });
	assert.equal(created.createdAt, "2026-02-03T12:00:00.000Z");
	const updated = await store.update(created.id, { category: "work-rules", createdAt: "2026-04-05T12:00:00.000Z", markdown: "---\ncreatedAt: 2026-04-05T12:00:00.000Z\n---\n\n# custom-title\n\nUse concise answers and run checks." });
	assert.equal(updated?.category, "work-rules");
	assert.equal(updated?.content, "Use concise answers and run checks.");
	assert.equal(updated?.createdAt, "2026-04-05T12:00:00.000Z");
	assert.equal((await store.list()).length, 1);
	assert.deepEqual((await store.indexes()).map(({ category }) => category), ["work-rules"]);
	assert.match(await readFile(join(directory, updated!.path), "utf8"), /# custom-title/u);
	assert.equal(await store.delete(updated!.id), true);
	assert.deepEqual(await store.list(), []);
});
