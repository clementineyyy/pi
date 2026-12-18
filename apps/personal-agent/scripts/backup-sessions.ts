// Create atomic, bounded-retention backups of personal-agent JSONL session archives.

import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";

const DELETION_LEDGER = "deleted-proactive-tasks.jsonl";
const CURRENT_DELETION_LEDGER = "deleted-proactive-tasks-current.jsonl";
const SESSION_INDEX = "session-index.sqlite";
const MYSQL_MIGRATION_MARKER = "legacy-mysql-migration.jsonl.complete";
const MYSQL_MIGRATION_MARKER_BACKUP_PATH = `metadata/${MYSQL_MIGRATION_MARKER}`;
const RETENTION_DAYS = 30;
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1_000;
const STABLE_COPY_ATTEMPTS = 3;

type BackupFile = {
	readonly path: string;
	readonly sourcePath: string;
	readonly size: number;
	readonly sha256: string;
};

export type BackupSessionArchivesOptions = {
	readonly sessionDir: string;
	readonly memoryDir?: string;
	readonly backupDir: string;
	readonly now?: () => number;
};

export type SessionArchiveBackup = {
	readonly path: string;
	readonly createdAt: string;
	readonly files: readonly BackupFile[];
};

export type SessionArchiveBackupVerification = {
	readonly path: string;
	readonly createdAt: string;
	readonly sessionCount: number;
	readonly fileCount: number;
};

