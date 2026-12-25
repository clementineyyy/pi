// Browser regression for deleting the selected main conversation without creating a replacement.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("deleting the selected main conversation does not create another conversation", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let conversations = [
		{ conversationId: "coordinator-overview", sessionId: "coordinator-overview", title: "主对话", preview: "主对话", cwd: "", recency: "2026-12-23T00:00:00.000Z", tasks: [] },
		{ conversationId: "task-worker-delete-test", sessionId: "task-worker-delete-test", title: "主对话派生的 Worker", preview: "Worker", cwd: "", recency: "2026-12-23T00:01:00.000Z", tasks: [] },
	];
	let tasks = [{ id: "worker-delete-test", conversationId: "task-worker-delete-test", mode: "chat", request: "Inspect the main conversation task.", conversationTitle: "主对话派生的 Worker", state: "succeeded", createdAt: "2026-12-23T00:01:00.000Z", updatedAt: "2026-12-23T00:01:00.000Z", summary: "Worker result", sources: [], workerId: "worker-1", depth: 0, urgency: "normal" }];
	let createdCount = 0;
	let deletedMainConversationCount = 0;
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, conversations);
		if (request.method === "GET" && url.pathname === "/api/conversations/coordinator-overview/events") return writeEvent(response, []);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: "主对话", messages: [], tasks: [], summary: "", onboarding: { agentName: "Cooky", userName: "小明", languages: ["中文"], greeting: "你好。" } });
		if (request.method === "GET" && ["/api/proactive-tasks", "/api/approvals", "/api/clarifications"].includes(url.pathname)) return writeJson(response, []);
		if (request.method === "DELETE" && url.pathname === "/api/conversations/coordinator-overview") {
			deletedMainConversationCount++;
			conversations = [];
			tasks = [];
			return writeJson(response, { deleted: true });
		}
		if (request.method === "POST" && url.pathname === "/api/coordinator/conversations") {
			createdCount++;
			return writeJson(response, { conversationId: "main-conversation-new", title: "主对话", messages: [], tasks: [], summary: "" });
		}
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=coordinator-overview`);
	await browser.waitFor(`[...document.querySelectorAll("#task-list .history-item")].some((item) => item.textContent.trim() === "主对话")`);
	await browser.evaluate(`window.__sidebarHistoryErrors = []; new MutationObserver(() => { if (document.querySelector('#task-list .history-error')) window.__sidebarHistoryErrors.push(document.querySelector('#task-list .history-error').textContent); }).observe(document.querySelector('#task-list'), { childList: true, subtree: true });`);
	await browser.evaluate(`[...document.querySelectorAll("#task-list .history-item-row")].find((row) => row.querySelector(".history-item")?.textContent.trim() === "主对话").querySelector(".proactive-task-menu-trigger").click()`);
	await browser.click(".conversation-menu-popup .conversation-menu-item:nth-of-type(2)");
	await browser.waitFor("new URL(location.href).searchParams.has('conversation') === false");
	assert.equal(deletedMainConversationCount, 1);
	await browser.waitFor("!document.querySelector('#task-list')?.textContent.includes('主对话派生的 Worker')");
	await browser.waitFor("document.querySelector('#task-list .history-empty') !== null");
	assert.deepEqual(await browser.evaluate<string[]>("window.__sidebarHistoryErrors"), [], "deleting the last conversations must not show a transient sidebar load error");
	assert.equal(createdCount, 0);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#task-list')?.textContent.includes('主对话') ?? false"), false);
	conversations = [
		{ conversationId: "coordinator-overview", sessionId: "coordinator-overview", title: "主对话", preview: "主对话", cwd: "", recency: "2026-12-23T00:00:00.000Z", tasks: [] },
		{ conversationId: "task-worker-delete-test", sessionId: "task-worker-delete-test", title: "主对话派生的 Worker", preview: "Worker", cwd: "", recency: "2026-12-23T00:01:00.000Z", tasks: [] },
	];
	tasks = [{ id: "worker-delete-test", conversationId: "task-worker-delete-test", mode: "chat", request: "Inspect the main conversation task.", conversationTitle: "主对话派生的 Worker", state: "succeeded", createdAt: "2026-12-23T00:01:00.000Z", updatedAt: "2026-12-23T00:01:00.000Z", summary: "Worker result", sources: [], workerId: "worker-1", depth: 0, urgency: "normal" }];
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=task-worker-delete-test`);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('Inspect the main conversation task.') === true");
	await browser.waitFor(`[...document.querySelectorAll("#task-list .history-item")].some((item) => item.textContent.trim() === "主对话派生的 Worker")`);
	await browser.evaluate(`[...document.querySelectorAll("#task-list .history-item-row")].find((row) => row.querySelector(".history-item")?.textContent.trim() === "主对话派生的 Worker").querySelector(".proactive-task-menu-trigger").click()`);
	await browser.click(".conversation-menu-popup .conversation-menu-item:nth-of-type(2)");
	await browser.waitFor("new URL(location.href).searchParams.has('conversation') === false");
	await browser.waitFor("!document.querySelector('#task-list')?.textContent.includes('主对话派生的 Worker')");
	assert.equal(createdCount, 0);
});

async function sendAsset(response: import("node:http").ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

function writeJson(response: import("node:http").ServerResponse, value: unknown): void {
	response.writeHead(200, { "Content-Type": "application/json" });
	response.end(JSON.stringify(value));
}

function writeEvent(response: import("node:http").ServerResponse, value: unknown): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`event: snapshot\ndata: ${JSON.stringify(value)}\n\n`);
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
