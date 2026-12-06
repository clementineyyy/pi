// Record generated cloud outputs and remove only those within the configured output root.

import { lstat, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export type GeneratedCloudFileReference = {
	readonly type: "cloud-file.generated";
	readonly eventId: string;
	readonly taskId: string;
	readonly cloudPath: string;
	readonly createdAt: string;
};

export type GeneratedCloudFileReferenceInput = {
	readonly eventId: string;
	readonly taskId: string;
	readonly cloudPath: string;
	readonly outputRoot: string;
	readonly createdAt: string;
};

/** Validates a JSONL generated-cloud-file event at the archive boundary. */
export function isGeneratedCloudFileReference(value: unknown): value is GeneratedCloudFileReference {
	return isRecord(value) &&
		value.type === "cloud-file.generated" &&
		typeof value.eventId === "string" &&
		typeof value.taskId === "string" &&
		typeof value.cloudPath === "string" &&
		isAbsolute(value.cloudPath) &&
		typeof value.createdAt === "string";
}

/** Creates a generated-file event only for an absolute path inside the configured cloud output root. */
export function createGeneratedCloudFileReference(input: GeneratedCloudFileReferenceInput): GeneratedCloudFileReference {
	const outputRoot = resolve(input.outputRoot);
	if (!isAbsolute(input.cloudPath) || !isWithin(outputRoot, resolve(input.cloudPath))) {
		throw new Error("Generated cloud file paths must be inside the configured cloud output root.");
	}
	return {
		type: "cloud-file.generated",
		eventId: input.eventId,
		taskId: input.taskId,
		cloudPath: resolve(input.cloudPath),
		createdAt: input.createdAt,
	};
}

/** Removes this task's recorded regular files only when their canonical parent remains inside the output root. */
export async function removeGeneratedCloudFiles(
	events: readonly GeneratedCloudFileReference[],
	taskId: string,
	outputRoot: string,
): Promise<readonly string[]> {
	const root = resolve(outputRoot);
	const candidates = [...new Set(events.filter((event) => event.taskId === taskId).map((event) => event.cloudPath))];
	if (candidates.length === 0) return [];
	const realRoot = await realpath(root);
	const removed: string[] = [];
	for (const path of candidates) {
		if (!isAbsolute(path)) continue;
		const candidate = resolve(path);
		if (!isWithin(root, candidate)) continue;
		let realParent: string;
		try {
			realParent = await realpath(dirname(candidate));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		if (!isSameOrWithin(realRoot, realParent)) continue;
		let file;
		try {
			file = await lstat(candidate);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		if (!file.isFile()) continue;
		await unlink(candidate);
		removed.push(candidate);
	}
	return removed;
}

function isWithin(root: string, candidate: string): boolean {
	const relativePath = relative(root, candidate);
	return relativePath.length > 0 && relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath);
}

function isSameOrWithin(root: string, candidate: string): boolean {
	return root === candidate || isWithin(root, candidate);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
