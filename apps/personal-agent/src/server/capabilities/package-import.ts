// Validates package archives and materializes imported packages without executing archive code.

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { InstalledCapabilityPackage } from "./capability-tools.ts";
import { createMcpPackageAdapter, type CapabilityMcpToolSchema } from "./mcp-package-adapter.ts";
import { validateCapabilityPackageManifest, type CapabilityPackageManifest } from "./manifest.ts";
import { readCapabilityPackageArchive } from "./package-archive.ts";

const MCP_TOOL_SCHEMAS_FILE = ".pi-mcp-tool-schemas.json";

export type ImportedPackageFiles = ReadonlyMap<string, Uint8Array>;

/** Parses and validates an uploaded ZIP package manifest and required package resources. */
export function parseCapabilityPackageArchive(archive: Uint8Array): {
	readonly manifest: CapabilityPackageManifest;
	readonly files: ImportedPackageFiles;
} {
	const files = readCapabilityPackageArchive(archive);
	const manifestFile = files.get("manifest.json");
	if (!manifestFile) throw new Error("The package ZIP must contain manifest.json at its root.");
	let manifestValue: unknown;
	try {
		manifestValue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestFile));
	} catch {
		throw new Error("manifest.json must contain valid UTF-8 JSON.");
	}
	const result = validateCapabilityPackageManifest(manifestValue);
	if (!result.ok) throw new Error(`Package manifest rejected: ${result.error}`);
	if (files.has(MCP_TOOL_SCHEMAS_FILE)) throw new Error(`The package ZIP cannot provide the reserved file ${MCP_TOOL_SCHEMAS_FILE}.`);
	for (const file of files.keys()) {
		if (/\.(?:cjs|mjs|js|ts|tsx|jsx)$/iu.test(file)) throw new Error(`Package source file ${file} is unsupported. ZIP packages cannot execute JS or TS code.`);
	}
	for (const requiredFile of [result.manifest.skillFile, ...result.manifest.capabilities.map((item) => item.skillFile), result.manifest.settingsPageFile]) {
		if (requiredFile && !files.has(requiredFile)) throw new Error(`Package manifest references missing file ${requiredFile}.`);
	}
	for (const capability of result.manifest.capabilities) {
		for (const operation of capability.operations) {
			if (!operation.adapter) throw new Error(`Operation ${capability.id}/${operation.name} must declare a supported MCP adapter.`);
		}
	}
	return { manifest: result.manifest, files };
}

/** Writes validated package files and schema metadata to a private package directory. */
export async function writeImportedPackageDirectory(
	packageRoot: string,
	manifest: CapabilityPackageManifest,
	files: ImportedPackageFiles,
	toolSchemas: readonly CapabilityMcpToolSchema[],
	source: NonNullable<InstalledCapabilityPackage["source"]>,
): Promise<void> {
	for (const [relativePath, contents] of files) {
		if (relativePath === "manifest.json") continue;
		const target = resolve(packageRoot, relativePath);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, contents, { flag: "wx" });
	}
	await writeFile(resolve(packageRoot, MCP_TOOL_SCHEMAS_FILE), `${JSON.stringify(toolSchemas)}\n`, { encoding: "utf8", flag: "wx" });
	await writeFile(resolve(packageRoot, ".pi-source.json"), `${JSON.stringify(source)}\n`, { encoding: "utf8", flag: "wx" });
	await writeFile(resolve(packageRoot, "manifest.json"), `${JSON.stringify(manifest)}\n`, { encoding: "utf8", flag: "wx" });
}

/** Rebuilds an installed package from its persisted manifest and MCP schema metadata. */
export async function loadImportedCapabilityPackage(packageRoot: string, expectedPackageId: string): Promise<InstalledCapabilityPackage> {
	const manifestPath = resolve(packageRoot, "manifest.json");
	let value: unknown;
	try {
		value = JSON.parse(await readFile(manifestPath, "utf8"));
	} catch {
		throw new Error(`Installed package ${expectedPackageId} has no readable manifest.`);
	}
	const validation = validateCapabilityPackageManifest(value);
	if (!validation.ok) throw new Error(`Installed package ${expectedPackageId} has an invalid manifest: ${validation.error}`);
	if (validation.manifest.id !== expectedPackageId) throw new Error(`Installed package directory identity does not match ${expectedPackageId}.`);
	const schemaPath = resolve(packageRoot, MCP_TOOL_SCHEMAS_FILE);
	let toolSchemas: unknown;
	try {
		toolSchemas = JSON.parse(await readFile(schemaPath, "utf8"));
	} catch {
		if ((validation.manifest.mcpServers ?? []).length > 0)
			throw new Error(`Installed package ${expectedPackageId} is missing its verified MCP tool schemas.`);
		toolSchemas = [];
	}
	if (!isCapabilityMcpToolSchemas(toolSchemas)) throw new Error(`Installed package ${expectedPackageId} has invalid MCP tool schemas.`);
	const adapter = createMcpPackageAdapter(validation.manifest, toolSchemas);
	let source: InstalledCapabilityPackage["source"];
	try {
		const sourceValue: unknown = JSON.parse(await readFile(resolve(packageRoot, ".pi-source.json"), "utf8"));
		if (sourceValue && typeof sourceValue === "object" && "kind" in sourceValue &&
			(sourceValue.kind === "upload" || sourceValue.kind === "github"))
			source = sourceValue as NonNullable<InstalledCapabilityPackage["source"]>;
	} catch {
		// Older imported package directories do not contain source metadata.
	}
	return {
		manifest: validation.manifest,
		builtIn: false,
		packageRoot,
		adapterTools: adapter.adapterTools,
		adapterExtensions: adapter.adapterExtensions,
		...(source ? { source } : {}),
	};
}

function isCapabilityMcpToolSchemas(value: unknown): value is readonly CapabilityMcpToolSchema[] {
	return Array.isArray(value) && value.every((item) => item !== null && typeof item === "object" &&
		"serverId" in item && typeof item.serverId === "string" && "toolName" in item && typeof item.toolName === "string" &&
		"inputSchema" in item && item.inputSchema !== null && typeof item.inputSchema === "object" && !Array.isArray(item.inputSchema));
}
