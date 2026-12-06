// Writes task-generated cloud files and waits for their JSONL reference to be recorded.

import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { GeneratedCloudFileReference } from "./generated-cloud-files.ts";

const MAX_GENERATED_FILE_BYTES = 1_000_000;
const MAX_GENERATED_FILE_NAME_LENGTH = 100;

export type GeneratedCloudFileRegistration = {
	readonly eventId: string;
	/** Durable owner conversation; the service maps it to the proactive task ID when the session has one. */
	readonly conversationId: string;
	readonly cloudPath: string;
	readonly createdAt: string;
};

/** Appends the reference to the owning JSONL session before resolving. */
export type GeneratedCloudFileRecorder = (registration: GeneratedCloudFileRegistration) => Promise<GeneratedCloudFileReference>;

/** Creates a tool that exposes a generated file only after its owning session records the file reference. */
export function createGeneratedCloudFileExtension(outputRoot: string, record: GeneratedCloudFileRecorder) {
	return defineExtension({
		name: "generated-cloud-files",
		tools: [
			defineTool({
				name: "write_cloud_file",
				description: "Save a text file created for this task into the cloud output directory and return its path.",
				parameters: obj({
					fileName: str({ description: "A simple file name with no directory components.", minLength: 1, maxLength: MAX_GENERATED_FILE_NAME_LENGTH }),
					content: str({ description: "The complete UTF-8 text to save.", maxLength: MAX_GENERATED_FILE_BYTES }),
				}),
				replay: "safe",
				executionMode: "sequential",
				outputLimits: { maxBytes: 4_096, maxLines: 20, retain: "head" },
				async execute({ fileName, content }, api) {
					const path = await writeGeneratedCloudFile({
						outputRoot,
						fileName,
						content,
						callId: api.callId,
						conversationId: String(api.conversationId),
						record,
					});
					return { output: [{ type: "text", text: `Saved generated file: ${path}` }] };
				},
			}),
		],
		sections: [
			{
				key: "generated_cloud_files",
				render: () => "Use write_cloud_file only when the user asks for a file artifact. The file is saved under the configured cloud output directory.",
			},
		],
	});
}

/** Writes a stable, bounded file path and returns only after the recorder persists its reference. */
export async function writeGeneratedCloudFile(options: {
	readonly outputRoot: string;
	readonly fileName: string;
	readonly content: string;
	readonly callId: string;
	readonly conversationId: string;
	readonly record: GeneratedCloudFileRecorder;
}): Promise<string> {
	if (!/^[A-Za-z0-9][A-Za-z0-9._ -]*$/u.test(options.fileName) || options.fileName.length > MAX_GENERATED_FILE_NAME_LENGTH) {
		throw new Error("Generated file names must be simple names without path components.");
	}
	if (Buffer.byteLength(options.content, "utf8") > MAX_GENERATED_FILE_BYTES) {
		throw new Error("Generated file content exceeds the 1 MB limit.");
	}
	const root = resolve(options.outputRoot);
	const callKey = createHash("sha256").update(options.callId).digest("hex").slice(0, 16);
	const path = resolve(root, `${callKey}-${options.fileName}`);
	const relativePath = relative(root, path);
	if (!isAbsolute(path) || relativePath.length === 0 || relativePath === ".." || relativePath.startsWith(`..${sep}`)) {
		throw new Error("Generated file paths must remain inside the configured cloud output directory.");
	}
	await mkdir(root, { recursive: true });
	let created = false;
	try {
		await writeFile(path, options.content, { encoding: "utf8", flag: "wx" });
		created = true;
	} catch (error) {
		if (!isRecord(error) || error.code !== "EEXIST") throw error;
		if (!(await lstat(path)).isFile()) throw new Error("A generated file path must refer to a regular file.");
		if (await readFile(path, "utf8") !== options.content) throw new Error("A generated file call ID already belongs to different content.");
	}
	const eventId = `cloud-file:${callKey}`;
	try {
		await options.record({
			eventId,
			conversationId: options.conversationId,
			cloudPath: path,
			createdAt: (await stat(path)).mtime.toISOString(),
		});
	} catch (error) {
		if (created) await unlink(path).catch((cleanupError: unknown) => {
			if (!isRecord(cleanupError) || cleanupError.code !== "ENOENT") throw cleanupError;
		});
		throw error;
	}
	return path;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
