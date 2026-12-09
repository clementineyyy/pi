// Loads package-local Agent Skill instructions and bounds their restored context.

import { realpath, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep, win32 } from "node:path";

const MAX_SKILL_REFERENCE_TOKENS = 5_000;
const MAX_ACTIVE_SKILL_TOKENS = 25_000;
const MAX_RESTORED_TOKENS = 50_000;
const MAX_RECENT_FILES = 5;
const BYTES_PER_ESTIMATED_TOKEN = 3;
const RESOURCE_EXTENSION = /\.(?:md|txt|json|csv|ya?ml|ts|js|py|sh|ps1)$/iu;

export type SkillResource = {
	readonly name: string;
	readonly content: string;
};

export type RestoredSkillResource = SkillResource & {
	readonly estimatedTokens: number;
};

export type RestoredCapabilityContext = {
	readonly activeSkills: readonly RestoredSkillResource[];
	readonly recentFiles: readonly RestoredSkillResource[];
	readonly estimatedTokens: number;
	readonly truncated: boolean;
};

/** Loads the package entry instructions without returning the package's host filesystem path. */
export async function loadSkillInstructions(packageRoot: string, entryPath = "SKILL.md"): Promise<string> {
	const filePath = await resolvePackageFile(packageRoot, entryPath);
	return readFile(filePath, "utf8");
}

/** Loads one declared package settings page without exposing the host filesystem path. */
export async function loadPackageSettingsPage(packageRoot: string, entryPath: string): Promise<string> {
	const filePath = await resolvePackageFile(packageRoot, entryPath);
	return readFile(filePath, "utf8");
}

/** Lists local file references named by active instructions without reading those files. */
export function referencedSkillResources(instructions: string): readonly string[] {
	const references = new Set<string>();
	const referencesInInstructions = /\]\(([^)\s]+)(?:\s+[^)]*)?\)|`([^`]+)`/gu;
	for (const match of instructions.matchAll(referencesInInstructions)) {
		const reference = normalizeReference(match[1] ?? match[2] ?? "");
		if (reference && RESOURCE_EXTENSION.test(reference)) references.add(reference);
	}
	return [...references];
}

/** Reads one referenced resource only when active instructions name it, rejecting traversal and escaping symlinks. */
export async function loadReferencedSkillResource(
	packageRoot: string,
	instructions: string,
	relativePath: string,
): Promise<SkillResource> {
	const name = normalizeReference(relativePath);
	if (!name || !referencedSkillResources(instructions).includes(name)) {
		throw new Error("The requested file is not referenced by the active SKILL.md.");
	}
	const filePath = await resolvePackageFile(packageRoot, name);
	return { name, content: await readFile(filePath, "utf8") };
}

/** Restores recent skill files and active instructions within the specified context limits. */
export function restoreCapabilityContext(
	activeSkills: readonly SkillResource[],
	recentFiles: readonly SkillResource[],
): RestoredCapabilityContext {
	const restoredSkills = restoreResources(activeSkills, MAX_ACTIVE_SKILL_TOKENS);
	const fileBudget = Math.min(MAX_RESTORED_TOKENS - restoredSkills.estimatedTokens, MAX_ACTIVE_SKILL_TOKENS);
	const restoredFiles = restoreResources(recentFiles.slice(0, MAX_RECENT_FILES), fileBudget, MAX_SKILL_REFERENCE_TOKENS);
	const usedFiles = recentFiles.slice(0, MAX_RECENT_FILES).length;
	return {
		activeSkills: restoredSkills.resources,
		recentFiles: restoredFiles.resources,
		estimatedTokens: restoredSkills.estimatedTokens + restoredFiles.estimatedTokens,
		truncated: restoredSkills.truncated || restoredFiles.truncated || recentFiles.length > usedFiles,
	};
}

async function resolvePackageFile(packageRoot: string, relativePath: string): Promise<string> {
	const root = await realpath(packageRoot);
	const candidate = resolve(root, relativePath);
	if (!isWithinPackage(root, candidate)) throw new Error("Skill resources must stay inside the package.");
	const canonicalPath = await realpath(candidate);
	if (!isWithinPackage(root, canonicalPath)) throw new Error("Skill resources must stay inside the package.");
	return canonicalPath;
}

function normalizeReference(reference: string): string | undefined {
	const unwrapped = reference.trim().replace(/[?#].*$/u, "").replaceAll("\\", "/");
	if (unwrapped === "" || isAbsolute(unwrapped) || win32.isAbsolute(unwrapped) || /^[a-z][a-z0-9+.-]*:/iu.test(unwrapped)) return undefined;
	const segments = unwrapped.split("/").filter((segment) => segment !== "" && segment !== ".");
	if (segments.some((segment) => segment === ".." || segment.includes("\0"))) return undefined;
	return segments.join("/") || undefined;
}

function isWithinPackage(root: string, candidate: string): boolean {
	const pathFromRoot = relative(root, candidate);
	return pathFromRoot === "" || (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot));
}

function restoreResources(
	resources: readonly SkillResource[],
	tokenBudget: number,
	perResourceBudget = tokenBudget,
): { readonly resources: readonly RestoredSkillResource[]; readonly estimatedTokens: number; readonly truncated: boolean } {
	const restored: RestoredSkillResource[] = [];
	let remainingTokens = tokenBudget;
	let truncated = false;
	for (const resource of resources) {
		if (remainingTokens <= 0) {
			truncated = true;
			break;
		}
		const resourceBudget = Math.min(remainingTokens, perResourceBudget);
		const labelBytes = Buffer.byteLength(resource.name) + Buffer.byteLength("\n");
		const maxBytes = Math.max(0, resourceBudget * BYTES_PER_ESTIMATED_TOKEN - labelBytes);
		const content = prefixByUtf8Bytes(resource.content, maxBytes);
		if (content.length !== resource.content.length) truncated = true;
		const estimatedTokens = estimateTokens(`${resource.name}\n${content}`);
		if (estimatedTokens === 0 || estimatedTokens > remainingTokens) {
			truncated = true;
			continue;
		}
		restored.push({ name: resource.name, content, estimatedTokens });
		remainingTokens -= estimatedTokens;
	}
	return { resources: restored, estimatedTokens: tokenBudget - remainingTokens, truncated };
}

function prefixByUtf8Bytes(value: string, maxBytes: number): string {
	let bytes = 0;
	let prefix = "";
	for (const character of value) {
		const characterBytes = Buffer.byteLength(character);
		if (bytes + characterBytes > maxBytes) break;
		prefix += character;
		bytes += characterBytes;
	}
	return prefix;
}

function estimateTokens(value: string): number {
	return Math.ceil(Buffer.byteLength(value) / BYTES_PER_ESTIMATED_TOKEN);
}
