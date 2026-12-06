// Covers generated-file output registration before it becomes visible to the model.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGeneratedCloudFileReference } from "../src/server/generated-cloud-files.ts";
import { createGeneratedCloudFileExtension, writeGeneratedCloudFile } from "../src/server/generated-cloud-file-tool.ts";

test("generated output is registered before the path is returned and retries use the same file", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-generated-tool-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const events: string[] = [];
	const record = async (input: { readonly eventId: string; readonly conversationId: string; readonly cloudPath: string; readonly createdAt: string }) => {
		assert.equal(await readFile(input.cloudPath, "utf8"), "A durable report.");
		events.push(input.eventId);
		return createGeneratedCloudFileReference({ ...input, taskId: input.conversationId, outputRoot: directory });
	};
	const options = {
		outputRoot: directory,
		fileName: "report.txt",
		content: "A durable report.",
		callId: "call-1",
		conversationId: "conversation-1",
		record,
	};
	const path = await writeGeneratedCloudFile(options);
	const modifiedAt = (await stat(path)).mtimeMs;
	assert.equal(await writeGeneratedCloudFile(options), path);
	assert.equal(events.length, 2);
	assert.match(events[0] ?? "", /^cloud-file:[a-f0-9]{16}$/u);
	assert.equal(events[1], events[0]);
	assert.equal((await stat(path)).mtimeMs, modifiedAt);

	const extension = createGeneratedCloudFileExtension(directory, record);
	assert.ok(extension);
});

test("failed JSONL registration removes a newly generated file", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-generated-tool-failure-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	await assert.rejects(() => writeGeneratedCloudFile({
		outputRoot: directory,
		fileName: "report.txt",
		content: "A report.",
		callId: "call-2",
		conversationId: "conversation-2",
		record: async () => { throw new Error("JSONL append failed."); },
	}), /JSONL append failed/u);
	assert.deepEqual(await readdir(directory), []);
});

test("generated output rejects path components and oversized UTF-8 content", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-generated-tool-validation-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const record = async () => { throw new Error("The recorder must not run for invalid input."); };
	await assert.rejects(() => writeGeneratedCloudFile({
		outputRoot: directory,
		fileName: "../report.txt",
		content: "A report.",
		callId: "call-3",
		conversationId: "conversation-3",
		record,
	}), /simple names/u);
	await assert.rejects(() => writeGeneratedCloudFile({
		outputRoot: directory,
		fileName: "report.txt",
		content: "é".repeat(500_001),
		callId: "call-4",
		conversationId: "conversation-3",
		record,
	}), /1 MB limit/u);
});
