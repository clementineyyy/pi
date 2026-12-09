// Installed package catalog prompt budgeting behavior for issue #14.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCapabilityCatalogPrompt, type CapabilityCatalogPackage } from "../src/server/capabilities/prompt-catalog.ts";

test("catalog preserves built-in descriptions and caps third-party descriptions at 250 characters", () => {
	const packages: readonly CapabilityCatalogPackage[] = [
		{ id: "pi:core", name: "Core", purpose: "A built-in package description that stays complete.", inputFormat: "text", builtIn: true },
		{ id: "vendor:research", name: "Research", purpose: "r".repeat(300), inputFormat: "text", builtIn: false },
	];
	const result = buildCapabilityCatalogPrompt(packages, 32_000);
	assert.ok(result.prompt.includes("A built-in package description that stays complete."));
	assert.ok(result.prompt.includes("r".repeat(250)));
	assert.ok(!result.prompt.includes("r".repeat(251)));
	assert.equal(result.truncationRecord?.type, "capability-catalog.truncated");
});

test("catalog proportionally shortens third-party purposes to the soft context budget", () => {
	const packages: readonly CapabilityCatalogPackage[] = [
		{ id: "vendor:a", name: "Alpha", purpose: "a".repeat(250), inputFormat: "json", builtIn: false },
		{ id: "vendor:b", name: "Beta", purpose: "b".repeat(250), inputFormat: "json", builtIn: false },
	];
	const result = buildCapabilityCatalogPrompt(packages, 4_000);
	assert.ok(result.truncationRecord);
	assert.ok(result.truncationRecord.includedEstimatedTokens <= result.truncationRecord.budgetTokens);
	assert.equal(result.truncationRecord.shortenedPackageIds.length, 2);
	assert.ok(result.prompt.includes("Alpha"));
	assert.ok(result.prompt.includes("Beta"));
});

test("catalog keeps names and input formats when descriptions cannot fit", () => {
	const packages: readonly CapabilityCatalogPackage[] = [
		{ id: "vendor:one", name: "One", purpose: "First explanation", inputFormat: "query text", builtIn: false },
		{ id: "vendor:two", name: "Two", purpose: "Second explanation", inputFormat: "JSON object", builtIn: false },
	];
	const result = buildCapabilityCatalogPrompt(packages, 1);
	assert.deepEqual(result.truncationRecord?.namesOnlyPackageIds, ["vendor:one", "vendor:two"]);
	assert.ok(result.prompt.includes("One"));
	assert.ok(result.prompt.includes("query text"));
	assert.ok(result.prompt.includes("Two"));
	assert.ok(result.prompt.includes("JSON object"));
});
