// Verifies a newly routed worker appears as soon as its coordinator reply is shown.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("a worker is immediately available when its coordinator reply is shown", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let workerAvailable = false;
	let taskListReads = 0;
	const worker = { id: "routed-worker", conversationId: "task-routed-worker", mode: "chat", request: "Limit the research to the last month.", conversationTitle: "国内 Personal Agent 调研", workerName: "行业调研", state: "succeeded", createdAt: "2026-12-25T00:00:10.000Z", updatedAt: "2026-12-25T00:01:00.000Z", summary: "The latest worker turn completed.", sources: [], workerId: "worker-1", depth: 0, urgency: "normal" };
	const discardedWorkerTurn = { ...worker, id: "discarded-worker-turn", request: "Research recent personal agents.", state: "failed", failure: "aborted", responseDiscarded: true, createdAt: "2026-12-25T00:00:00.000Z", updatedAt: worker.updatedAt, summary: undefined };
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") { taskListReads++; return writeJson(response, workerAvailable ? [discardedWorkerTurn, worker] : []); }
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, workerAvailable ? [{ conversationId: "coordinator-overview", title: "国内 Personal Agent 调研" }, { conversationId: worker.conversationId, title: worker.conversationTitle }] : [{ conversationId: "coordinator-overview", title: "主对话" }]);
		if (request.method === "GET" && url.pathname === "/api/conversations/coordinator-overview/events") return writeEvent(response, []);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: workerAvailable ? "国内 Personal Agent 调研" : "主对话", messages: workerAvailable ? [{ id: "request-1", request: "Research recent personal agents, limited to the last month.", response: "好的，我会将调研范围限定为近一个月。", createdAt: worker.createdAt, taskId: worker.id }] : [], tasks: workerAvailable ? [discardedWorkerTurn, worker] : [], summary: "" });
		if (request.method === "GET" && (url.pathname === "/api/proactive-tasks" || url.pathname === "/api/approvals" || url.pathname === "/api/clarifications")) return writeJson(response, []);
		if (request.method === "POST" && url.pathname === "/api/tasks") {
			for await (const _chunk of request) { /* Consume the submitted message. */ }
			response.writeHead(202, { "Content-Type": "text/event-stream; charset=utf-8" });
			workerAvailable = true;
			response.write(`event: delta\ndata: ${JSON.stringify({ text: "好的，我来帮你调研近期国内 personal agent 的发展现状。" })}\n\n`);
			response.end(`event: result\ndata: ${JSON.stringify({ id: "overview-message-request-1", conversationId: "coordinator-overview", mode: "chat", request: "Research recent personal agents, limited to the last month.", state: "succeeded", createdAt: worker.createdAt, updatedAt: worker.updatedAt, summary: "好的，我会将调研范围限定为近一个月。", sources: [], coordinatedTaskId: worker.id })}\n\n`);
			return;
		}
		if (request.method === "GET" && url.pathname === `/api/conversations/${worker.conversationId}/events`) return writeEvent(response, [worker]);
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=coordinator-overview`);
	await browser.waitFor("document.documentElement?.classList.contains('is-loading-initial-main-conversation') === false");
	await browser.evaluate("const input = document.querySelector('#task-request'); input.value = 'Research recent personal agents.'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#task-form').requestSubmit()");
	await browser.waitFor("document.querySelector('.open-coordinated-task') !== null");
	assert.ok(taskListReads >= 2, "the app should reload worker tasks when the coordinator reply arrives");
	await browser.waitFor("document.querySelector('#task-list')?.textContent.includes('国内 Personal Agent 调研') === true");
	assert.match(await browser.evaluate<string>("document.querySelector('#task-list')?.textContent ?? ''"), /国内 Personal Agent 调研/u, "the sidebar should contain the worker before the task context button is available");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.coordinator-overview-summary') !== null"), false, "the main conversation should not show a task overview summary");
	await browser.click("#worker-menu-trigger");
	await browser.waitFor("document.querySelectorAll('#worker-menu-popup [data-worker-context-task-id]').length === 1");
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#worker-menu-popup [data-worker-context-task-id]').length"), 1, "the worker menu should contain one row for the shared worker conversation");
	assert.equal(await browser.evaluate<string>("document.querySelector('#worker-menu-popup [data-worker-context-task-id]')?.getAttribute('data-worker-context-task-id') ?? ''"), "routed-worker", "the menu should select the later turn from this worker conversation");
	assert.match(await browser.evaluate<string>("document.querySelector('#worker-menu-popup')?.textContent ?? ''"), /已完成/u, "equal update times should show the later successful worker turn");
	assert.doesNotMatch(await browser.evaluate<string>("document.querySelector('#worker-menu-popup')?.textContent ?? ''"), /失败/u, "a discarded earlier turn should not label the worker conversation as failed");
	await browser.click(".open-coordinated-task");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden === false"), true);
	assert.match(await browser.evaluate<string>("document.querySelector('#worker-context-title')?.textContent ?? ''"), /国内 Personal Agent 调研/u);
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

function writeEvent(response: ServerResponse, value: unknown): void {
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
