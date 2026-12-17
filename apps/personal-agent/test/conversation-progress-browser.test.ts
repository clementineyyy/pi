// Browser acceptance for persistent, collapsible task progress (GitHub issue #32).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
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

		await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=progress-conversation`);
		await browser.waitFor("document.querySelector('.assistant-progress') !== null");
		assert.match(await browser.evaluate<string>(`document.querySelector('.assistant-progress-steps')?.textContent ?? ''`), /Get-Date/u);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector('.assistant-progress')?.open ?? true`), false);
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
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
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

