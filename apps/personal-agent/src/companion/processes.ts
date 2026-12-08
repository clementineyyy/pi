// Executes PC companion commands and keeps restart-safe command and process records.

import { randomUUID } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { open, readFile, rename, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { PcCommand, PcCommandResult } from "../server/pc-companion.ts";

const HEAD_CHARS = 16_000;
const TAIL_CHARS = 48_000;
const MAX_COMPLETE_CHARS = HEAD_CHARS + TAIL_CHARS;
const JOURNAL_VERSION = 1;

type TextBuffer = {
	total: number;
	head: string;
	tail: string;
	complete?: string;
};

type ProcessRecord = {
	readonly processId: string;
	readonly commandId: string;
	pid?: number;
	state: "starting" | "running" | "exited" | "unknown" | "not_started";
	updatePending?: boolean;
	stdout: TextBuffer;
	stderr: TextBuffer;
	exitCode?: number;
};

type CommandRecord = {
	readonly fingerprint: string;
	result: PcCommandResult;
	deliverable: boolean;
	acknowledged: boolean;
};

type Journal = {
	readonly version: 1;
	readonly commands: Record<string, CommandRecord>;
	readonly processes: Record<string, ProcessRecord>;
};

/** Opens the local process journal and changes interrupted processes to the honest `unknown` state. */
export async function openPcProcessManager(
	journalPath: string,
	onProcessUpdate: (result: PcCommandResult) => void | Promise<void>,
	powerShellPath = "pwsh.exe",
): Promise<PcProcessManager> {
	const path = resolve(journalPath);
	await mkdir(dirname(path), { recursive: true });
	let journal: Journal;
	try {
		journal = decodeJournal(JSON.parse(await readFile(path, "utf8")) as unknown);
	} catch (error) {
		if (isMissingFile(error)) journal = { version: JOURNAL_VERSION, commands: {}, processes: {} };
		else throw error;
	}
	for (const saved of Object.values(journal.processes)) {
		if (saved.state !== "running" && saved.state !== "starting") continue;
		saved.state = "unknown";
		saved.updatePending = true;
		const command = journal.commands[saved.commandId]!;
		command.result = resultFor(saved, 0, 0);
		command.deliverable = true;
		if (globalThis.process.platform === "win32" && saved.pid !== undefined) await killProcessTree(saved.pid).catch(() => {});
	}
	for (const command of Object.values(journal.commands)) if (!command.deliverable) command.deliverable = true;
	const manager = new PcProcessManager(path, journal, onProcessUpdate, powerShellPath);
	await manager.save();
	return manager;
}

/** Handles one authenticated command, deduplicating it by commandId before any side effect. */
export class PcProcessManager {
	private readonly journalPath: string;
	private readonly journal: Journal;
	private readonly children = new Map<string, ChildProcessWithoutNullStreams>();
	private readonly decoders = new Map<string, { readonly stdout: StringDecoder; readonly stderr: StringDecoder }>();
	private readonly listeners = new Map<string, Set<() => void>>();
	private readonly pendingProcessUpdates = new Map<string, PcCommandResult>();
	private readonly processUpdateFlights = new Map<string, Promise<void>>();
	private readonly progressTimers = new Map<string, NodeJS.Timeout>();
	private readonly onProcessUpdate: (result: PcCommandResult) => void | Promise<void>;
	private readonly powerShellPath: string;
	private saveTail: Promise<void> = Promise.resolve();

	constructor(journalPath: string, journal: Journal, onProcessUpdate: (result: PcCommandResult) => void | Promise<void>, powerShellPath: string) {
		this.journalPath = journalPath;
		this.journal = journal;
		this.onProcessUpdate = onProcessUpdate;
		this.powerShellPath = powerShellPath;
		for (const record of Object.values(journal.processes)) {
			if (record.updatePending) this.pendingProcessUpdates.set(record.processId, resultFor(record, 0, 0));
		}
	}

	async handle(command: PcCommand): Promise<PcCommandResult> {
		const fingerprint = JSON.stringify(command);
		const previous = this.journal.commands[command.commandId];
		if (previous) {
			if (previous.fingerprint !== fingerprint)
				return { state: "not_started", stdout: "", stderr: "Command ID was reused with different parameters." };
			return previous.result;
		}
		const record: CommandRecord = {
			fingerprint,
			result: { state: "unknown", stdout: "", stderr: "Command outcome is being recovered." },
			deliverable: false,
			acknowledged: false,
		};
		this.journal.commands[command.commandId] = record;
		await this.save();
		let result: PcCommandResult;
		if (command.kind === "execute") result = await this.execute(command);
		else if (command.kind === "wait") result = await this.wait(command);
		else if (command.kind === "stdin") result = await this.writeInput(command);
		else result = await this.terminate(command.processId);
		record.result = result;
		record.deliverable = true;
		await this.save();
		return result;
	}

	/** Flushes the local journal and marks any process left at service shutdown as uncertain. */
	async close(): Promise<void> {
		for (const record of Object.values(this.journal.processes)) {
			if (record.state !== "running" || record.pid === undefined) continue;
			record.state = "unknown";
			await this.changed(record);
			await killProcessTree(record.pid);
		}
		await this.save();
	}

	/** Lists results that still need cloud acknowledgement after a reconnect. */
	pendingResults(): readonly { readonly commandId: string; readonly result: PcCommandResult }[] {
		return Object.entries(this.journal.commands)
			.filter(([, record]) => record.deliverable && !record.acknowledged)
			.map(([commandId, record]) => ({ commandId, result: record.result }));
	}

	/** Marks a result delivered after the cloud accepted its HTTP response. */
	async acknowledgeResult(commandId: string): Promise<void> {
		const record = this.journal.commands[commandId];
		if (!record) return;
		record.acknowledged = true;
		await this.save();
	}

	/** Retries the latest process states that the cloud has not accepted yet. */
	async retryPendingProcessUpdates(): Promise<void> {
		await Promise.all([...this.pendingProcessUpdates.keys()].map(async (processId) => {
			const inFlight = this.processUpdateFlights.get(processId);
			if (inFlight) await inFlight;
			if (this.pendingProcessUpdates.has(processId)) await this.flushProcessUpdate(processId);
		}));
	}

	private async execute(command: Extract<PcCommand, { readonly kind: "execute" }>): Promise<PcCommandResult> {
		if (process.platform !== "win32")
			return { state: "not_started", stdout: "", stderr: "The PC companion requires Windows." };
		if (this.activeProcess())
			return { state: "not_started", stdout: "", stderr: "Another agent-started process is still active on this PC." };

		const record: ProcessRecord = {
			processId: randomUUID(),
			commandId: command.commandId,
			state: "starting",
			stdout: emptyBuffer(),
			stderr: emptyBuffer(),
		};
		this.journal.processes[record.processId] = record;
		this.journal.commands[command.commandId]!.result = resultFor(record, 0, 0);
		await this.save();

		let child: ChildProcessWithoutNullStreams;
		try {
			child = spawn(this.powerShellPath, ["-NoLogo", "-NoProfile", "-Command", command.command], {
				...(command.cwd === undefined ? {} : { cwd: command.cwd }),
				windowsHide: true,
				stdio: "pipe",
			});
		} catch (error) {
			record.state = "not_started";
			record.stderr = appendBuffer(record.stderr, error instanceof Error ? error.message : String(error));
			await this.changed(record);
			return resultFor(record, 0, 0);
		}
		this.children.set(record.processId, child);
		this.decoders.set(record.processId, { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") });
		child.stdout.on("data", (chunk: Buffer) => void this.append(record, "stdout", chunk));
		child.stderr.on("data", (chunk: Buffer) => void this.append(record, "stderr", chunk));
		child.once("spawn", () => {
			record.pid = child.pid;
			record.state = "running";
			void this.changed(record);
		});
		child.once("error", (error) => {
			record.state = "not_started";
			record.stderr = appendBuffer(record.stderr, error.message);
			void this.changed(record);
		});
		child.once("close", (code) => {
			const decoder = this.decoders.get(record.processId);
			this.children.delete(record.processId);
			this.decoders.delete(record.processId);
			if (record.state === "not_started" || record.state === "unknown") {
				void this.changed(record);
				return;
			}
			record.state = "exited";
			record.exitCode = code ?? 1;
			if (decoder) {
				record.stdout = appendBuffer(record.stdout, decoder.stdout.end());
				record.stderr = appendBuffer(record.stderr, decoder.stderr.end());
			}
			void this.changed(record);
		});
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_000));
		return resultFor(record, 0, 0);
	}

	private async wait(command: Extract<PcCommand, { readonly kind: "wait" }>): Promise<PcCommandResult> {
		const record = this.journal.processes[command.processId];
		if (!record) return { state: "not_started", stdout: "", stderr: `Unknown process_id ${command.processId}.` };
		if (record.state === "running" && record.stdout.total <= command.stdoutOffset && record.stderr.total <= command.stderrOffset) {
			await this.waitForChange(record.processId, command.waitMs);
		}
		return resultFor(record, command.stdoutOffset, command.stderrOffset);
	}

	private async writeInput(command: Extract<PcCommand, { readonly kind: "stdin" }>): Promise<PcCommandResult> {
		const record = this.journal.processes[command.processId];
		const child = this.children.get(command.processId);
		if (!record || record.state !== "running" || !child)
			return record ? resultFor(record, 0, 0) : { state: "not_started", stdout: "", stderr: `Unknown process_id ${command.processId}.` };
		await new Promise<void>((resolveWrite, rejectWrite) => {
			child.stdin.write(command.input, "utf8", (error) => error ? rejectWrite(error) : resolveWrite());
		});
		return resultFor(record, record.stdout.total, record.stderr.total);
	}

	private async terminate(processId: string): Promise<PcCommandResult> {
		const record = this.journal.processes[processId];
		if (!record) return { state: "not_started", stdout: "", stderr: `Unknown process_id ${processId}.` };
		if (record.state !== "running" || record.pid === undefined) return resultFor(record, 0, 0);
		await killProcessTree(record.pid);
		await this.waitForState(processId, "exited", 5_000);
		if (record.state === "running") {
			record.state = "unknown";
			await this.changed(record);
		}
		return resultFor(record, 0, 0);
	}

	private async append(record: ProcessRecord, stream: "stdout" | "stderr", chunk: Buffer): Promise<void> {
		const decoder = this.decoders.get(record.processId);
		if (!decoder) return;
		record[stream] = appendBuffer(record[stream], decoder[stream].write(chunk));
		await this.changed(record);
	}

	private async changed(record: ProcessRecord): Promise<void> {
		this.journal.commands[record.commandId]!.result = resultFor(record, 0, 0);
		record.updatePending = true;
		await this.save();
		for (const listener of this.listeners.get(record.processId) ?? []) listener();
		const result = resultFor(record, 0, 0);
		this.scheduleProcessUpdate(result);
	}

	private scheduleProcessUpdate(result: PcCommandResult): void {
		if (!result.processId) return;
		this.pendingProcessUpdates.set(result.processId, result);
		if (result.state !== "running") {
			const timer = this.progressTimers.get(result.processId);
			if (timer) clearTimeout(timer);
			this.progressTimers.delete(result.processId);
			void this.flushProcessUpdate(result.processId);
			return;
		}
		if (this.progressTimers.has(result.processId)) return;
		const processId = result.processId;
		this.progressTimers.set(processId, setTimeout(() => {
			this.progressTimers.delete(processId);
			void this.flushProcessUpdate(processId);
		}, 250));
	}

	private flushProcessUpdate(processId: string): Promise<void> {
		const inFlight = this.processUpdateFlights.get(processId);
		if (inFlight) return inFlight;
		const flight = this.sendProcessUpdates(processId);
		this.processUpdateFlights.set(processId, flight);
		void flight.finally(() => this.processUpdateFlights.delete(processId));
		return flight;
	}

	private async sendProcessUpdates(processId: string): Promise<void> {
		while (true) {
			const result = this.pendingProcessUpdates.get(processId);
			if (!result) return;
			try {
				await this.onProcessUpdate(result);
			} catch {
				return;
			}
			if (this.pendingProcessUpdates.get(processId) === result) {
				const record = this.journal.processes[processId]!;
				record.updatePending = false;
				try {
					await this.save();
				} catch {
					record.updatePending = true;
					return;
				}
				if (this.pendingProcessUpdates.get(processId) !== result) continue;
				this.pendingProcessUpdates.delete(processId);
				return;
			}
		}
	}

	private waitForChange(processId: string, timeoutMs: number): Promise<void> {
		return new Promise((resolveWait) => {
			let timer: NodeJS.Timeout;
			const finish = (): void => {
				clearTimeout(timer);
				this.listeners.get(processId)?.delete(listener);
				resolveWait();
			};
			const listener = (): void => finish();
			timer = setTimeout(finish, timeoutMs);
			const processListeners = this.listeners.get(processId) ?? new Set<() => void>();
			processListeners.add(listener);
			this.listeners.set(processId, processListeners);
		});
	}

	private async waitForState(processId: string, state: ProcessRecord["state"], timeoutMs: number): Promise<void> {
		const record = this.journal.processes[processId]!;
		const deadline = Date.now() + timeoutMs;
		while (record.state !== state && Date.now() < deadline) await this.waitForChange(processId, deadline - Date.now());
	}

	private activeProcess(): ProcessRecord | undefined {
		return Object.values(this.journal.processes).find((record) => record.state === "running" || record.state === "starting");
	}

	/** Atomically persists the command and process journal before the companion acknowledges work. */
	async save(): Promise<void> {
		this.saveTail = this.saveTail.catch(() => {}).then(async () => {
			const temporary = `${this.journalPath}.${process.pid}.tmp`;
			const handle = await open(temporary, "w");
			try {
				await handle.writeFile(JSON.stringify(this.journal), "utf8");
				await handle.sync();
			} finally {
				await handle.close();
			}
			await rename(temporary, this.journalPath);
		});
		return this.saveTail;
	}
}

function emptyBuffer(): TextBuffer {
	return { total: 0, head: "", tail: "", complete: "" };
}

function appendBuffer(buffer: TextBuffer, text: string): TextBuffer {
	if (text.length === 0) return buffer;
	const total = buffer.total + text.length;
	if (buffer.complete !== undefined && total <= MAX_COMPLETE_CHARS)
		return { total, head: "", tail: "", complete: buffer.complete + text };
	const previous = buffer.complete ?? buffer.tail;
	const head = buffer.complete === undefined ? buffer.head : buffer.complete.slice(0, HEAD_CHARS);
	return { total, head: head || text.slice(0, HEAD_CHARS), tail: `${previous}${text}`.slice(-TAIL_CHARS) };
}

function resultFor(record: ProcessRecord, stdoutOffset: number, stderrOffset: number): PcCommandResult {
	return {
		state: record.state === "starting" ? "unknown" : record.state,
		processId: record.processId,
		stdout: readBuffer(record.stdout, stdoutOffset),
		stderr: readBuffer(record.stderr, stderrOffset),
		...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }),
		stdoutOffset: record.stdout.total,
		stderrOffset: record.stderr.total,
		truncated: record.stdout.total > MAX_COMPLETE_CHARS || record.stderr.total > MAX_COMPLETE_CHARS,
	};
}

function readBuffer(buffer: TextBuffer, offset: number): string {
	if (buffer.complete !== undefined) return buffer.complete.slice(offset);
	const tailStart = buffer.total - buffer.tail.length;
	if (offset >= tailStart) return buffer.tail.slice(offset - tailStart);
	if (offset < buffer.head.length) {
		const head = buffer.head.slice(offset);
		if (buffer.head.length >= tailStart) return head + buffer.tail.slice(buffer.head.length - tailStart);
		return `${head}\n[${tailStart - buffer.head.length} characters omitted]\n${buffer.tail}`;
	}
	return `[${tailStart - offset} characters omitted]\n${buffer.tail}`;
}

function decodeJournal(value: unknown): Journal {
	if (!isRecord(value) || value.version !== JOURNAL_VERSION || !isRecord(value.commands) || !isRecord(value.processes))
		throw new Error("The PC companion journal is invalid or has an unsupported version.");
	return value as unknown as Journal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
	return isRecord(error) && error.code === "ENOENT";
}

function killProcessTree(pid: number): Promise<void> {
	const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
	return new Promise((resolveKill) => killer.once("close", () => resolveKill()));
}
