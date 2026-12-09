// Persistent installed capability package ID behavior.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readInstalledPackageIds, writeInstalledPackageIds } from "../src/server/capabilities/package-store.ts";

test("package store starts empty and atomically reopens the installed stable IDs", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-store-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "state", "installed-packages.json");
	assert.deepEqual(await readInstalledPackageIds(path), new Set());

	await writeInstalledPackageIds(path, ["owner/research", "owner/search", "owner/research"]);
	assert.deepEqual(await readInstalledPackageIds(path), new Set(["owner/research", "owner/search"]));
	await writeInstalledPackageIds(path, ["owner/search"]);
	assert.deepEqual(await readInstalledPackageIds(path), new Set(["owner/search"]));
	assert.deepEqual(await readdir(join(directory, "state")), ["installed-packages.json"]);
	assert.match(await readFile(path, "utf8"), /"schemaVersion":1/u);
});

test("package store rejects invalid identities, duplicates, schema versions, and malformed JSON", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-store-invalid-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const path = join(directory, "installed-packages.json");
	for (const contents of [
		"{",
		JSON.stringify({ schemaVersion: 2, packageIds: ["owner/research"] }),
		JSON.stringify({ schemaVersion: 1, packageIds: ["Research"] }),
		JSON.stringify({ schemaVersion: 1, packageIds: ["owner/research", "owner/research"] }),
	]) {
		await writeFile(path, contents, "utf8");
		await assert.rejects(readInstalledPackageIds(path), /installed capability package store/u);
	}
});
