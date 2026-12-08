// Windows PowerShell 7 process behavior for the PC companion (issue #18).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openPcProcessManager } from "../src/companion/processes.ts";

test("PowerShell captures stdout, stderr, and a nonzero exit code", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-process-result-"));
	const manager = await openPcProcessManager(join(directory, "commands.json"), () => {});
	t.after(async () => { await manager.close(); await rm(directory, { recursive: true, force: true }); });

	const started = await manager.handle({
		commandId: "powershell-result-1",
		kind: "execute",
		command: "Write-Output 'pc-out'; [Console]::Error.WriteLine('pc-err'); exit 7",
	});
	assert.ok(started.processId);
	const result = await waitUntilExited(manager, started, "powershell-result-wait");
	assert.match(result.stdout, /pc-out/u);
	assert.match(result.stderr, /pc-err/u);
	assert.equal(result.exitCode, 7);
	assert.ok(result.processId);
	assert.ok(manager.pendingResults().some((pending) => pending.commandId === "powershell-result-1"));
	await manager.acknowledgeResult("powershell-result-1");
	assert.equal(manager.pendingResults().length, 0);
});

test("process input and follow-up reads return only unseen output", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-process-input-"));
	const manager = await openPcProcessManager(join(directory, "commands.json"), () => {});
	t.after(async () => { await manager.close(); await rm(directory, { recursive: true, force: true }); });

	const started = await manager.handle({
		commandId: "powershell-input-1",
		kind: "execute",
		command: "[Console]::Out.WriteLine('ready'); $line = [Console]::In.ReadLine(); [Console]::Out.WriteLine(\"received:$line\")",
	});
	assert.equal(started.state, "running");
	assert.ok(started.processId);
	assert.match(started.stdout, /ready/u);
	const written = await manager.handle({ commandId: "powershell-input-2", kind: "stdin", processId: started.processId, input: "hello\n" });
	assert.equal(written.state, "running");
	const completed = await waitUntilExited(manager, written, "powershell-input-wait");
	assert.equal(completed.state, "exited");
	assert.match(completed.stdout, /received:hello/u);
	assert.doesNotMatch(completed.stdout, /ready/u);
});

test("process termination returns its final state", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-process-kill-"));
	const manager = await openPcProcessManager(join(directory, "commands.json"), () => {});
	t.after(async () => { await manager.close(); await rm(directory, { recursive: true, force: true }); });

	const started = await manager.handle({ commandId: "powershell-kill-1", kind: "execute", command: "Start-Sleep -Seconds 30" });
	assert.equal(started.state, "running");
	assert.ok(started.processId);
	const stopped = await manager.handle({ commandId: "powershell-kill-2", kind: "terminate", processId: started.processId });
	assert.equal(stopped.state, "exited");
});

test("a failed process start releases the next PowerShell command", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-process-start-failure-"));
	const manager = await openPcProcessManager(join(directory, "commands.json"), () => {});
	t.after(async () => { await manager.close(); await rm(directory, { recursive: true, force: true }); });

	const failed = await manager.handle({ commandId: "powershell-start-failure", kind: "execute", command: "Get-Location\0" });
	assert.equal(failed.state, "not_started");
	const next = await manager.handle({ commandId: "powershell-after-start-failure", kind: "execute", command: "Get-Location" });
	const completed = await waitUntilExited(manager, next, "powershell-after-start-failure-wait");
	assert.equal(completed.state, "exited");
	assert.equal(completed.exitCode, 0);
});

test("the configured PowerShell executable is used and its launch error is returned", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-pc-process-configured-executable-"));
	const executable = join(directory, "missing-pwsh.exe");
	const failedManager = await openPcProcessManager(join(directory, "failed-commands.json"), () => {}, executable);
	const availableExecutable = execFileSync("where.exe", ["pwsh.exe"], { encoding: "utf8" }).trim().split(/\r?\n/u)[0]!;
	const successfulManager = await openPcProcessManager(join(directory, "successful-commands.json"), () => {}, availableExecutable);
	t.after(async () => {
		await failedManager.close();
		await successfulManager.close();
		await rm(directory, { recursive: true, force: true });
	});

	const failed = await failedManager.handle({ commandId: "powershell-configured-executable-missing", kind: "execute", command: "Get-Location" });
	assert.equal(failed.state, "not_started");
	assert.ok(failed.stderr.includes(executable), failed.stderr);

	const started = await successfulManager.handle({ commandId: "powershell-configured-executable-existing", kind: "execute", command: "Get-Location" });
	const completed = await waitUntilExited(successfulManager, started, "powershell-configured-executable-existing-wait");
	assert.equal(completed.state, "exited");
	assert.equal(completed.exitCode, 0);
});

async function waitUntilExited(manager: Awaited<ReturnType<typeof openPcProcessManager>>, initial: {
	readonly state: "running" | "exited" | "not_started" | "unknown";
	readonly processId?: string;
	readonly stdout: string;
	readonly stderr: string;
	readonly stdoutOffset?: number;
	readonly stderrOffset?: number;
	readonly exitCode?: number;
}, prefix: string) {
	let result = initial;
	let stdout = initial.stdout;
	let stderr = initial.stderr;
	let attempt = 0;
	while (result.state === "running" && attempt < 10) {
		result = await manager.handle({
			commandId: `${prefix}-${attempt}`,
			kind: "wait",
			processId: initial.processId!,
			stdoutOffset: result.stdoutOffset ?? 0,
			stderrOffset: result.stderrOffset ?? 0,
			waitMs: 5_000,
		});
		await manager.acknowledgeResult(`${prefix}-${attempt}`);
		stdout += result.stdout;
		stderr += result.stderr;
		attempt++;
	}
	await manager.save();
	return { ...result, stdout, stderr };
}
