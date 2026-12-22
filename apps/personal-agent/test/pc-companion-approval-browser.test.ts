// Browser regression coverage for PC command approvals after JSONL conversation recovery (issue #9).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

// Regression for issue #9: approval IDs must use the public conversation ID after recovery remaps Durable IDs.
test(
	"the PC UI renders an approval for a recovered conversation",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-approval-browser-"));
		const sessionDir = join(directory, "sessions");
		const conversationId = "14";
		const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId });
		archive.append({
			type: "submission.accepted",
			eventId: "submission:approval-recovery-request",
			requestId: "approval-recovery-request",
			mode: "chat",
			request: "Inspect the PC after restarting the cloud process.",
			submittedAt: new Date().toISOString(),
		});
		archive.append({
			type: "submission.state",
			eventId: "submission-state:approval-recovery-request:running",
			requestId: "approval-recovery-request",
			state: "running",
			updatedAt: new Date().toISOString(),
		});
		archive.append({
			type: "task.checkpoint",
			eventId: "task-checkpoint:approval-recovery-request:running",
			taskId: "approval-recovery-request",
			checkpoint: JSON.stringify({ state: "running", entry: 3 }),
			createdAt: new Date().toISOString(),
		});

		const model = createApprovalModel();
		await listen(model);
		const modelAddress = model.address() as AddressInfo;
		const assets = {
			"index.html": (await readFile(new URL("../public/index.html", import.meta.url), "utf8"))
				.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, ""),
			"app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
			"markdown-it.min.js": await readFile(new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url), "utf8"),
			"style.css": await readFile(new URL("../public/style.css", import.meta.url), "utf8"),
		};
		const service = await startPersonalAgentServer({
			env: {
				AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
				AGENT_MODEL_ID: "approval-browser-test-model",
				AGENT_MODEL_API_KEY: "approval-browser-test-key",
				AGENT_PC_COMPANION_TOKEN: "approval-browser-test-companion-token",
				AGENT_PERMISSION_MODE: "approval",
				AGENT_SESSION_ARCHIVE_DIR: sessionDir,
			},
			staticAssets: assets,
		});
		let browser: ChromiumPage | undefined;
		t.after(async () => {
			await browser?.close();
			await service.close();
			await close(model);
			await rm(directory, { recursive: true, force: true });
		});

		const origin = `http://${service.host}:${service.port}`;
		browser = await startChromium(chromium!);
		await browser.navigate(`${origin}/?conversation=${encodeURIComponent(conversationId)}`);
		const approval = await waitFor(async () => {
			const approvals = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly { readonly command: string; readonly conversationId: string }[];
			return approvals.find((item) => item.command.startsWith("Get-Process | Select-Object"));
		});
		assert.equal(approval.conversationId, conversationId, "approval API should return the public conversation id");
		await browser.waitFor("document.querySelector('.command-approval') !== null");
		const visible = await browser.evaluate<boolean>(`document.querySelector(".command-approval")?.textContent.includes("Get-Process | Select-Object") ?? false`);
		assert.equal(visible, true, `pending approval belongs to conversation ${approval.conversationId}, while the page is on ${conversationId}`);
	},
);

function createApprovalModel(): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		for await (const _chunk of request) {}
		response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
		writeChunk(response, { delta: { role: "assistant" }, finish_reason: null });
		writeChunk(response, {
			delta: {
				tool_calls: [{
					index: 0,
					id: "approval-browser-command",
					type: "function",
					function: {
						name: "powershell",
						arguments: JSON.stringify({ command: "Get-Process | Select-Object -First 10 | Format-Table Id, ProcessName, MainWindowTitle -AutoSize" }),
					},
				}],
			},
			finish_reason: null,
		});
		writeChunk(response, { delta: {}, finish_reason: "tool_calls" });
		response.end("data: [DONE]\n\n");
	});
}

function writeChunk(response: ServerResponse, choice: object): void {
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-approval-browser-test",
		object: "chat.completion.chunk",
		created: 1,
		model: "approval-browser-test-model",
		choices: [{ index: 0, ...choice }],
	})}\n\n`);
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for the pending PC approval.");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}
