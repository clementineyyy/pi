// Browser acceptance for persistent, collapsible task progress (GitHub issue #32).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test(
	"conversation progress stays compact, expands to steps, and returns after reconnect",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 },
	async (t) => {
		const fixture = await createBrowserFixture();
		await listen(fixture.server);
		let browser: ChromiumPage | undefined;
		t.after(async () => {
			await browser?.close();
			for (const response of fixture.eventStreams) response.end();
			await close(fixture.server);
		});

		const address = fixture.server.address() as AddressInfo;
		browser = await startChromium(chromium!);
		await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=progress-conversation`);
		await browser.waitFor("document.querySelector('.assistant-progress') !== null");
		await browser.evaluate(`document.querySelector('#task-request').value = 'Add one more detail'; document.querySelector('#task-request').dispatchEvent(new Event('input', { bubbles: true }));`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('#submit-task')?.disabled ?? true`), false, "the user can send another message while this conversation is running");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('#message-delivery') === null`), true, "the user does not choose steering or follow-up delivery");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.assistant-progress')?.open ?? true`), false);
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-progress-summary')?.textContent ?? ''`), /PowerShell/u);

		await browser.click(".assistant-progress summary");
		await browser.waitFor("document.querySelectorAll('.assistant-progress-step').length === 2");
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-progress-steps')?.textContent ?? ''`), /搜索网页/u);
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-progress-steps')?.textContent ?? ''`), /PowerShell/u);

		fixture.updateTask({
			...fixture.task(),
			steps: [
				{
					id: "search-call",
					summary: "搜索网页",
					state: "completed",
					updatedAt: "2026-12-08T00:00:02.000Z",
					capabilityUse: { packageName: "公开网页搜索", capabilityName: "网页搜索", operationName: "search" },
				},
			],
			updatedAt: "2026-12-08T00:00:02.000Z",
		});
		await browser.waitFor("document.querySelector('.assistant-answer .capability-use-status') !== null");
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-answer .capability-use-status')?.textContent ?? ''`), /公开网页搜索.*网页搜索.*search/u,
			"successful package usage appears while the task is still running and before the final answer exists");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.assistant-answer.is-streaming') !== null`), true);

		fixture.updateTask({
			...fixture.task(),
			steps: [
				{
					id: "search-call",
					summary: "搜索网页",
					state: "completed",
					updatedAt: "2026-12-08T00:00:02.000Z",
					capabilityUse: { packageName: "公开网页搜索", capabilityName: "网页搜索", operationName: "search" },
				},
				{ id: "powershell-call", summary: "运行 PowerShell：Get-Date", state: "completed", updatedAt: "2026-12-08T00:00:03.000Z" },
			],
			summary: "The weather should remain mild this week.",
			state: "succeeded",
			updatedAt: "2026-12-08T00:00:04.000Z",
		});
		await browser.waitFor("document.querySelector('.assistant-progress-summary')?.textContent.includes('已完成') === true");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.assistant-progress')?.open ?? false`), true);
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-answer .capability-use-status')?.textContent ?? ''`), /本次回答使用了.*公开网页搜索.*网页搜索.*search/u);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.capability-use-status')?.parentElement?.firstElementChild === document.querySelector('.capability-use-status')`), true, "the capability record should lead the final answer");

		fixture.updateTask({
			...fixture.task(),
			steps: fixture.task().steps?.map(({ capabilityUse: _capabilityUse, ...step }) => step),
			updatedAt: "2026-12-08T00:00:05.000Z",
		});
		await browser.waitFor("document.querySelector('.assistant-progress-summary')?.textContent.includes('已完成') === true");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.assistant-answer .capability-use-status') === null`), true, "tasks without a successful capability invocation should omit the record");
		fixture.updateTask({
			...fixture.task(),
			steps: fixture.task().steps?.map((step) => step.id === "search-call" ? {
				...step,
				capabilityUse: { packageName: "公开网页搜索", capabilityName: "网页搜索", operationName: "search" },
			} : step),
			updatedAt: "2026-12-08T00:00:06.000Z",
		});

		await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=progress-conversation`);
		await browser.waitFor("document.querySelector('.assistant-progress') !== null");
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-progress-steps')?.textContent ?? ''`), /Get-Date/u);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.assistant-progress')?.open ?? true`), false);
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-answer .capability-use-status')?.textContent ?? ''`), /本次回答使用了.*公开网页搜索.*网页搜索.*search/u,
			"a restored conversation should show capability usage when it first loads from the task API");
	},
);

