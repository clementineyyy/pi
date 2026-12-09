// Skill resource lookup and bounded context restoration for #14.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	loadReferencedSkillResource,
	loadSkillInstructions,
	referencedSkillResources,
	restoreCapabilityContext,
} from "../src/server/capabilities/skill-resources.ts";

test("skill resources load the entry instructions and only explicitly referenced local files", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-skill-"));
	const packageRoot = join(directory, "package");
	await mkdir(join(packageRoot, "references"), { recursive: true });
	await writeFile(join(packageRoot, "SKILL.md"), "Read `references/format.md` when formatting the export.\n");
	await writeFile(join(packageRoot, "references", "format.md"), "Use UTF-8 and preserve headings.\n");
	t.after(() => rm(directory, { recursive: true, force: true }));

	const instructions = await loadSkillInstructions(packageRoot);
	assert.equal(instructions, "Read `references/format.md` when formatting the export.\n");
	assert.deepEqual(referencedSkillResources(instructions), ["references/format.md"]);
	assert.deepEqual(
		await loadReferencedSkillResource(packageRoot, instructions, "references/format.md"),
		{ name: "references/format.md", content: "Use UTF-8 and preserve headings.\n" },
	);
	await assert.rejects(
		loadReferencedSkillResource(packageRoot, instructions, "references/unused.md"),
		/referenced by the active SKILL\.md/u,
	);
	assert.doesNotMatch(JSON.stringify(instructions), new RegExp(directory.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
});

test("skill resource lookup rejects traversal and symlinks that escape the package", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-skill-path-"));
	const packageRoot = join(directory, "package");
	const outside = join(directory, "outside");
	await mkdir(packageRoot, { recursive: true });
	await mkdir(outside, { recursive: true });
	await writeFile(join(packageRoot, "SKILL.md"), "Use `../outside/secret.md` only if needed.\n");
	await writeFile(join(outside, "secret.md"), "private");
	await symlink(outside, join(packageRoot, "outside"), "junction");
	t.after(() => rm(directory, { recursive: true, force: true }));

	const instructions = await loadSkillInstructions(packageRoot);
	await assert.rejects(
		loadReferencedSkillResource(packageRoot, instructions, "../outside/secret.md"),
		/not referenced by the active SKILL\.md/u,
	);
	await writeFile(join(packageRoot, "SKILL.md"), "Use `outside/secret.md` only if needed.\n");
	const symlinkInstructions = await loadSkillInstructions(packageRoot);
	await assert.rejects(
		loadReferencedSkillResource(packageRoot, symlinkInstructions, "outside/secret.md"),
		/inside the package/u,
	);
});

test("context restoration caps active skills and recent files within the specified token budgets", () => {
	const large = "界".repeat(60_000);
	const context = restoreCapabilityContext(
		[{ name: "research", content: large }, { name: "shopping", content: large }],
		Array.from({ length: 7 }, (_, index) => ({ name: `reference-${index}.md`, content: large })),
	);

	assert.equal(context.activeSkills.length, 1);
	assert.equal(context.recentFiles.length, 5);
	assert.ok(context.activeSkills.every((resource) => resource.estimatedTokens <= 25_000));
	assert.ok(context.recentFiles.every((resource) => resource.estimatedTokens <= 5_000));
	assert.ok(context.estimatedTokens <= 50_000);
	assert.equal(context.recentFiles[0]?.name, "reference-0.md", "inputs are ordered newest first");
	assert.ok(context.truncated);
});
