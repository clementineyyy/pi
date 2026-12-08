// Replays a terminal PC process update after a transient cloud ordering failure.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { openPcProcessManager } from "../src/companion/processes.ts";
import { PcCommandBroker, type PcCommandResult } from "../src/server/pc-companion.ts";

test("a rejected terminal update is replayed so the next PC command can start", { skip: process.platform !== "win32", timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-companion-update-retry-"));
	const broker = new PcCommandBroker();
	let terminalReports = 0;
	let resolveSecond = (): void => {};
	const secondDelivered = new Promise<void>((resolve) => { resolveSecond = resolve; });
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && url.pathname === "/api/companion/commands/next") {
			const command = await broker.next(100);
			if (command?.commandId === "second") resolveSecond();
			response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(command ?? null));
			return;
		}
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const result = JSON.parse(body) as PcCommandResult;
		const command = /^\/api\/companion\/commands\/([^/]+)\/result$/u.exec(url.pathname);
		if (request.method === "POST" && command) {
			const status = broker.report(command[1]!, result);
			if (command[1] === "first" && result.state === "running")
				void broker.dispatch({ commandId: "second", kind: "execute", command: "Get-Location" }, "conversation");
			response.writeHead(status === "accepted" ? 202 : status === "duplicate" ? 200 : 409).end();
			return;
		}
		const processUpdate = /^\/api\/companion\/processes\/([^/]+)$/u.exec(url.pathname);
		if (request.method === "POST" && processUpdate) {
			if (result.state === "exited") {
				terminalReports += 1;
				if (terminalReports === 1) {
					response.writeHead(404).end();
					return;
				}
			}
			response.writeHead(broker.updateProcess(processUpdate[1]!, result) === "accepted" ? 202 : 404).end();
			return;
		}
		response.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	const first = broker.dispatch({ commandId: "first", kind: "execute", command: "Start-Sleep -Seconds 3" }, "conversation");
	const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../src/companion/main.ts", import.meta.url))], {
		env: {
			...process.env,
			AGENT_PC_COMPANION_URL: `http://127.0.0.1:${address.port}`,
			AGENT_PC_COMPANION_TOKEN: "test-companion-token",
			AGENT_PC_COMPANION_POWERSHELL_PATH: execFileSync("where.exe", ["pwsh.exe"], { encoding: "utf8" }).trim().split(/\r?\n/u)[0]!,
			AGENT_PC_COMPANION_STATE: directory,
		},
		stdio: ["ignore", "ignore", "pipe"],
	});
	let childError = "";
	child.stderr.on("data", (chunk: Buffer) => { childError += chunk.toString(); });
	t.after(async () => {
		if (child.exitCode === null) {
			child.kill("SIGTERM");
			await new Promise<void>((resolve) => child.once("exit", () => resolve()));
		}
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	});
	const started = await first;
	assert.equal(started.state, "running", childError);
	let timeout: NodeJS.Timeout | undefined;
	try {
		await Promise.race([
			secondDelivered,
			new Promise<never>((_resolve, reject) => {
				timeout = setTimeout(() => reject(new Error(`Second command stayed blocked; terminal reports: ${terminalReports}. ${childError}`)), 8_000);
			}),
		]);
	} finally {
		if (timeout) clearTimeout(timeout);
	}
	assert.ok(terminalReports >= 2, "the terminal update should be retried after the first 404");
});

