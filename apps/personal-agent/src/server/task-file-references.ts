// Validates path-only file references and formats them into a model request.

import { posix, win32 } from "node:path";
import type { TaskFileReference } from "../shared/contracts.ts";

const MAX_TASK_FILE_REFERENCES = 32;
const MAX_TASK_FILE_PATH_LENGTH = 4_096;

/** Validates file references at the HTTP trust boundary. */
export function isTaskFileReferences(value: unknown): value is readonly TaskFileReference[] {
	return Array.isArray(value) && value.length <= MAX_TASK_FILE_REFERENCES && value.every(isTaskFileReference);
}

/** Adds path references to the user message without embedding file contents. */
export function formatTaskRequestForModel(request: string, references: readonly TaskFileReference[] | undefined): string {
	if (!references || references.length === 0) return request;
	const paths = references.flatMap((reference) => [
		...(reference.cloudPath ? [`- Cloud copy: ${reference.cloudPath}`] : []),
		...(reference.pcPath ? [`- PC copy: ${reference.pcPath}`] : []),
	]);
	const pcOnly = references.some((reference) => reference.pcPath !== undefined && reference.cloudPath === undefined);
	return `${request}\n\nUser-provided file references (paths only; file contents remain at their source):\n${paths.join("\n")}${pcOnly ? "\nFor PC-only files, use the PC companion. Its commands wait and resume when the PC reconnects." : ""}`;
}

function isTaskFileReference(value: unknown): value is TaskFileReference {
	if (!isRecord(value)) return false;
	const file = value;
	const hasCloudPath = file.cloudPath !== undefined;
	const hasPcPath = file.pcPath !== undefined;
	return (hasCloudPath || hasPcPath) &&
		(!hasCloudPath || isAbsoluteCloudPath(file.cloudPath)) &&
		(!hasPcPath || isAbsolutePcPath(file.pcPath));
}

function isAbsoluteCloudPath(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_TASK_FILE_PATH_LENGTH && !value.includes("\0") && posix.isAbsolute(value);
}

function isAbsolutePcPath(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_TASK_FILE_PATH_LENGTH && !value.includes("\0") && win32.isAbsolute(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
