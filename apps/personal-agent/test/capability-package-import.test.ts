// Validates declarative package lifecycle steps against archived files and manifest components.

import assert from "node:assert/strict";
import test from "node:test";
import { parseCapabilityPackageArchive } from "../src/server/capabilities/package-import.ts";
import { createStoredZip } from "./fixtures/stored-zip.ts";

const manifest = {
	schemaVersion: 1,
	id: "owner/research",
	name: "Research",
	purpose: "Research package.",
	version: "1.0.0",
	inputFormat: "text",
	skillFile: "SKILL.md",
	mcpServers: [{ id: "owner/search", url: "https://mcp.example/search" }],
	capabilities: [{
		id: "owner/web-search",
		version: "1.0.0",
		name: "Web search",
		purpose: "Search the web.",
		inputFormat: "{ query: string }",
		skillFile: "SKILL.md",
		operations: [{
			name: "search",
			description: "Search the web.",
			permission: "ask",
			adapter: { kind: "mcp", serverId: "owner/search", toolName: "search" },
		}],
	}],
	dependencies: [],
	installSteps: [{ kind: "register-skill", capabilityId: "owner/web-search", file: "SKILL.md" }],
	verificationSteps: [{ kind: "mcp-tool", serverId: "owner/search", toolName: "search" }],
} as const;

test("accepts declared skill registration and MCP tool verification steps", () => {
	const parsed = parseCapabilityPackageArchive(createStoredZip({
		"manifest.json": Buffer.from(JSON.stringify(manifest)),
		"SKILL.md": Buffer.from("Research instructions."),
	}));

	assert.deepEqual(parsed.manifest.installSteps, manifest.installSteps);
	assert.deepEqual(parsed.manifest.verificationSteps, manifest.verificationSteps);
});

test("rejects executable or unsupported lifecycle steps", () => {
	const unsupported = { ...manifest, installSteps: [{ kind: "run-command", command: "node setup.js" }] };
	assert.throws(() => parseArchive(unsupported), /supported declarative steps/u);
	const extraCommand = {
		...manifest,
		installSteps: [{ kind: "register-skill", capabilityId: "owner/web-search", file: "SKILL.md", command: "node setup.js" }],
	};
	assert.throws(() => parseArchive(extraCommand), /supported declarative steps/u);
});

test("rejects lifecycle references to undeclared or missing package components", () => {
	assert.throws(() => parseArchive({
		...manifest,
		installSteps: [{ kind: "register-skill", capabilityId: "owner/web-search", file: "missing.md" }],
	}), /undeclared skill file/u);
	const missingFileManifest = {
		...manifest,
		installSteps: [{ kind: "register-skill", capabilityId: "owner/web-search", file: "SKILL.md" }],
	};
	assert.throws(() => parseCapabilityPackageArchive(createStoredZip({
		"manifest.json": Buffer.from(JSON.stringify(missingFileManifest)),
	})), /references missing file/u);
	assert.throws(() => parseArchive({
		...manifest,
		verificationSteps: [{ kind: "mcp-tool", serverId: "owner/missing", toolName: "search" }],
	}), /undeclared MCP server/u);
	assert.throws(() => parseArchive({
		...manifest,
		verificationSteps: [{ kind: "mcp-tool", serverId: "owner/search", toolName: "other" }],
	}), /undeclared MCP tool/u);
});

function parseArchive(value: unknown, files?: Readonly<Record<string, Buffer>>) {
	return parseCapabilityPackageArchive(createStoredZip({
		"manifest.json": Buffer.from(JSON.stringify(value)),
		"SKILL.md": Buffer.from("Research instructions."),
		...files,
	}));
}
