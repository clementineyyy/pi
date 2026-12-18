import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { backupSessionArchives, restoreSessionArchiveBackup, verifySessionArchiveBackup } from "../scripts/backup-sessions.ts";

// Regression coverage for GitHub issue #9.
test("daily session backups contain JSONL and deletion records, exclude SQLite, and expire after 30 days", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-backup-"));
	const sessionDir = join(directory, "sessions");
	const backupDir = join(directory, "backups");
	const memoryDir = join(directory, "memory");
	await mkdir(sessionDir, { recursive: true });
	await mkdir(join(memoryDir, "preferences"), { recursive: true });
	await writeFile(join(memoryDir, "preferences", "index.md"), "# preferences\n\n- [answer-style.md](./answer-style.md)\n");
	await writeFile(join(memoryDir, "preferences", "answer-style.md"), "# answer-style\n\nUse concise answers.\n");
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "{\"type\":\"session\"}\n");
	await writeFile(join(sessionDir, "deleted-proactive-tasks.jsonl"), "{\"taskId\":\"older-delete\",\"conversationId\":\"old-conversation\",\"deletedAt\":\"2026-10-01T00:00:00.000Z\"}\n");
	await writeFile(join(sessionDir, "legacy-mysql-migration.jsonl.complete"), "{\"format\":\"pi-personal-agent-mysql-migration-v1\",\"completedAt\":\"2026-12-01T00:00:00.000Z\"}\n");
	await writeFile(join(sessionDir, "session-index.sqlite"), "not part of the backup");
	t.after(() => rm(directory, { recursive: true, force: true }));

	const first = await backupSessionArchives({ sessionDir, backupDir, now: () => Date.parse("2026-12-01T00:00:00.000Z") });
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "{\"type\":\"session\",\"task\":\"deleted\"}\n");
	await appendFile(join(sessionDir, "deleted-proactive-tasks.jsonl"), "{\"taskId\":\"new-delete\",\"conversationId\":\"one\",\"deletedAt\":\"2026-12-03T00:00:00.000Z\"}\n");
	const second = await backupSessionArchives({ sessionDir, backupDir, now: () => Date.parse("2026-12-05T00:00:00.000Z") });
	const secondFiles = await readdir(second.path, { recursive: true });
	assert.ok(secondFiles.includes(join("sessions", "personal-agent-one.jsonl")));
	assert.ok(secondFiles.includes("deleted-proactive-tasks.jsonl"));
	assert.ok(secondFiles.includes(join("metadata", "legacy-mysql-migration.jsonl.complete")));
	assert.ok(secondFiles.includes(join("memory", "preferences", "answer-style.md")));
	assert.ok(secondFiles.includes(join("memory", "preferences", "index.md")));
	assert.ok(!secondFiles.includes("session-index.sqlite"));
	const verification = await verifySessionArchiveBackup({ sessionDir, backupDir });
	assert.equal(verification.path, second.path);
	assert.equal(verification.sessionCount, 1);
	await writeFile(join(memoryDir, "preferences", "newer-memory.md"), "# newer-memory\n\nAdded after this snapshot.\n");
	await restoreSessionArchiveBackup({ backupPath: first.path, backupDir, sessionDir });
	assert.match(await readFile(join(memoryDir, "preferences", "answer-style.md"), "utf8"), /Use concise answers/u);
	await assert.rejects(() => stat(join(memoryDir, "preferences", "newer-memory.md")), { code: "ENOENT" });
	const restoredLedger = await readFile(join(sessionDir, "deleted-proactive-tasks.jsonl"), "utf8");
	assert.match(restoredLedger, /new-delete/u, "a pre-delete backup must keep the later live tombstone");
	assert.match(await readFile(join(sessionDir, "legacy-mysql-migration.jsonl.complete"), "utf8"), /pi-personal-agent-mysql-migration-v1/u);
	assert.equal(await readFile(join(sessionDir, "personal-agent-one.jsonl"), "utf8"), "{\"type\":\"session\"}\n");
	await assert.rejects(() => stat(join(sessionDir, "session-index.sqlite")), { code: "ENOENT" });
	const third = await backupSessionArchives({ sessionDir, backupDir, now: () => Date.parse("2027-01-05T00:00:00.000Z") });
	await assert.rejects(() => stat(first.path), { code: "ENOENT" });
	await assert.rejects(() => stat(second.path), { code: "ENOENT" });
	assert.ok(await stat(third.path));
});

