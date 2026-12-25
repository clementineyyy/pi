// Browser regression for preserving a direct main-conversation URL during startup.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("main conversations preserve refresh state and stream replies after immediate submission", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let taskRequestStarted = false;
	let createdConversationCount = 0;
	let signalFirstDelta: (() => void) | undefined;
	let releaseSecondDelta: (() => void) | undefined;
	let releaseTaskResult: (() => void) | undefined;
	const firstDeltaSent = new Promise<void>((resolve) => { signalFirstDelta = resolve; });
	const secondDeltaGate = new Promise<void>((resolve) => { releaseSecondDelta = resolve; });
	const taskResultGate = new Promise<void>((resolve) => { releaseTaskResult = resolve; });
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/pi-logo.jpg") return sendAsset(response, "pi-logo.jpg", "image/jpeg");
		if (request.method === "GET" && url.pathname === "/api/tasks") {
			taskRequestStarted = true;
			await new Promise((resolve) => setTimeout(resolve, 700));
			return writeJson(response, []);
		}
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, [{ conversationId: "coordinator-overview", title: "A saved main conversation", recency: "2026-12-23T13:21:00.000Z" }]);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: "A saved main conversation", messages: [{ id: "saved-greeting", request: "Existing greeting", response: "Existing main-conversation reply", createdAt: "2026-12-23T13:21:00.000Z" }], tasks: [], summary: "" });
		if (request.method === "POST" && url.pathname === "/api/coordinator/conversations") {
			createdConversationCount++;
			return writeJson(response, { conversationId: "main-conversation-fresh", title: "主对话", messages: [], tasks: [], summary: "" });
		}
		if (request.method === "POST" && url.pathname === "/api/tasks") {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const submission = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { readonly conversationId: string; readonly requestId: string; readonly request: string };
			taskRequestStarted = true;
			response.writeHead(202, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
			response.write(`event: delta\ndata: ${JSON.stringify({ text: "Cooky " })}\n\n`);
			signalFirstDelta?.();
			await secondDeltaGate;
			response.write(`event: delta\ndata: ${JSON.stringify({ text: "Cooky is streaming" })}\n\n`);
			await taskResultGate;
			response.end(`event: result\ndata: ${JSON.stringify({ id: `overview-message-${submission.requestId}`, conversationId: submission.conversationId, mode: "chat", request: submission.request, state: "succeeded", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:21:00.000Z", summary: "Cooky is streaming" })}\n\n`);
			return;
		}
		if (request.method === "GET" && url.pathname.endsWith("/events")) {
			response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
			return;
		}
		if (request.method === "GET" && ["/api/proactive-tasks", "/api/approvals", "/api/clarifications"].includes(url.pathname)) return writeJson(response, []);
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=coordinator-overview`);
	await browser.waitFor("document.readyState === 'complete'");
	await browser.waitFor("window.location.search.includes('conversation=coordinator-overview')");
	await browser.waitFor("document.querySelector('#conversation-content') !== null");
	await new Promise<void>((resolve) => {
		const timer = setInterval(() => {
			if (taskRequestStarted) { clearInterval(timer); resolve(); }
		}, 5);
	});
	await browser.evaluate("new Promise((resolve) => setTimeout(resolve, 80))");
	assert.equal(await browser.evaluate<boolean>("getComputedStyle(document.querySelector('#conversation-content')).visibility === 'hidden'"), true);
	await browser.waitFor("document.querySelector('#conversation-content').innerText.includes('Existing main-conversation reply')", 5_000);
	await browser.waitFor("document.querySelector('.assistant-avatar img')?.complete && document.querySelector('.assistant-avatar img')?.naturalWidth > 0");
	await browser.click("#new-chat");
	await browser.waitFor("document.querySelector('#welcome-state') !== null");
	assert.equal(createdConversationCount, 0, "starting a blank chat must not persist a main conversation");
	assert.equal(await browser.evaluate<boolean>("[...document.querySelectorAll('#task-list .history-item')].some((item) => item.textContent.includes('main-conversation-fresh'))"), false);
	await browser.evaluate("const input = document.querySelector('#task-request'); input.value = 'First message'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#task-form').requestSubmit()");
	await new Promise<void>((resolve) => {
		const timer = setInterval(() => {
			if (taskRequestStarted) { clearInterval(timer); resolve(); }
		}, 5);
	});
	await firstDeltaSent;
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#conversation-content')?.textContent.includes('First message') === true"), true, "the user's message must appear before the coordinator response finishes");
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#conversation-content')?.textContent.includes('Cooky') === true"), true, "the first streamed response chunk should be visible");
	releaseSecondDelta?.();
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('Cooky is streaming') === true");
	releaseTaskResult?.();
	await browser.waitFor("document.querySelector('#conversation-content .message-assistant .assistant-answer:not(.is-streaming)') !== null");
	assert.equal(createdConversationCount, 1, "the first sent message should create and persist its main conversation");
});

async function sendAsset(response: import("node:http").ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css" | "pi-logo.jpg", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), fileName === "pi-logo.jpg" ? undefined : "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.toString().replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

function writeJson(response: import("node:http").ServerResponse, value: unknown): void {
	response.writeHead(200, { "Content-Type": "application/json" });
	response.end(JSON.stringify(value));
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
