// Public package validation and dependency planning behavior.

import assert from "node:assert/strict";
import { test } from "node:test";
import { installedCapabilityReferenceCounts, resolveInstallationPlan } from "../src/server/capabilities/installation-plan.ts";
import { validateCapabilityPackageManifest, type CapabilityPackageManifest } from "../src/server/capabilities/manifest.ts";

const skillCapability = {
	id: "owner/web-search",
	version: "1.2.0",
	name: "Public web search",
	purpose: "Search public web pages.",
	inputFormat: "{ query: string }",
	operations: [{ name: "search", description: "Read public web information.", permission: "allow" }],
} as const;

function packageManifest(
	id: string,
	capabilities: CapabilityPackageManifest["capabilities"],
	dependencies: CapabilityPackageManifest["dependencies"] = [],
): CapabilityPackageManifest {
	return {
		schemaVersion: 1,
		id,
		name: id,
		purpose: "A focused test package.",
		version: "1.0.0",
		inputFormat: "text",
		capabilities,
		dependencies,
	};
}

test("manifest validation accepts stable namespaced identities and safe skill paths", () => {
	const manifest = packageManifest("owner/research", [skillCapability]);
	assert.deepEqual(validateCapabilityPackageManifest({ ...manifest, skillFile: "skills/SKILL.md" }), {
		ok: true,
		manifest: { ...manifest, skillFile: "skills/SKILL.md" },
	});
});

// Issue #14 regression: ambiguous operation IDs must not select a weaker permission declaration.
test("manifest validation rejects unstable ids, path traversal, duplicates, and self-dependencies", () => {
	const manifest = packageManifest("owner/research", [skillCapability]);
	assert.deepEqual(validateCapabilityPackageManifest({ ...manifest, id: "Research" }), {
		ok: false,
		error: "Package id must be a publisher-namespaced stable id.",
	});
	const traversal = validateCapabilityPackageManifest({ ...manifest, skillFile: "../outside.md" });
	assert.deepEqual(traversal, { ok: false, error: "skillFile must be a safe package-relative path." });
	assert.deepEqual(validateCapabilityPackageManifest({ ...manifest, settingsPageFile: "../settings.html" }), {
		ok: false,
		error: "settingsPageFile must be a safe package-relative HTML file path.",
	});
	assert.deepEqual(validateCapabilityPackageManifest({ ...manifest, settingsPageFile: "settings.js" }), {
		ok: false,
		error: "settingsPageFile must be a safe package-relative HTML file path.",
	});
	assert.equal(validateCapabilityPackageManifest({ ...manifest, capabilities: [skillCapability, skillCapability] }).ok, false);
	assert.deepEqual(validateCapabilityPackageManifest({
		...manifest,
		capabilities: [{ ...skillCapability, operations: [...skillCapability.operations, ...skillCapability.operations] }],
	}), { ok: false, error: "Capability owner/web-search contains duplicate operation names." });
	const selfDependency = validateCapabilityPackageManifest({
		...manifest,
		dependencies: [{ id: skillCapability.id, version: skillCapability.version }],
	});
	assert.deepEqual(selfDependency, { ok: false, error: "A package cannot depend on a capability it defines." });
});

test("installation resolves transitive dependencies in provider-first order", () => {
	const base = packageManifest("owner/search-provider", [skillCapability]);
	const workflowCapability = { ...skillCapability, id: "owner/research-workflow", name: "Research workflow" };
	const workflow = packageManifest("owner/research-workflow", [workflowCapability], [{ id: skillCapability.id, version: skillCapability.version }]);
	const target = packageManifest("owner/research", [], [{ id: workflowCapability.id, version: workflowCapability.version }]);
	const plan = resolveInstallationPlan(target, [workflow, base], []);
	assert.equal(plan.ok, true);
	if (plan.ok) assert.deepEqual(plan.packages.map((entry) => entry.id), [base.id, workflow.id, target.id]);
});

test("installation reuses an installed capability and rejects missing or incompatible providers", () => {
	const provider = packageManifest("owner/provider", [skillCapability]);
	const consumer = packageManifest("owner/consumer", [], [{ id: skillCapability.id, version: skillCapability.version }]);
	const reused = resolveInstallationPlan(consumer, [provider], [provider]);
	assert.equal(reused.ok, true);
	if (reused.ok) assert.deepEqual(reused.packages.map((entry) => entry.id), [consumer.id]);
	const missing = resolveInstallationPlan(consumer, [], []);
	assert.deepEqual(missing, { ok: false, error: "No package provides required capability owner/web-search@1.2.0." });
	const incompatibleProvider = packageManifest("owner/provider", [{ ...skillCapability, version: "2.0.0" }]);
	const conflict = resolveInstallationPlan(consumer, [incompatibleProvider], []);
	assert.deepEqual(conflict, {
		ok: false,
		error: "Capability owner/web-search requires 1.2.0, but available package owner/provider provides 2.0.0.",
	});
});

test("shared package dependencies keep a capability referenced until the last consumer is removed", () => {
	const first = packageManifest("owner/first", [], [{ id: skillCapability.id, version: skillCapability.version }]);
	const second = packageManifest("owner/second", [], [{ id: skillCapability.id, version: skillCapability.version }]);
	assert.equal(installedCapabilityReferenceCounts([first, second]).get(skillCapability.id), 2);
	assert.equal(installedCapabilityReferenceCounts([second]).get(skillCapability.id), 1);
	assert.equal(installedCapabilityReferenceCounts([]).get(skillCapability.id), undefined);
	const provider = packageManifest("owner/provider", [skillCapability]);
	assert.equal(installedCapabilityReferenceCounts([provider, first]).get(skillCapability.id), 2);
});