// Regression coverage for GitHub issue #9.
test("MySQL removal verification rejects missing migration state, missing backups, and changed archives", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-backup-verification-"));
	const sessionDir = join(directory, "sessions");
	const backupDir = join(directory, "backups");
	await mkdir(sessionDir, { recursive: true });
	t.after(() => rm(directory, { recursive: true, force: true }));
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "authoritative history\n");
	await assert.rejects(() => verifySessionArchiveBackup({ sessionDir, backupDir }), /migration marker/u);
	await writeFile(join(sessionDir, "legacy-mysql-migration.jsonl.complete"), `${JSON.stringify({ format: "pi-personal-agent-mysql-migration-v1", completedAt: "2026-12-01T00:00:00.000Z" })}\n`);
	await assert.rejects(() => verifySessionArchiveBackup({ sessionDir, backupDir }), /No complete session archive backup/u);
	const backup = await backupSessionArchives({ sessionDir, backupDir, now: () => Date.parse("2026-12-01T00:00:00.000Z") });
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "history changed after backup\n");
	await assert.rejects(() => verifySessionArchiveBackup({ sessionDir, backupDir }), /does not match the current JSONL session/u);
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "authoritative history\n");
	await writeFile(join(sessionDir, "legacy-mysql-migration.jsonl.complete"), `${JSON.stringify({ format: "pi-personal-agent-mysql-migration-v1", completedAt: "2026-12-02T00:00:00.000Z" })}\n`);
	await assert.rejects(() => verifySessionArchiveBackup({ sessionDir, backupDir }), /does not contain the current MySQL migration marker/u);
	await writeFile(join(sessionDir, "legacy-mysql-migration.jsonl.complete"), `${JSON.stringify({ format: "pi-personal-agent-mysql-migration-v1", completedAt: "2026-12-01T00:00:00.000Z" })}\n`);
	await writeFile(join(sessionDir, "personal-agent-two.jsonl"), "new session missing from backup\n");
	await assert.rejects(() => verifySessionArchiveBackup({ sessionDir, backupDir }), /same JSONL session file set/u);
	assert.ok(await stat(backup.path));
});

// Regression coverage for GitHub issue #9.
test("MySQL removal verification rejects a backup file that fails its manifest hash", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-backup-verification-integrity-"));
	const sessionDir = join(directory, "sessions");
	const backupDir = join(directory, "backups");
	await mkdir(sessionDir, { recursive: true });
	t.after(() => rm(directory, { recursive: true, force: true }));
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "authoritative history\n");
	await writeFile(join(sessionDir, "legacy-mysql-migration.jsonl.complete"), `${JSON.stringify({ format: "pi-personal-agent-mysql-migration-v1", completedAt: "2026-12-01T00:00:00.000Z" })}\n`);
	const backup = await backupSessionArchives({ sessionDir, backupDir, now: () => Date.parse("2026-12-01T00:00:00.000Z") });
	await writeFile(join(backup.path, "sessions", "personal-agent-one.jsonl"), "corrupted history\n");
	await assert.rejects(() => verifySessionArchiveBackup({ sessionDir, backupDir }), /failed integrity verification/u);
});

// Regression coverage for GitHub issue #9.
test("restore rejects a backup whose JSONL no longer matches its manifest", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-backup-integrity-"));
	const sessionDir = join(directory, "sessions");
	const backupDir = join(directory, "backups");
	await mkdir(sessionDir, { recursive: true });
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "authoritative history\n");
	t.after(() => rm(directory, { recursive: true, force: true }));
	const backup = await backupSessionArchives({ sessionDir, backupDir, now: () => Date.parse("2026-12-01T00:00:00.000Z") });
	await writeFile(join(backup.path, "sessions", "personal-agent-one.jsonl"), "corrupted history\n");
	await writeFile(join(sessionDir, "personal-agent-one.jsonl"), "current history\n");
	await assert.rejects(
		() => restoreSessionArchiveBackup({ backupPath: backup.path, backupDir, sessionDir }),
		/failed integrity verification/u,
	);
	assert.equal(await readFile(join(sessionDir, "personal-agent-one.jsonl"), "utf8"), "current history\n");
});