/** Copies current JSONL sessions and the deletion ledger, then prunes backups older than 30 days. */
export async function backupSessionArchives(options: BackupSessionArchivesOptions): Promise<SessionArchiveBackup> {
	const now = options.now ?? Date.now;
	const createdAt = new Date(now()).toISOString();
	const backupDir = resolve(options.backupDir);
	const backupPath = join(backupDir, `backup-${compactTimestamp(createdAt)}`);
	const temporaryPath = `${backupPath}.tmp-${randomUUID()}`;
	await mkdir(backupDir, { recursive: true });
	const canonicalLedgerPath = await persistDeletionLedger(resolve(options.sessionDir), backupDir);
	await mkdir(temporaryPath, { recursive: true });
	let files: BackupFile[] = [];
	try {
		const sources = await sourceFiles(resolve(options.sessionDir));
		for (const sourcePath of sources) {
			const fileName = sourcePath.slice(resolve(options.sessionDir).length + 1).split(/[\\/]/u).at(-1) ?? "";
			const relativePath = fileName === MYSQL_MIGRATION_MARKER
				? MYSQL_MIGRATION_MARKER_BACKUP_PATH
				: join("sessions", fileName);
			const destination = join(temporaryPath, relativePath);
			await mkdir(dirname(destination), { recursive: true });
			const metadata = await copyStableFile(sourcePath, destination);
			files.push({ path: relativePath.replaceAll("\\", "/"), sourcePath, size: metadata.size, sha256: await sha256(destination) });
		}
		const memoryDir = resolve(options.memoryDir ?? join(resolve(options.sessionDir), "..", "memory"));
		for (const sourcePath of await memoryFiles(memoryDir)) {
			const relativePath = `memory/${sourcePath.slice(memoryDir.length + 1).replaceAll("\\", "/")}`;
			const destination = join(temporaryPath, relativePath);
			await mkdir(dirname(destination), { recursive: true });
			const metadata = await copyStableFile(sourcePath, destination);
			files.push({ path: relativePath, sourcePath, size: metadata.size, sha256: await sha256(destination) });
		}
		const ledgerPath = join(temporaryPath, DELETION_LEDGER);
		await copyStableFile(canonicalLedgerPath, ledgerPath);
		files.push({ path: DELETION_LEDGER, sourcePath: canonicalLedgerPath, size: (await stat(ledgerPath)).size, sha256: await sha256(ledgerPath) });
		const manifest = { format: "pi-personal-agent-backup-v1", createdAt, retentionDays: RETENTION_DAYS, files };
		await writeFile(join(temporaryPath, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
		await rename(temporaryPath, backupPath);
	} catch (error) {
		await rm(temporaryPath, { recursive: true, force: true });
		throw error;
	}
	await pruneOldBackups(backupDir, now() - RETENTION_MS);
	return { path: backupPath, createdAt, files };
}

/** Verifies the migration marker and that the latest backup contains the exact current session archives. */
export async function verifySessionArchiveBackup(options: BackupSessionArchivesOptions): Promise<SessionArchiveBackupVerification> {
	const sessionDir = resolve(options.sessionDir);
	const backupDir = resolve(options.backupDir);
	const markerPath = join(sessionDir, MYSQL_MIGRATION_MARKER);
	const memoryDir = resolve(options.memoryDir ?? join(sessionDir, "..", "memory"));
	let markerContents: string;
	try {
		markerContents = await readFile(markerPath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("The MySQL migration marker is missing.");
		throw error;
	}
	let marker: unknown;
	try {
		marker = JSON.parse(markerContents);
	} catch {
		throw new Error("The MySQL migration marker is invalid.");
	}
	if (!isRecord(marker) || marker.format !== "pi-personal-agent-mysql-migration-v1" || typeof marker.completedAt !== "string" || Number.isNaN(Date.parse(marker.completedAt))) {
		throw new Error("The MySQL migration marker is invalid.");
	}

	const backupEntries = await readdir(backupDir, { withFileTypes: true }).catch((error: unknown) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("No complete session archive backup was found.");
		throw error;
	});
	const latestBackup = backupEntries
		.filter((entry) => entry.isDirectory() && timestampFromBackupName(entry.name) !== undefined)
		.sort((left, right) => left.name.localeCompare(right.name))
		.at(-1);
	if (latestBackup === undefined) throw new Error("No complete session archive backup was found.");
	const backupPath = join(backupDir, latestBackup.name);
	const manifest: unknown = JSON.parse(await readFile(join(backupPath, "manifest.json"), "utf8"));
	if (!isBackupManifest(manifest) || typeof manifest.createdAt !== "string" || Number.isNaN(Date.parse(manifest.createdAt))) {
		throw new Error("The latest session archive backup has an invalid manifest.");
	}

	const manifestFiles = new Map<string, BackupFile>();
	for (const file of manifest.files) {
		if (file.path.length === 0 || file.path.startsWith("/") || file.path.includes("\\") || file.path.split("/").includes("..")) {
			throw new Error(`The latest session archive backup contains an invalid file path: ${file.path}`);
		}
		if (manifestFiles.has(file.path)) throw new Error(`The latest session archive backup repeats a file path: ${file.path}`);
		manifestFiles.set(file.path, file);
		const backupFile = join(backupPath, ...file.path.split("/"));
		const fileStats = await stat(backupFile);
		if (fileStats.size !== file.size || await sha256(backupFile) !== file.sha256) {
			throw new Error(`The latest session archive backup failed integrity verification: ${file.path}`);
		}
	}

	const currentSessionNames = (await readdir(sessionDir, { withFileTypes: true }))
		.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl") && entry.name !== DELETION_LEDGER)
		.map((entry) => entry.name)
		.sort();
	if (currentSessionNames.length === 0) throw new Error("No JSONL session archives were found to verify.");
	const backedUpSessionNames = (await readdir(join(backupPath, "sessions"), { withFileTypes: true }))
		.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
		.map((entry) => entry.name)
		.sort();
	if (JSON.stringify(currentSessionNames) !== JSON.stringify(backedUpSessionNames)) {
		throw new Error("The latest backup does not contain the same JSONL session file set as the current archive.");
	}
	for (const name of currentSessionNames) {
		const currentPath = join(sessionDir, name);
		const backupPathForSession = join(backupPath, "sessions", name);
		const backupFile = manifestFiles.get(`sessions/${name}`);
		if (backupFile === undefined) throw new Error(`The latest backup manifest omits the JSONL session: ${name}`);
		const currentStats = await stat(currentPath);
		if (currentStats.size !== backupFile.size || await sha256(currentPath) !== backupFile.sha256 || await sha256(backupPathForSession) !== backupFile.sha256) {
			throw new Error(`The latest backup does not match the current JSONL session: ${name}`);
		}
	}

	const markerBackup = manifestFiles.get(MYSQL_MIGRATION_MARKER_BACKUP_PATH);
	if (markerBackup === undefined) throw new Error("The latest backup manifest omits the MySQL migration marker.");
	if (await readFile(join(backupPath, "metadata", MYSQL_MIGRATION_MARKER), "utf8") !== markerContents) {
		throw new Error("The latest backup does not contain the current MySQL migration marker.");
	}

	const deletionLedgerBackup = manifestFiles.get(DELETION_LEDGER);
	if (deletionLedgerBackup === undefined) throw new Error("The latest backup manifest omits the deletion ledger.");
	const currentDeletions = await readDeletionRecords(join(sessionDir, DELETION_LEDGER));
	const backedUpDeletions = new Map((await readDeletionRecords(join(backupPath, DELETION_LEDGER))).map((record) => [record.taskId, record]));
	for (const record of currentDeletions) {
		if (JSON.stringify(backedUpDeletions.get(record.taskId)) !== JSON.stringify(record)) {
			throw new Error(`The latest backup does not contain deletion record ${record.taskId}.`);
		}
	}
	const currentMemoryFiles = await memoryFiles(memoryDir);
	const currentMemoryPaths = currentMemoryFiles.map((sourcePath) => `memory/${sourcePath.slice(memoryDir.length + 1).replaceAll("\\", "/")}`).sort();
	const backedUpMemoryPaths = manifest.files.filter((file) => file.path.startsWith("memory/")).map((file) => file.path).sort();
	if (JSON.stringify(currentMemoryPaths) !== JSON.stringify(backedUpMemoryPaths)) throw new Error("The latest backup does not contain the same memory file set as the current memory directory.");
	for (const sourcePath of currentMemoryFiles) {
		const relativePath = `memory/${sourcePath.slice(memoryDir.length + 1).replaceAll("\\", "/")}`;
		const backupFile = manifestFiles.get(relativePath);
		if (backupFile === undefined || await sha256(sourcePath) !== backupFile.sha256) throw new Error(`The latest backup does not contain the current memory file: ${relativePath}`);
	}

	return {
		path: backupPath,
		createdAt: manifest.createdAt,
		sessionCount: currentSessionNames.length,
		fileCount: manifest.files.length,
	};
}

/** Restores session JSONL while unioning current tombstones and rebuilding the disposable index. */
export async function restoreSessionArchiveBackup(options: {
	readonly backupPath: string;
	readonly backupDir: string;
	readonly sessionDir: string;
	readonly memoryDir?: string;
}): Promise<void> {
	const backupPath = resolve(options.backupPath);
	const backupDir = resolve(options.backupDir);
	const sessionDir = resolve(options.sessionDir);
	const manifest: unknown = JSON.parse(await readFile(join(backupPath, "manifest.json"), "utf8"));
	if (!isBackupManifest(manifest)) throw new Error("The selected directory is not a valid personal-agent session backup manifest.");
	for (const file of manifest.files) {
		if (file.path.startsWith("/") || file.path.split("/").includes("..") || file.path.includes("\\")) {
			throw new Error(`The session backup contains an invalid file path: ${file.path}`);
		}
		const sourcePath = join(backupPath, file.path);
		const fileStats = await stat(sourcePath);
		if (fileStats.size !== file.size || await sha256(sourcePath) !== file.sha256) {
			throw new Error(`The session backup file failed integrity verification: ${file.path}`);
		}
	}
	const backedUpSessions = join(backupPath, "sessions");
	const sessionEntries = (await readdir(backedUpSessions, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"));
	const manifestPaths = new Set(manifest.files.map((file) => file.path));
	for (const entry of sessionEntries) {
		if (!manifestPaths.has(`sessions/${entry.name}`)) throw new Error(`The session backup manifest omits ${entry.name}.`);
	}
	if (!manifestPaths.has(DELETION_LEDGER)) throw new Error("The session backup manifest omits the deletion ledger.");
	const tombstones = new Map<string, DeletionRecord>();
	for (const path of [
		join(backupPath, DELETION_LEDGER),
		join(backupDir, CURRENT_DELETION_LEDGER),
		join(sessionDir, DELETION_LEDGER),
	]) {
		for (const record of await readDeletionRecords(path)) tombstones.set(record.taskId, record);
	}
	await mkdir(sessionDir, { recursive: true });
	const ledgerContents = [...tombstones.values()].map((record) => JSON.stringify(record)).join("\n");
	const stagingDirectory = join(sessionDir, `.restore-${randomUUID()}`);
	await mkdir(stagingDirectory, { recursive: true });
	try {
		for (const entry of sessionEntries) await copyFile(join(backedUpSessions, entry.name), join(stagingDirectory, entry.name));
		if (manifestPaths.has(MYSQL_MIGRATION_MARKER_BACKUP_PATH)) {
			await copyFile(join(backupPath, "metadata", MYSQL_MIGRATION_MARKER), join(stagingDirectory, MYSQL_MIGRATION_MARKER));
		}
		await writeFile(join(stagingDirectory, DELETION_LEDGER), ledgerContents.length === 0 ? "" : `${ledgerContents}\n`, "utf8");
		for (const entry of await readdir(sessionDir, { withFileTypes: true })) {
			if (entry.isFile() && entry.name.endsWith(".jsonl")) await rm(join(sessionDir, entry.name), { force: true });
		}
		await rm(join(sessionDir, MYSQL_MIGRATION_MARKER), { force: true });
		for (const entry of await readdir(stagingDirectory, { withFileTypes: true })) await rename(join(stagingDirectory, entry.name), join(sessionDir, entry.name));
		for (const suffix of ["", "-wal", "-shm"]) await rm(join(sessionDir, `${SESSION_INDEX}${suffix}`), { force: true });
	} finally {
		await rm(stagingDirectory, { recursive: true, force: true });
	}
	const memoryDir = resolve(options.memoryDir ?? join(sessionDir, "..", "memory"));
	const backupMemoryFiles = manifest.files.filter((item) => item.path.startsWith("memory/"));
	for (const file of backupMemoryFiles) {
		const relativePath = file.path.slice("memory/".length);
		if (relativePath.startsWith("/") || relativePath.split("/").includes("..") || relativePath.includes("\\")) throw new Error(`The memory backup contains an invalid file path: ${file.path}`);
	}
	await mkdir(memoryDir, { recursive: true });
	const stagingMemoryDirectory = join(memoryDir, `.restore-${randomUUID()}`);
	await mkdir(stagingMemoryDirectory, { recursive: true });
	try {
		for (const file of backupMemoryFiles) {
			const destination = join(stagingMemoryDirectory, ...file.path.slice("memory/".length).split("/"));
			await mkdir(dirname(destination), { recursive: true });
			await copyFile(join(backupPath, file.path), destination);
		}
		for (const entry of await readdir(memoryDir, { withFileTypes: true })) {
			if (entry.name !== basename(stagingMemoryDirectory)) await rm(join(memoryDir, entry.name), { recursive: true, force: true });
		}
		for (const entry of await readdir(stagingMemoryDirectory, { withFileTypes: true })) await rename(join(stagingMemoryDirectory, entry.name), join(memoryDir, entry.name));
	} finally {
		await rm(stagingMemoryDirectory, { recursive: true, force: true });
	}
}

async function sourceFiles(sessionDir: string): Promise<readonly string[]> {
	const entries = await readdir(sessionDir, { withFileTypes: true });
	const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl") && entry.name !== DELETION_LEDGER).map((entry) => join(sessionDir, entry.name));
	if (await fileExists(join(sessionDir, MYSQL_MIGRATION_MARKER))) files.push(join(sessionDir, MYSQL_MIGRATION_MARKER));
	return files.sort((left, right) => left.localeCompare(right));
}

async function memoryFiles(memoryDir: string): Promise<readonly string[]> {
	const entries = await readdir(memoryDir, { withFileTypes: true }).catch((error: unknown) => {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	});
	const files: string[] = [];
	for (const entry of entries) {
		const path = join(memoryDir, entry.name);
		if (entry.isFile() && (entry.name.endsWith(".md") || entry.name === "pending.json")) files.push(path);
		else if (entry.isDirectory()) files.push(...await memoryFiles(path));
	}
	return files.sort((left, right) => left.localeCompare(right));
}

type DeletionRecord = { readonly taskId: string; readonly conversationId: string; readonly deletedAt: string };

async function persistDeletionLedger(sessionDir: string, backupDir: string): Promise<string> {
	const ledgerPath = join(backupDir, CURRENT_DELETION_LEDGER);
	const known = new Set((await readDeletionRecords(ledgerPath)).map((record) => record.taskId));
	const additions = (await readDeletionRecords(join(sessionDir, DELETION_LEDGER))).filter((record) => !known.has(record.taskId));
	if (additions.length > 0) await appendFile(ledgerPath, `${additions.map((record) => JSON.stringify(record)).join("\n")}\n`, "utf8");
	if (additions.length === 0 && !(await fileExists(ledgerPath))) await writeFile(ledgerPath, "", "utf8");
	return ledgerPath;
}

async function readDeletionRecords(path: string): Promise<readonly DeletionRecord[]> {
	let contents: string;
	try {
		contents = await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const records: DeletionRecord[] = [];
	for (const line of contents.split("\n")) {
		if (line.length === 0) continue;
		const value: unknown = JSON.parse(line);
		if (!isDeletionRecord(value)) throw new Error(`Invalid proactive-task deletion record in ${path}.`);
		records.push(value);
	}
	return records;
}

function isDeletionRecord(value: unknown): value is DeletionRecord {
	return value !== null && typeof value === "object" &&
		typeof (value as Record<string, unknown>).taskId === "string" &&
		typeof (value as Record<string, unknown>).conversationId === "string" &&
		typeof (value as Record<string, unknown>).deletedAt === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBackupManifest(value: unknown): value is { readonly format: string; readonly files: readonly BackupFile[]; readonly createdAt?: unknown } {
	return isRecord(value) && value.format === "pi-personal-agent-backup-v1" && Array.isArray(value.files) && value.files.every(isBackupFile);
}

function isBackupFile(value: unknown): value is BackupFile {
	return isRecord(value) && typeof value.path === "string" && typeof value.sourcePath === "string" &&
		typeof value.size === "number" && Number.isSafeInteger(value.size) && value.size >= 0 &&
		typeof value.sha256 === "string" && /^[a-f0-9]{64}$/u.test(value.sha256);
}

async function fileExists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

async function copyStableFile(sourcePath: string, destination: string): Promise<{ readonly size: number }> {
	for (let attempt = 0; attempt < STABLE_COPY_ATTEMPTS; attempt++) {
		const before = await stat(sourcePath);
		await copyFile(sourcePath, destination);
		const after = await stat(sourcePath);
		const copied = await stat(destination);
		if (before.size === after.size && before.mtimeMs === after.mtimeMs && after.size === copied.size) return { size: copied.size };
		await rm(destination, { force: true });
	}
	throw new Error(`Session archive changed while it was being backed up: ${sourcePath}`);
}

async function sha256(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

async function pruneOldBackups(backupDir: string, cutoff: number): Promise<void> {
	for (const entry of await readdir(backupDir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const createdAt = timestampFromBackupName(entry.name);
		if (createdAt !== undefined && createdAt < cutoff) await rm(join(backupDir, entry.name), { recursive: true, force: true });
	}
}

function compactTimestamp(timestamp: string): string {
	return timestamp.replaceAll("-", "").replaceAll(":", "").replace(".", "");
}

function timestampFromBackupName(name: string): number | undefined {
	const match = /^backup-(\d{4}\d{2}\d{2}T\d{2}\d{2}\d{2}\d{3}Z)$/u.exec(name);
	if (!match) return undefined;
	const timestamp = match[1]!;
	const normalized = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}T${timestamp.slice(9, 11)}:${timestamp.slice(11, 13)}:${timestamp.slice(13, 15)}.${timestamp.slice(15, 18)}Z`;
	const parsed = Date.parse(normalized);
	return Number.isNaN(parsed) ? undefined : parsed;
}

async function main(): Promise<void> {
	const sessionDir = resolve(process.env.AGENT_SESSION_ARCHIVE_DIR ?? ".personal-agent-data/sessions");
	const memoryDir = resolve(process.env.AGENT_MEMORY_DIR ?? join(sessionDir, "..", "memory"));
	const backupDir = resolve(process.env.AGENT_SESSION_BACKUP_DIR ?? join(sessionDir, "..", "backups"));
	if (process.argv[2] === "--restore" && process.argv[3] !== undefined) {
		await restoreSessionArchiveBackup({ backupPath: process.argv[3], backupDir, sessionDir, memoryDir });
		process.stdout.write(`Restored session backup ${process.argv[3]}.\n`);
	} else if (process.argv[2] === "--verify") {
		const verification = await verifySessionArchiveBackup({ sessionDir, backupDir, memoryDir });
		process.stdout.write(`Verified ${verification.sessionCount} JSONL session archives against ${verification.path}.\n`);
	} else {
		const backup = await backupSessionArchives({ sessionDir, backupDir, memoryDir });
		process.stdout.write(`Created session backup ${backup.path} with ${backup.files.length} files.\n`);
	}
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
	main().catch((error: unknown) => {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exitCode = 1;
	});
}
