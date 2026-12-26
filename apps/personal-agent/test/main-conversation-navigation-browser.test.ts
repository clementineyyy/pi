// Browser regression for switching to an existing main conversation without showing the new-chat welcome screen.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("opening an existing main conversation never flashes the new-chat welcome screen", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let releaseOverview: (() => void) | undefined;
	let overviewStarted: (() => void) | undefined;
	const overviewRequestStarted = new Promise<void>((resolve) => { overviewStarted = resolve; });
	const worker = { id: "worker-task", conversationId: "worker-conversation", workerId: "worker-1", depth: 0, urgency: "normal", mode: "chat", request: "Existing worker request", conversationTitle: "Existing worker", state: "succeeded", createdAt: "2026-12-25T13:00:00.000Z", updatedAt: "2026-12-25T13:01:00.000Z", summary: "Existing worker result", sources: [], steps: [] };
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, [worker]);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, [
			{ conversationId: "main-conversation-existing", title: "Existing main conversation", preview: "Main", cwd: "", recency: worker.createdAt, tasks: [] },
			{ conversationId: worker.conversationId, title: worker.conversationTitle, preview: "Worker", cwd: "", recency: worker.updatedAt, tasks: [] },
		]);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") {
			overviewStarted?.();
			await new Promise<void>((resolve) => { releaseOverview = resolve; });
			return writeJson(response, { conversationId: "main-conversation-existing", title: "Existing main conversation", messages: [{ id: "saved-main-message", request: "Existing main request", response: "Existing main reply", createdAt: worker.createdAt }], tasks: [], summary: "" });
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
	t.after(async () => { releaseOverview?.(); await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=${worker.conversationId}`);
	await browser.waitFor("document.querySelector('#task-list')?.textContent.includes('Existing main conversation') === true");
	await browser.evaluate("[...document.querySelectorAll('#task-list .history-item')].find((item) => item.textContent.includes('Existing main conversation'))?.click()");
	await overviewRequestStarted;
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#welcome-state') !== null"), false, "the existing main conversation should not render the new-chat welcome screen while its messages load");
	releaseOverview?.();
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('Existing main reply') === true");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#welcome-state') !== null"), false);
});

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

function writeJson(response: ServerResponse, value: unknown): void {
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
