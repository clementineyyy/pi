// Rebuildable SQLite metadata index for personal-agent JSONL session archives.

import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	openPersonalAgentSessionArchiveAtPath,
	type PersonalAgentSessionSnapshot,
	type PersonalAgentSessionTask,
} from "./session-archive.ts";

const INDEX_FILE_NAME = "session-index.sqlite";
const DELETION_LEDGER_FILE_NAME = "deleted-proactive-tasks.jsonl";
const CLARIFICATION_LOG_FILE_NAME = "clarifications.jsonl";
const INDEX_SCHEMA_VERSION = 1;

export type PersonalAgentConversationSummary = {
	readonly conversationId: string;
	readonly sessionId: string;
	readonly preview: string;
	readonly title?: string;
	readonly cwd: string;
	readonly modelProvider?: string;
	readonly modelId?: string;
	readonly recency: string;
	readonly tasks: readonly PersonalAgentSessionTask[];
};

type SessionRow = {
	conversation_id: string;
	session_id: string;
	jsonl_path: string;
	preview: string;
	title: string | null;
	cwd: string;
	model_provider: string | null;
	model_id: string | null;
	recency: string;
	file_size: number;
	file_modified_at: number;
};

type TaskRow = {
	task_id: string;
	kind: PersonalAgentSessionTask["kind"];
	request: string;
	accepted_at: string;
	state: string | null;
	updated_at: string;
};

/** Opens the disposable index and rebuilds it from JSONL when missing or unusable. */
export async function openPersonalAgentSessionIndex(
	sessionDir: string,
	cwd: string,
	deletedProactiveTaskIds: ReadonlySet<string> = new Set(),
): Promise<PersonalAgentSessionIndex> {
	return PersonalAgentSessionIndex.open(sessionDir, cwd, deletedProactiveTaskIds);
}

/** Provides indexed session metadata and direct conversation-to-archive lookup. */
export class PersonalAgentSessionIndex {
	static async open(sessionDir: string, cwd: string, deletedProactiveTaskIds: ReadonlySet<string>): Promise<PersonalAgentSessionIndex> {
	const absoluteSessionDir = resolve(sessionDir);
	await mkdir(absoluteSessionDir, { recursive: true });
	const databasePath = join(absoluteSessionDir, INDEX_FILE_NAME);
	let database: DatabaseSync | undefined;
	let rebuild = !existsSync(databasePath);
	try {
		database = new DatabaseSync(databasePath);
		const check = database.prepare("PRAGMA quick_check").get() as { quick_check?: unknown } | undefined;
		const versionRow = database.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined;
		if (check?.quick_check !== "ok") throw new Error("Session index failed SQLite quick_check.");
		const version = typeof versionRow?.user_version === "number" ? versionRow.user_version : Number(versionRow?.user_version);
		if (version !== INDEX_SCHEMA_VERSION) {
			database.close();
			database = undefined;
			await removeIndexFiles(databasePath);
			database = new DatabaseSync(databasePath);
			rebuild = true;
		} else {
			database.prepare("SELECT conversation_id, jsonl_path FROM session_metadata LIMIT 0").all();
		}
	} catch (error) {
		database?.close();
		await removeIndexFiles(databasePath);
		database = new DatabaseSync(databasePath);
		rebuild = true;
		void error;
	}
	if (database === undefined) throw new Error("The personal-agent session index could not be opened.");
	const index = new PersonalAgentSessionIndex(database, absoluteSessionDir, resolve(cwd), deletedProactiveTaskIds);
	index.createSchema();
	if (rebuild) await index.rebuild();
	else await index.refreshChangedArchives();
	return index;
}
	private readonly database: DatabaseSync;
	private readonly sessionDir: string;
	private readonly cwd: string;
	private readonly deletedProactiveTaskIds: ReadonlySet<string>;

	private constructor(database: DatabaseSync, sessionDir: string, cwd: string, deletedProactiveTaskIds: ReadonlySet<string>) {
		this.database = database;
		this.sessionDir = sessionDir;
		this.cwd = cwd;
		this.deletedProactiveTaskIds = deletedProactiveTaskIds;
	}

