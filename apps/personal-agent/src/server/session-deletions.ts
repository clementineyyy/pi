// Persistent tombstones that keep deleted proactive tasks deleted after archive restore.

import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const DELETION_FILE_NAME = "deleted-proactive-tasks.jsonl";

export type DeletionRecord = { readonly taskId: string; readonly conversationId: string; readonly deletedAt: string };

/** Loads task deletion tombstones from the session archive root. */
export async function readDeletedProactiveTasks(sessionDir: string): Promise<ReadonlyMap<string, DeletionRecord>> {
	const path = join(resolve(sessionDir), DELETION_FILE_NAME);
	let contents: string;
	try {
		contents = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
		throw error;
	}
	const deletions = new Map<string, DeletionRecord>();
	for (const line of contents.split("\n")) {
		if (line.length === 0) continue;
		const value: unknown = JSON.parse(line);
		if (!isDeletionRecord(value)) throw new Error("The proactive-task deletion ledger contains an invalid record.");
		deletions.set(value.taskId, value);
	}
	return deletions;
}

/** Appends a task deletion tombstone before removing the task's product data. */
export async function recordDeletedProactiveTask(sessionDir: string, record: DeletionRecord): Promise<void> {
	const directory = resolve(sessionDir);
	await mkdir(directory, { recursive: true });
	await appendFile(join(directory, DELETION_FILE_NAME), `${JSON.stringify(record)}\n`, { encoding: "utf8", flag: "a" });
}

function isDeletionRecord(value: unknown): value is DeletionRecord {
	return value !== null && typeof value === "object" &&
		typeof (value as Record<string, unknown>).taskId === "string" &&
		typeof (value as Record<string, unknown>).conversationId === "string" &&
		typeof (value as Record<string, unknown>).deletedAt === "string";
}
