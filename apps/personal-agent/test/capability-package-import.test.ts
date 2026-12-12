// Validates declarative package lifecycle steps against archived files and manifest components.

import assert from "node:assert/strict";
import test from "node:test";
import { parseCapabilityPackageArchive } from "../src/server/capabilities/package-import.ts";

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
	const parsed = parseCapabilityPackageArchive(createArchive({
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
	assert.throws(() => parseCapabilityPackageArchive(createArchive({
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
	return parseCapabilityPackageArchive(createArchive({
		"manifest.json": Buffer.from(JSON.stringify(value)),
		"SKILL.md": Buffer.from("Research instructions."),
		...files,
	}));
}

function createArchive(files: Readonly<Record<string, Buffer>>): Buffer {
	const localRecords: Buffer[] = [];
	const centralRecords: Buffer[] = [];
	let localOffset = 0;
	for (const [path, contents] of Object.entries(files)) {
		const name = Buffer.from(path, "utf8");
		const checksum = crc32(contents);
		const local = Buffer.alloc(30 + name.byteLength);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt32LE(checksum, 14);
		local.writeUInt32LE(contents.byteLength, 18);
		local.writeUInt32LE(contents.byteLength, 22);
		local.writeUInt16LE(name.byteLength, 26);
		name.copy(local, 30);
		localRecords.push(local, contents);

		const central = Buffer.alloc(46 + name.byteLength);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt32LE(checksum, 16);
		central.writeUInt32LE(contents.byteLength, 20);
		central.writeUInt32LE(contents.byteLength, 24);
		central.writeUInt16LE(name.byteLength, 28);
		central.writeUInt32LE(localOffset, 42);
		name.copy(central, 46);
		centralRecords.push(central);
		localOffset += local.byteLength + contents.byteLength;
	}
	const centralDirectory = Buffer.concat(centralRecords);
	const footer = Buffer.alloc(22);
	footer.writeUInt32LE(0x06054b50, 0);
	footer.writeUInt16LE(Object.keys(files).length, 8);
	footer.writeUInt16LE(Object.keys(files).length, 10);
	footer.writeUInt32LE(centralDirectory.byteLength, 12);
	footer.writeUInt32LE(localOffset, 16);
	return Buffer.concat([...localRecords, centralDirectory, footer]);
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}
