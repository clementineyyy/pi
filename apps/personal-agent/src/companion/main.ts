// Connects a Windows PC process service to the cloud command protocol.

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { openPcProcessManager } from "./processes.ts";
import type { PcCommand, PcCommandResult } from "../server/pc-companion.ts";

if (process.platform !== "win32") throw new Error("The PC companion runs on Windows only.");

const cloudUrl = requiredEnvironment("AGENT_PC_COMPANION_URL");
const companionToken = requiredEnvironment("AGENT_PC_COMPANION_TOKEN");
const powerShellPath = requiredEnvironment("AGENT_PC_COMPANION_POWERSHELL_PATH");
const endpoint = new URL(cloudUrl);
if (endpoint.protocol !== "https:" && !isLoopback(endpoint.hostname))
	throw new Error("AGENT_PC_COMPANION_URL must use HTTPS outside localhost.");
const stateDirectory = process.env.AGENT_PC_COMPANION_STATE?.trim() || join(process.env.ProgramData || "C:\\ProgramData", "pi-personal-agent");
await mkdir(stateDirectory, { recursive: true });
const processManager = await openPcProcessManager(join(stateDirectory, "commands.json"), reportProcessUpdate, powerShellPath);
const shutdown = new AbortController();
const activeCommands = new Set<Promise<void>>();
process.once("SIGINT", () => shutdown.abort());
process.once("SIGTERM", () => shutdown.abort());

	try {
		while (!shutdown.signal.aborted) {
			await sendPendingResults();
			await processManager.retryPendingProcessUpdates();
			try {
				const response = await fetch(new URL("/api/companion/commands/next", endpoint), {
					headers: companionHeaders(),
					signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(25_000)]),
				});
				if (!response.ok) throw new Error(`Cloud command poll failed with HTTP ${response.status}.`);
				const command = readCommand(await response.json() as unknown);
				if (command) {
					const active = handleCommand(command);
					activeCommands.add(active);
					void active.finally(() => activeCommands.delete(active));
				}
			} catch (error) {
				if (shutdown.signal.aborted) break;
				console.error("PC companion connection failed:", errorText(error));
				await delay(2_000, shutdown.signal);
			}
	}
	} finally {
		await processManager.close();
		await Promise.allSettled([...activeCommands]);
}

async function handleCommand(command: PcCommand): Promise<void> {
	let result: PcCommandResult;
	try {
		result = await processManager.handle(command);
	} catch (error) {
		const message = errorText(error);
		console.error("PC command handling failed:", command.kind, command.commandId, message);
		result = {
			state: "unknown",
			...("processId" in command ? { processId: command.processId } : {}),
			stdout: "",
			stderr: message,
		};
	}
	try {
		await reportCommandResult(command.commandId, result);
	} catch (error) {
		console.error("PC command result delivery failed:", command.kind, command.commandId, errorText(error));
	}
}

async function sendPendingResults(): Promise<void> {
	for (const pending of processManager.pendingResults()) {
		try {
			await reportCommandResult(pending.commandId, pending.result);
		} catch {
			return;
		}
	}
}

async function reportCommandResult(commandId: string, result: PcCommandResult): Promise<void> {
	const response = await fetch(new URL(`/api/companion/commands/${encodeURIComponent(commandId)}/result`, endpoint), {
		method: "POST",
		headers: { ...companionHeaders(), "Content-Type": "application/json" },
		body: JSON.stringify(result),
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status !== 202 && response.status !== 200) throw new Error(`Cloud did not accept command result (${response.status}).`);
	await processManager.acknowledgeResult(commandId);
	await processManager.retryPendingProcessUpdates();
}

async function reportProcessUpdate(result: PcCommandResult): Promise<void> {
	if (!result.processId) return;
	const response = await fetch(new URL(`/api/companion/processes/${encodeURIComponent(result.processId)}`, endpoint), {
		method: "POST",
		headers: { ...companionHeaders(), "Content-Type": "application/json" },
		body: JSON.stringify(result),
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status !== 202) throw new Error(`Cloud did not accept process update (${response.status}).`);
}

function companionHeaders(): Record<string, string> {
	return { Authorization: `Bearer ${companionToken}`, Accept: "application/json" };
}

function readCommand(value: unknown): PcCommand | undefined {
	if (value === null) return undefined;
	if (!isRecord(value) || typeof value.commandId !== "string" || typeof value.kind !== "string")
		throw new Error("Cloud returned an invalid PC command.");
	if (value.kind === "execute" && typeof value.command === "string" && (value.cwd === undefined || typeof value.cwd === "string"))
		return { commandId: value.commandId, kind: "execute", command: value.command, ...(value.cwd === undefined ? {} : { cwd: value.cwd }) };
	if (
		value.kind === "wait" && typeof value.processId === "string" &&
		typeof value.stdoutOffset === "number" && Number.isSafeInteger(value.stdoutOffset) && value.stdoutOffset >= 0 &&
		typeof value.stderrOffset === "number" && Number.isSafeInteger(value.stderrOffset) && value.stderrOffset >= 0 &&
		typeof value.waitMs === "number" && Number.isSafeInteger(value.waitMs) && value.waitMs >= 0 && value.waitMs <= 30_000
	)
		return { commandId: value.commandId, kind: "wait", processId: value.processId, stdoutOffset: value.stdoutOffset, stderrOffset: value.stderrOffset, waitMs: value.waitMs };
	if (value.kind === "stdin" && typeof value.processId === "string" && typeof value.input === "string")
		return { commandId: value.commandId, kind: "stdin", processId: value.processId, input: value.input };
	if (value.kind === "terminate" && typeof value.processId === "string")
		return { commandId: value.commandId, kind: "terminate", processId: value.processId };
	throw new Error("Cloud returned a malformed PC command.");
}

function requiredEnvironment(name: string): string {
	const value = process.env[name]?.trim();
	if (!value) throw new Error(`Set ${name} before starting the PC companion.`);
	return value;
}

function isLoopback(hostname: string): boolean {
	return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]" || hostname === "::1";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();
	return new Promise((resolveDelay) => {
		const finish = (): void => {
			clearTimeout(timer);
			signal.removeEventListener("abort", finish);
			resolveDelay();
		};
		const timer = setTimeout(finish, milliseconds);
		signal.addEventListener("abort", finish, { once: true });
	});
}