	/** Returns the absolute JSONL path for a conversation without scanning the archive directory. */
	sessionPath(conversationId: string): string | undefined {
		const row = this.database.prepare("SELECT jsonl_path FROM session_metadata WHERE conversation_id = ?").get(conversationId) as { jsonl_path?: string } | undefined;
		return row?.jsonl_path;
	}

	/** Returns the stored session name used as the conversation title. */
	title(conversationId: string): string | undefined {
		const row = this.database.prepare("SELECT title FROM session_metadata WHERE conversation_id = ?").get(conversationId) as { title?: string | null } | undefined;
		return row?.title ?? undefined;
	}

	/** Lists cached session metadata in most-recently-used order. */
	list(): readonly PersonalAgentConversationSummary[] {
		const rows = this.database.prepare("SELECT conversation_id, session_id, preview, title, cwd, model_provider, model_id, recency FROM session_metadata ORDER BY recency DESC, conversation_id").all() as unknown as SessionRow[];
		return rows.map((row) => ({
			conversationId: row.conversation_id,
			sessionId: row.session_id,
			preview: row.preview,
			...(row.title !== null ? { title: row.title } : {}),
			cwd: row.cwd,
			...(row.model_provider !== null ? { modelProvider: row.model_provider } : {}),
			...(row.model_id !== null ? { modelId: row.model_id } : {}),
			recency: row.recency,
			tasks: this.tasksFor(row.conversation_id),
		}));
	}

	/** Updates the metadata projection after an authoritative JSONL append. */
	upsert(snapshot: PersonalAgentSessionSnapshot): void {
		this.writeSnapshot(snapshot);
	}

	/** Removes one session from the metadata projection after its archive is deleted. */
	removeConversation(conversationId: string): void {
		this.deleteConversation(conversationId);
	}

	/** Closes the disposable metadata index. */
	close(): void {
		this.database.close();
	}

	private createSchema(): void {
		this.database.exec("PRAGMA foreign_keys = ON;");
		this.database.exec(`
			CREATE TABLE IF NOT EXISTS session_metadata (
				conversation_id TEXT PRIMARY KEY,
				session_id TEXT NOT NULL,
				jsonl_path TEXT NOT NULL UNIQUE,
				preview TEXT NOT NULL,
				title TEXT,
				cwd TEXT NOT NULL,
				model_provider TEXT,
				model_id TEXT,
				recency TEXT NOT NULL,
				file_size INTEGER NOT NULL,
				file_modified_at REAL NOT NULL
			);
			CREATE TABLE IF NOT EXISTS session_task_state (
				conversation_id TEXT NOT NULL REFERENCES session_metadata(conversation_id) ON DELETE CASCADE,
				task_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				request TEXT NOT NULL,
				accepted_at TEXT NOT NULL,
				state TEXT,
				updated_at TEXT NOT NULL,
				PRIMARY KEY (conversation_id, task_id)
			);
			CREATE INDEX IF NOT EXISTS session_metadata_recency ON session_metadata(recency DESC);
			PRAGMA user_version = ${INDEX_SCHEMA_VERSION};
		`);
	}

	private async rebuild(): Promise<void> {
		const files = await this.archiveFiles();
		let transactionOpen = false;
		try {
			this.database.exec("BEGIN IMMEDIATE");
			transactionOpen = true;
			this.database.exec("DELETE FROM session_task_state; DELETE FROM session_metadata;");
			for (const file of files) {
				const archive = openPersonalAgentSessionArchiveAtPath(file.path, this.cwd, this.sessionDir);
				if (!archive) continue;
				const snapshot = archive.snapshot();
				this.writeSnapshot(snapshot);
			}
			this.database.exec("COMMIT");
			transactionOpen = false;
		} catch (error) {
			if (transactionOpen) this.database.exec("ROLLBACK");
			throw error;
		}
	}

