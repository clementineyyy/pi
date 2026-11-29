// Persists Durable's ordered storage commits in MySQL and replays them into the reference storage on open.

import type { Context } from "@earendil-works/chord/context";
import { createPool, type Pool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { MemoryStorage } from "@earendil-works/pi-durable";
import type {
	CommitResult,
	CommitPublication,
	ConversationId,
	ConversationQuery,
	Cursor,
	DocumentAddress,
	DocumentId,
	DocumentPoint,
	DocumentQuery,
	EntryId,
	EntryQuery,
	Id,
	Seq,
	Storage,
	StorageWrite,
	SubmissionId,
	SubmissionQuery,
	TaskId,
	TaskQuery,
} from "@earendil-works/pi-durable";

const BATCH_TABLE = "pi_personal_agent_batches";
const ALLOCATOR_TABLE = "pi_personal_agent_allocator";
const WRITER_LOCK = "pi_personal_agent_durable_writer";
const REPLAY_PAGE_SIZE = 256;

type BatchRow = RowDataPacket & { seq: number | string; writes: string };
type AllocatorRow = RowDataPacket & { next_id: number | string };
type StoredBatch = { readonly seq: Seq; readonly writes: readonly StorageWrite[] };

/** Opens the MySQL append log and rebuilds its in-memory read indexes. */
export async function openMysqlStorage(databaseUrl: string, context: Context): Promise<MysqlStorage> {
	const pool = createPool({ uri: databaseUrl, connectionLimit: 8, supportBigNumbers: true, bigNumberStrings: true });
	const lockConnection = await pool.getConnection();
	try {
		await acquireWriterLock(lockConnection);
		await createSchema(lockConnection);
		const storage = new MysqlStorage(pool, lockConnection);
		await storage.recover(context);
		return storage;
	} catch (error) {
		lockConnection.release();
		await pool.end();
		throw error;
	}
}

/** App-local Durable storage backed by a MySQL commit log and MemoryStorage's reference semantics. */
export class MysqlStorage implements Storage {
	private readonly pool: Pool;
	private readonly lockConnection: PoolConnection;
	private readonly memory = new MemoryStorage();
	private commitTail: Promise<void> = Promise.resolve();
	private writing: Promise<void> | undefined;
	private closing: Promise<void> | undefined;
	private closed = false;
	private poison: Error | undefined;

	constructor(pool: Pool, lockConnection: PoolConnection) {
		this.pool = pool;
		this.lockConnection = lockConnection;
	}

	commit(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		context: Context,
	): Promise<CommitResult> {
		this.assertOpen();
		return this.serializeCommit(() => this.commitBatches(batches, receive, context));
	}

	async mintId<I extends Id<string>>(): Promise<I> {
		this.assertOpen();
		const connection = await this.pool.getConnection();
		try {
			await connection.beginTransaction();
			const [rows] = await connection.query<AllocatorRow[]>(
				`SELECT next_id FROM ${ALLOCATOR_TABLE} WHERE singleton = 1 FOR UPDATE`,
			);
			const nextId = safeInteger(rows[0]?.next_id, "MySQL ID allocator");
			if (nextId < 1 || nextId >= Number.MAX_SAFE_INTEGER) throw new Error("Durable ID space is exhausted.");
			await connection.execute<ResultSetHeader>(
				`UPDATE ${ALLOCATOR_TABLE} SET next_id = ? WHERE singleton = 1`,
				[String(nextId + 1)],
			);
			await connection.commit();
			return nextId as I;
		} catch (error) {
			await connection.rollback().catch(() => {});
			throw error;
		} finally {
			connection.release();
		}
	}

	conversation(id: ConversationId, context: Context): ReturnType<Storage["conversation"]> {
		return this.read((memory) => memory.conversation(id, context));
	}

	scanConversations(
		query: ConversationQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): ReturnType<Storage["scanConversations"]> {
		return this.read((memory) => memory.scanConversations(query, limit, cursor, context));
	}

	entry(id: EntryId, context: Context): ReturnType<Storage["entry"]>;
	entry(conversationId: ConversationId, id: EntryId, context: Context): ReturnType<Storage["entry"]>;
	entry(
		idOrConversationId: EntryId | ConversationId,
		idOrContext: EntryId | Context,
		context?: Context,
	): ReturnType<Storage["entry"]> {
		return this.read((memory) => {
			if (context === undefined) return memory.entry(idOrConversationId as EntryId, idOrContext as Context);
			return memory.entry(idOrConversationId as ConversationId, idOrContext as EntryId, context);
		});
	}

	findLatestHeadMarker(
		conversationId: ConversationId,
		atOrBeforeEntryId: EntryId | undefined,
		context: Context,
	): ReturnType<Storage["findLatestHeadMarker"]> {
		return this.read((memory) => memory.findLatestHeadMarker(conversationId, atOrBeforeEntryId, context));
	}

	scanEntries(
		query: EntryQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): ReturnType<Storage["scanEntries"]> {
		return this.read((memory) => memory.scanEntries(query, limit, cursor, context));
	}

	task(id: TaskId, context: Context): ReturnType<Storage["task"]> {
		return this.read((memory) => memory.task(id, context));
	}

	scanTasks(query: TaskQuery, limit: number, cursor: Cursor | undefined, context: Context): ReturnType<Storage["scanTasks"]> {
		return this.read((memory) => memory.scanTasks(query, limit, cursor, context));
	}

	submission(id: SubmissionId, context: Context): ReturnType<Storage["submission"]> {
		return this.read((memory) => memory.submission(id, context));
	}

	scanSubmissions(
		query: SubmissionQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): ReturnType<Storage["scanSubmissions"]> {
		return this.read((memory) => memory.scanSubmissions(query, limit, cursor, context));
	}

	submissionByRequest(
		conversationId: ConversationId,
		requestId: string,
		context: Context,
	): ReturnType<Storage["submissionByRequest"]> {
		return this.read((memory) => memory.submissionByRequest(conversationId, requestId, context));
	}

	findDocument(address: DocumentAddress, at: DocumentPoint, context: Context): ReturnType<Storage["findDocument"]> {
		return this.read((memory) => memory.findDocument(address, at, context));
	}

	document(id: DocumentId, at: DocumentPoint, context: Context): ReturnType<Storage["document"]> {
		return this.read((memory) => memory.document(id, at, context));
	}

	scanDocuments(
		query: DocumentQuery,
		limit: number,
		cursor: Cursor | undefined,
		context: Context,
	): ReturnType<Storage["scanDocuments"]> {
		return this.read((memory) => memory.scanDocuments(query, limit, cursor, context));
	}

	close(context: Context): Promise<void> {
		if (this.closing) return this.closing;
		this.closed = true;
		this.closing = this.closeStorage(context);
		return this.closing;
	}

	/** Replays the persisted commit log into this storage instance. */
	async recover(context: Context): Promise<void> {
		let after = 0;
		for (;;) {
			const [rows] = await this.pool.execute<BatchRow[]>(
				`SELECT seq, writes FROM ${BATCH_TABLE} WHERE seq > ? ORDER BY seq ASC LIMIT ${REPLAY_PAGE_SIZE}`,
				[String(after)],
			);
			if (rows.length === 0) return;
			for (const row of rows) {
				const seq = safeInteger(row.seq, "MySQL commit sequence") as Seq;
				const writes = decodeWrites(row.writes);
				const prepared = this.memory.prepareCommit(writes);
				if (prepared.seq !== seq) throw new Error(`MySQL commit log has a sequence gap at ${seq}.`);
				prepared.apply();
				after = seq;
			}
		}
	}

	private async commitBatches(
		batches: readonly (readonly StorageWrite[])[],
		receive: (index: number, seq: Seq) => void,
		context: Context,
	): Promise<CommitResult> {
		const writing = Promise.withResolvers<void>();
		this.writing = writing.promise;
		const committed: StoredBatch[] = [];
		let refused: { readonly error: unknown } | undefined;
		try {
			for (const writes of batches) {
				let prepared: ReturnType<MemoryStorage["prepareCommit"]>;
				try {
					prepared = this.memory.prepareCommit(writes);
				} catch (error) {
					refused = { error };
					break;
				}
				committed.push({ seq: prepared.seq, writes: prepared.writes });
				prepared.apply();
			}
			if (committed.length > 0) await this.persist(committed, context);
		} catch (error) {
			if (committed.length === 0) throw error;
			this.poison = error instanceof Error ? error : new Error("MySQL Durable commit failed", { cause: error });
			throw this.poison;
		} finally {
			this.writing = undefined;
			writing.resolve();
		}
		for (const [index, batch] of committed.entries()) receive(index, batch.seq);
		return refused === undefined ? { stored: committed.length } : { stored: committed.length, refused: refused.error };
	}

	private async persist(batches: readonly StoredBatch[], context: Context): Promise<void> {
		const connection = await this.pool.getConnection();
		try {
			await connection.beginTransaction();
			for (const batch of batches) {
				await connection.execute<ResultSetHeader>(
					`INSERT INTO ${BATCH_TABLE} (seq, writes) VALUES (?, ?)`,
					[String(batch.seq), JSON.stringify(batch.writes)],
				);
			}
			await connection.commit();
		} catch (error) {
			await connection.rollback().catch(() => {});
			throw error;
		} finally {
			connection.release();
		}
		void context;
	}

	private async serializeCommit<T>(operation: () => Promise<T>): Promise<T> {
		const previous = this.commitTail;
		const unlock = Promise.withResolvers<void>();
		this.commitTail = unlock.promise;
		await previous;
		try {
			this.assertOpen();
			return await operation();
		} finally {
			unlock.resolve();
		}
	}

	private async read<T>(operation: (memory: MemoryStorage) => Promise<T>): Promise<T> {
		this.assertOpen();
		while (this.writing !== undefined) await this.writing;
		this.assertOpen();
		return operation(this.memory);
	}

	private async closeStorage(context: Context): Promise<void> {
		await this.commitTail;
		await this.memory.close(context);
		try {
			await this.lockConnection.query("SELECT RELEASE_LOCK(?)", [WRITER_LOCK]);
		} finally {
			this.lockConnection.release();
			await this.pool.end();
		}
	}

	private assertOpen(): void {
		if (this.closed) throw new Error("MySQL Durable storage is closed.");
		if (this.poison) throw this.poison;
	}
}

async function acquireWriterLock(connection: PoolConnection): Promise<void> {
	const [rows] = await connection.query<(RowDataPacket & { acquired: number | null })[]>(
		"SELECT GET_LOCK(?, 0) AS acquired",
		[WRITER_LOCK],
	);
	if (Number(rows[0]?.acquired) !== 1) throw new Error("Another personal-agent service already owns the MySQL Durable database.");
}

async function createSchema(connection: PoolConnection): Promise<void> {
	await connection.query(
		`CREATE TABLE IF NOT EXISTS ${BATCH_TABLE} (seq BIGINT UNSIGNED NOT NULL PRIMARY KEY, writes LONGTEXT NOT NULL) ENGINE=InnoDB`,
	);
	await connection.query(
		`CREATE TABLE IF NOT EXISTS ${ALLOCATOR_TABLE} (singleton TINYINT UNSIGNED NOT NULL PRIMARY KEY, next_id BIGINT UNSIGNED NOT NULL) ENGINE=InnoDB`,
	);
	await connection.execute<ResultSetHeader>(
		`INSERT IGNORE INTO ${ALLOCATOR_TABLE} (singleton, next_id) VALUES (1, 2)`,
	);
}

function decodeWrites(value: string): readonly StorageWrite[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed) || !parsed.every(isWriteRecord)) throw new Error("MySQL Durable log contains invalid writes.");
	// The MySQL log is the storage serialization boundary; MemoryStorage validates record IDs and document actions on replay.
	return parsed as unknown as readonly StorageWrite[];
}

function isWriteRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value) && "type" in value;
}

function safeInteger(value: number | string | undefined, description: string): number {
	const parsed = typeof value === "number" ? value : Number(value);
	if (!Number.isSafeInteger(parsed)) throw new Error(`${description} exceeds JavaScript's safe integer range.`);
	return parsed;
}