test(
	"a legacy archived adapter call appears beside the answer after the real service restores it",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-usage-browser-"));
		const sessionDir = join(directory, "sessions");
		const conversationId = "legacy-capability-browser-conversation";
		const requestId = "legacy-capability-browser-request";
		const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId });
		archive.append({
			type: "submission.accepted",
			eventId: `submission:${requestId}`,
			requestId,
			mode: "chat",
			request: "Search for current information.",
			submittedAt: "2026-12-16T08:00:00.000Z",
		});
		archive.append({
			type: "task.checkpoint",
			eventId: `task-checkpoint:${requestId}:succeeded`,
			taskId: requestId,
			checkpoint: JSON.stringify({ state: "succeeded", entry: 10, answer: 20 }),
			createdAt: "2026-12-16T08:01:00.000Z",
		});
		archive.append({
			type: "submission.state",
			eventId: `submission-state:${requestId}:succeeded`,
			requestId,
			state: "succeeded",
			updatedAt: "2026-12-16T08:01:00.000Z",
		});
		archive.append({
			type: "submission.result",
			eventId: `submission-result:${requestId}`,
			requestId,
			summary: "Search completed.",
			sources: [],
			updatedAt: "2026-12-16T08:01:00.000Z",
		});
		archive.recordExecutionStep(requestId, {
			id: "tool:legacy-direct-adapter-call",
			summary: "搜索网页",
			state: "completed",
			updatedAt: "2026-12-16T08:00:40.000Z",
		});
		archive.appendMigratedMessage({
			type: "migration.message",
			eventId: "legacy-direct-adapter-call-message",
			sourceEntryId: "11",
			messageIndex: 0,
			message: {
				role: "assistant",
				content: [{ type: "toolCall", id: "legacy-direct-adapter-call", name: "public_web_search", arguments: { query: "current information" } }],
				api: "openai-completions",
				provider: "personal-agent",
				model: "legacy-test-model",
				usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: Date.parse("2026-12-16T08:00:10.000Z"),
			},
		});
		archive.appendMigratedMessage({
			type: "migration.message",
			eventId: "legacy-direct-adapter-result",
			sourceEntryId: "12",
			messageIndex: 0,
			message: {
				role: "toolResult",
				toolCallId: "legacy-direct-adapter-call",
				toolName: "public_web_search",
				content: [{ type: "text", text: "Search results returned." }],
				isError: false,
				timestamp: Date.parse("2026-12-16T08:00:40.000Z"),
			},
		});

		const model = createServer((_request, response) => response.writeHead(404).end());
		await listen(model);
		const modelAddress = model.address() as AddressInfo;
		const service = await startPersonalAgentServer({
			env: {
				AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
				AGENT_MODEL_ID: "legacy-capability-browser-test-model",
				AGENT_MODEL_API_KEY: "legacy-capability-browser-test-key",
				AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
				AGENT_SESSION_ARCHIVE_DIR: sessionDir,
			},
			staticAssets: {
				"index.html": await readPublicAsset("index.html"),
				"app.js": await readPublicAsset("app.js"),
				"style.css": await readPublicAsset("style.css"),
				"markdown-it.min.js": await readFile(new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url), "utf8"),
			},
		});
		let browser: ChromiumPage | undefined;
		t.after(async () => {
			await browser?.close();
			await service.close();
			await close(model);
			await rm(directory, { recursive: true, force: true });
		});

		browser = await startChromium(chromium!);
		await browser.navigate(`http://${service.host}:${service.port}/?conversation=${conversationId}`);
		await browser.waitFor("document.querySelector('.assistant-answer .capability-use-status') !== null");
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-answer .capability-use-status')?.textContent ?? ''`),
			/本次回答使用了.*公开网页搜索.*网页搜索.*search/u);
	},
);

type BrowserFixture = {
	readonly server: Server;
	readonly eventStreams: Set<ServerResponse>;
	task(): ResearchTask;
	updateTask(task: ResearchTask): void;
};

async function createBrowserFixture(): Promise<BrowserFixture> {
	const eventStreams = new Set<ServerResponse>();
	let task: ResearchTask = {
		id: "progress-request",
		conversationId: "progress-conversation",
		mode: "chat",
		request: "Find a value and check it on my PC.",
		state: "running",
		createdAt: "2026-12-08T00:00:00.000Z",
		updatedAt: "2026-12-08T00:00:01.000Z",
		sources: [],
		steps: [
			{ id: "search-call", summary: "搜索网页", state: "completed", updatedAt: "2026-12-08T00:00:00.500Z" },
			{ id: "powershell-call", summary: "运行 PowerShell：Get-Date", state: "running", updatedAt: "2026-12-08T00:00:01.000Z" },
		],
	};
	const server = createServer(async (request, response) => {
		const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
		if (request.method === "GET" && (pathname === "/" || pathname === "/index.html"))
			return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && pathname === "/api/tasks") return writeJson(response, [task]);
		if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/proactive-tasks/events") return sendEventStream(response, "snapshot", []);
		if (request.method === "GET" && pathname === "/api/conversations/progress-conversation/events") {
			eventStreams.add(response);
			response.once("close", () => eventStreams.delete(response));
			return sendEventStream(response, "snapshot", [task]);
		}
		response.writeHead(404).end();
	});
	return {
		server,
		eventStreams,
		task: () => task,
		updateTask: (next) => {
			task = next;
			for (const stream of eventStreams) stream.write(`event: task\ndata: ${JSON.stringify(task)}\n\n`);
		},
	};
}

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = fileName === "markdown-it.min.js"
		? await readFile(new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url), "utf8")
		: await readPublicAsset(fileName);
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

async function readPublicAsset(fileName: "index.html" | "app.js" | "style.css"): Promise<string> {
	return readFile(new URL(`../public/${fileName}`, import.meta.url), "utf8");
}

function sendEventStream(response: ServerResponse, event: string, data: unknown): void {
	response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function writeJson(response: ServerResponse, value: unknown, status = 200): void {
	response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	response.end(JSON.stringify(value));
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

