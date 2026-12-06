import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGeneratedCloudFileReference, isGeneratedCloudFileReference, removeGeneratedCloudFiles } from "../src/server/generated-cloud-files.ts";

test("task cleanup removes only recorded generated files inside the configured cloud output root", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-generated-files-"));
	const outputRoot = join(directory, "cloud-output");
	const nestedDirectory = join(outputRoot, "reports");
	const otherTaskDirectory = join(outputRoot, "other-task");
	const outsideDirectory = join(directory, "cloud-output-sibling");
	await Promise.all([
		mkdir(nestedDirectory, { recursive: true }),
		mkdir(otherTaskDirectory, { recursive: true }),
		mkdir(outsideDirectory, { recursive: true }),
	]);
	const generatedPath = join(nestedDirectory, "summary.txt");
	const otherTaskPath = join(otherTaskDirectory, "keep.txt");
	const outsidePath = join(outsideDirectory, "source.txt");
	await Promise.all([
		writeFile(generatedPath, "generated cloud output"),
		writeFile(otherTaskPath, "another task's output"),
		writeFile(outsidePath, "user-owned source"),
	]);
	t.after(() => rm(directory, { recursive: true, force: true }));

	const generated = createGeneratedCloudFileReference({
		eventId: "file:task-1:summary",
		taskId: "task-1",
		cloudPath: generatedPath,
		outputRoot,
		createdAt: "2026-12-06T00:00:00.000Z",
	});
	const outside = { ...generated, eventId: "file:task-1:outside", cloudPath: outsidePath };
	const otherTask = createGeneratedCloudFileReference({
		eventId: "file:task-2:keep",
		taskId: "task-2",
		cloudPath: otherTaskPath,
		outputRoot,
		createdAt: "2026-12-06T00:00:00.000Z",
	});
	assert.equal(isGeneratedCloudFileReference(generated), true);
	assert.equal(isGeneratedCloudFileReference({ type: "cloud-file.generated", taskId: "task-1", pcPath: outsidePath }), false);
	assert.equal("pcPath" in generated, false);

	assert.throws(() => createGeneratedCloudFileReference({
		eventId: "file:task-1:source",
		taskId: "task-1",
		cloudPath: outsidePath,
		outputRoot,
		createdAt: "2026-12-06T00:00:00.000Z",
	}), /inside the configured cloud output root/u);
	assert.throws(() => createGeneratedCloudFileReference({
		eventId: "file:task-1:root",
		taskId: "task-1",
		cloudPath: outputRoot,
		outputRoot,
		createdAt: "2026-12-06T00:00:00.000Z",
	}), /inside the configured cloud output root/u);

	assert.deepEqual(await removeGeneratedCloudFiles([generated, outside, otherTask], "task-1", outputRoot), [generatedPath]);
	await assert.rejects(() => readFile(generatedPath), { code: "ENOENT" });
	assert.equal(await readFile(outsidePath, "utf8"), "user-owned source");
	assert.equal(await readFile(otherTaskPath, "utf8"), "another task's output");
});