test("a terminal update rejected before restart is replayed from the process journal", { skip: process.platform !== "win32", timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-companion-update-restart-"));
	const path = join(directory, "commands.json");
	const broker = new PcCommandBroker();
	let signalRejected = (): void => {};
	const rejected = new Promise<void>((resolve) => { signalRejected = resolve; });
	const manager = await openPcProcessManager(path, (result) => {
		if (result.state === "exited") {
			signalRejected();
			throw new Error("Simulated HTTP 503");
		}
		if (result.processId) broker.updateProcess(result.processId, result);
	});
	let restarted: Awaited<ReturnType<typeof openPcProcessManager>> | undefined;
	t.after(async () => {
		await manager.close();
		await restarted?.close();
		await rm(directory, { recursive: true, force: true });
	});

	const first = broker.dispatch({ commandId: "restart-first", kind: "execute", command: "Start-Sleep -Seconds 2" }, "conversation");
	assert.equal((await broker.next(100))?.kind, "execute");
	const started = await manager.handle({ commandId: "restart-first", kind: "execute", command: "Start-Sleep -Seconds 2" });
	assert.equal(started.state, "running");
	assert.ok(started.processId);
	assert.equal(broker.report("restart-first", started), "accepted");
	await first;
	await manager.acknowledgeResult("restart-first");
	const completed = await manager.handle({
		commandId: "restart-wait",
		kind: "wait",
		processId: started.processId,
		stdoutOffset: started.stdoutOffset ?? 0,
		stderrOffset: started.stderrOffset ?? 0,
		waitMs: 5_000,
	});
	assert.equal(completed.state, "exited");
	await rejected;
	const second = broker.dispatch({ commandId: "restart-second", kind: "execute", command: "Get-Location" }, "conversation");
	assert.equal(await broker.next(100), undefined, "the cloud still blocks another execute before replay");

	await manager.close();
	restarted = await openPcProcessManager(path, (result) => {
		if (result.processId) broker.updateProcess(result.processId, result);
	});
	await restarted.retryPendingProcessUpdates();
	assert.deepEqual(await broker.next(100), { commandId: "restart-second", kind: "execute", command: "Get-Location" });
	broker.report("restart-second", { state: "exited", processId: "restart-second-process", stdout: "ok", stderr: "", exitCode: 0 });
	await second;
});

test("the companion reports an unknown result when command handling fails", { skip: process.platform !== "win32", timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-companion-command-error-"));
	const broker = new PcCommandBroker();
	let startDelivered = false;
	let resolveStartHandled = (): void => {};
	const startHandled = new Promise<void>((resolve) => { resolveStartHandled = resolve; });
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && url.pathname === "/api/companion/commands/next") {
			const command = await broker.next(100);
			if (command?.commandId === "start-before-error") startDelivered = true;
			if (!command && startDelivered) resolveStartHandled();
			response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(command ?? null));
			return;
		}
		const command = /^\/api\/companion\/commands\/([^/]+)\/result$/u.exec(url.pathname);
		if (request.method === "POST" && command) {
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			const result = JSON.parse(body) as PcCommandResult;
			const status = broker.report(command[1]!, result);
			response.writeHead(status === "accepted" ? 202 : status === "duplicate" ? 200 : 409).end();
			return;
		}
		response.writeHead(404).end();
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	const start = broker.dispatch({ commandId: "start-before-error", kind: "execute", command: "Start-Sleep -Seconds 30" }, "conversation");
	const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../src/companion/main.ts", import.meta.url))], {
		env: {
			...process.env,
			AGENT_PC_COMPANION_URL: `http://127.0.0.1:${address.port}`,
			AGENT_PC_COMPANION_TOKEN: "test-companion-token",
			AGENT_PC_COMPANION_POWERSHELL_PATH: execFileSync("where.exe", ["pwsh.exe"], { encoding: "utf8" }).trim().split(/\r?\n/u)[0]!,
			AGENT_PC_COMPANION_STATE: directory,
		},
		stdio: ["ignore", "ignore", "pipe"],
	});
	let childError = "";
	child.stderr.on("data", (chunk: Buffer) => { childError += chunk.toString(); });
	let watchdog: NodeJS.Timeout | undefined;
	t.after(async () => {
		if (watchdog) clearTimeout(watchdog);
		await mkdir(directory, { recursive: true });
		if (child.exitCode === null && child.signalCode === null) {
			child.kill("SIGTERM");
			await new Promise<void>((resolve) => child.once("exit", () => resolve()));
		}
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	});

	const timedOut = new Promise<never>((_resolve, reject) => {
		watchdog = setTimeout(() => reject(new Error(`Timed out waiting for the companion result. ${childError}`)), 15_000);
	});
	const started = await Promise.race([start, timedOut]);
	assert.equal(started.state, "running", childError);
	assert.ok(started.processId);
	await Promise.race([startHandled, timedOut]);

	await rm(directory, { recursive: true });
	const failedCommand = broker.dispatch({ commandId: "terminate-after-journal-removal", kind: "terminate", processId: started.processId }, "conversation");
	const failure = await Promise.race([failedCommand, timedOut]);
	assert.equal(failure.state, "unknown");
	assert.match(failure.stderr, /ENOENT/u);
	assert.match(childError, /PC command handling failed: terminate terminate-after-journal-removal/u);
});
