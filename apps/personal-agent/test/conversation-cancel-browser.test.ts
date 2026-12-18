// Browser coverage for visible conversation cancellation and menu event handling.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ResearchTask } from "../src/shared/contracts.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test(
	"stopping a running conversation shows feedback and closes a portaled history menu without errors",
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
		await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=cancel-conversation`);
		await browser.waitFor("typeof window.markdownit === 'function'");
		assert.deepEqual(await browser.evaluate<string[]>(`(() => {
			const html = window.markdownit({ html: false }).render("| A | B |\\n| --- | --- |\\n| one | two |\\n\\n1. Parent\\n   - Child\\n\\n<script>unsafe</script>");
			return [String(html.includes("<table>")), String(html.includes("<ol>")), String(html.includes("<ul>")), String(html.includes("&lt;script&gt;"))];
		})()`), ["true", "true", "true", "true"]);
		await browser.waitFor("document.querySelector('.cancel-task-button') !== null");
		assert.equal(await browser.evaluate<number>(`document.querySelectorAll('.message-copy-button').length`), 2);
		assert.equal(await browser.evaluate<boolean>(`(() => {
			const body = document.querySelector('.message-assistant .message-body');
			return body.lastElementChild?.classList.contains('message-footer') === true
				&& body.lastElementChild.querySelector('.message-time')?.nextElementSibling?.classList.contains('message-copy-button') === true;
		})()`), true);
		await browser.evaluate(`
			window.__copiedMessage = "";
			Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (value) => { window.__copiedMessage = value; } } });
		`);
		await browser.click(".message-user .message-copy-button");
		await browser.waitFor("window.__copiedMessage === 'A request that is still running.'");
		await browser.waitFor("document.querySelector('.history-item-menu .proactive-task-menu-trigger') !== null");
		await browser.evaluate(`
			window.__cancelUiErrors = [];
			window.addEventListener("error", (event) => window.__cancelUiErrors.push(event.message));
			window.__cancelRequestSeen = false;
			const originalFetch = window.fetch.bind(window);
			window.fetch = (input, init) => {
				if (String(input).includes("/cancel")) window.__cancelRequestSeen = true;
				return originalFetch(input, init);
			};
		`);
		assert.equal(await browser.evaluate(`(() => {
			const trigger = document.querySelector(".history-item-menu .proactive-task-menu-trigger");
			trigger.click();
			return trigger.getAttribute("aria-expanded");
		})()`), "true");
		await browser.waitFor("document.querySelector('.conversation-menu-item img')?.naturalWidth === 200");
		await browser.waitFor("document.querySelector('.conversation-menu-item img[src=\"/edit.svg\"]')?.naturalWidth > 0");
		await browser.click(".cancel-task-button");
		await browser.waitFor("window.__cancelRequestSeen === true");
		assert.equal(await browser.evaluate<string>(`document.querySelector('.cancel-task-button')?.textContent ?? ''`), "正在停止…");
		assert.deepEqual(await browser.evaluate<readonly string[]>("window.__cancelUiErrors"), []);
		await browser.waitFor("document.querySelector('.cancel-task-button') === null", 5_000);
	},
);

async function createBrowserFixture(): Promise<{ readonly server: Server; readonly eventStreams: Set<ServerResponse> }> {
	const eventStreams = new Set<ServerResponse>();
	let task: ResearchTask = {
		id: "cancel-request",
		conversationId: "cancel-conversation",
		mode: "chat",
		request: "A request that is still running.",
		state: "running",
		createdAt: "2026-12-07T00:00:00.000Z",
		updatedAt: "2026-12-07T00:00:01.000Z",
		sources: [],
	};
	const server = createServer(async (request, response) => {
		const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
		if (request.method === "GET" && (pathname === "/" || pathname === "/index.html"))
			return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && pathname === "/delete.svg") return sendAsset(response, "delete.svg", "image/svg+xml");
		if (request.method === "GET" && pathname === "/edit.svg") return sendAsset(response, "edit.svg", "image/svg+xml");
		if (request.method === "GET" && pathname === "/api/tasks") return writeJson(response, [task]);
		if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/proactive-tasks/events") return sendEventStream(response, "snapshot", []);
		if (request.method === "GET" && pathname === "/api/conversations/cancel-conversation/events") {
			eventStreams.add(response);
			response.once("close", () => eventStreams.delete(response));
			return sendEventStream(response, "snapshot", [task]);
		}
		if (request.method === "POST" && pathname === "/api/conversations/cancel-conversation/cancel") {
			await new Promise((resolve) => setTimeout(resolve, 500));
			task = { ...task, state: "failed", failure: "Cancelled by the user.", updatedAt: new Date().toISOString() };
			for (const stream of eventStreams) stream.write(`event: task\ndata: ${JSON.stringify(task)}\n\n`);
			return writeJson(response, { cancelled: true }, 202);
		}
		response.writeHead(404).end();
	});
	return { server, eventStreams };
}

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css" | "delete.svg" | "edit.svg", contentType: string): Promise<void> {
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