	private async refreshChangedArchives(): Promise<void> {
		const files = await this.archiveFiles();
		const presentPaths = new Set(files.map((file) => file.path));
		const indexed = this.database.prepare("SELECT conversation_id, jsonl_path, file_size, file_modified_at FROM session_metadata").all() as unknown as Array<Pick<SessionRow, "conversation_id" | "jsonl_path" | "file_size" | "file_modified_at">>;
		const indexedByPath = new Map(indexed.map((row) => [row.jsonl_path, row]));
		for (const file of files) {
			const row = indexedByPath.get(file.path);
			if (row && row.file_size === file.size && row.file_modified_at === file.modifiedAt) continue;
			const archive = openPersonalAgentSessionArchiveAtPath(file.path, this.cwd, this.sessionDir);
		if (!archive) continue;
		const snapshot = archive.snapshot();
		this.writeSnapshot(snapshot);
		}
		for (const row of indexed) {
			if (!presentPaths.has(row.jsonl_path)) this.deleteConversation(row.conversation_id);
		}
	}

	private async archiveFiles(): Promise<readonly { readonly path: string; readonly size: number; readonly modifiedAt: number }[]> {
		const names = await readdir(this.sessionDir);
		const files = await Promise.all(names.filter((name) => name.endsWith(".jsonl") && name !== DELETION_LEDGER_FILE_NAME && name !== CLARIFICATION_LOG_FILE_NAME).map(async (name) => {
			const path = join(this.sessionDir, name);
			const stats = await stat(path);
			return { path: resolve(path), size: stats.size, modifiedAt: stats.mtimeMs };
		}));
		return files;
	}

	private writeSnapshot(snapshot: PersonalAgentSessionSnapshot): void {
		this.database.prepare(`
			INSERT INTO session_metadata (conversation_id, session_id, jsonl_path, preview, title, cwd, model_provider, model_id, recency, file_size, file_modified_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(conversation_id) DO UPDATE SET
				session_id = excluded.session_id,
				jsonl_path = excluded.jsonl_path,
				preview = excluded.preview,
				title = excluded.title,
				cwd = excluded.cwd,
				model_provider = excluded.model_provider,
				model_id = excluded.model_id,
				recency = excluded.recency,
				file_size = excluded.file_size,
				file_modified_at = excluded.file_modified_at
		`).run(
			snapshot.conversationId,
			snapshot.sessionId,
			snapshot.sessionPath,
			snapshot.preview,
			snapshot.title ?? null,
			snapshot.cwd,
			snapshot.modelProvider ?? null,
			snapshot.modelId ?? null,
			snapshot.recency,
			snapshot.fileSize,
			snapshot.fileModifiedAt,
		);
		this.database.prepare("DELETE FROM session_task_state WHERE conversation_id = ?").run(snapshot.conversationId);
		const insertTask = this.database.prepare(`
			INSERT INTO session_task_state (conversation_id, task_id, kind, request, accepted_at, state, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`);
		for (const task of snapshot.tasks) {
			// The JSONL remains indexed until tombstone recovery removes its generated files and Durable docs.
			if (task.kind === "proactive" && this.deletedProactiveTaskIds.has(task.taskId)) continue;
			this.writeTask(snapshot.conversationId, insertTask, task);
		}
	}

	private writeTask(
		conversationId: string,
		insert: ReturnType<DatabaseSync["prepare"]>,
		task: PersonalAgentSessionTask,
	): void {
		insert.run(conversationId, task.taskId, task.kind, task.request, task.acceptedAt, task.state ?? null, task.updatedAt);
	}

	private tasksFor(conversationId: string): readonly PersonalAgentSessionTask[] {
		const rows = this.database.prepare("SELECT task_id, kind, request, accepted_at, state, updated_at FROM session_task_state WHERE conversation_id = ? ORDER BY accepted_at").all(conversationId) as unknown as TaskRow[];
		return rows.map((row) => ({
			taskId: row.task_id,
			kind: row.kind,
			request: row.request,
			acceptedAt: row.accepted_at,
			...(row.state !== null ? { state: row.state } : {}),
			updatedAt: row.updated_at,
		}));
	}

	private deleteConversation(conversationId: string): void {
		this.database.prepare("DELETE FROM session_task_state WHERE conversation_id = ?").run(conversationId);
		this.database.prepare("DELETE FROM session_metadata WHERE conversation_id = ?").run(conversationId);
	}
}

async function removeIndexFiles(path: string): Promise<void> {
	for (const file of [path, `${path}-wal`, `${path}-shm`]) await rm(file, { force: true });
}
