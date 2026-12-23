// Browser regression for preserving a direct main-conversation URL during startup.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("refreshing a main conversation does not show the new-chat welcome state", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let taskRequestStarted = false;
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
