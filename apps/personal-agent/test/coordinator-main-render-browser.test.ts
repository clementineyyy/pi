// Browser regression for stable task-context links and isolated worker output in the main conversation.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("main replies keep task-context links and never render worker transcripts", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	const message = { id: "overview-message-main-request", conversationId: "coordinator-overview", mode: "chat", request: "Research personal agents.", conversationTitle: "Research personal agents", state: "succeeded", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:21:00.000Z", summary: "Here is the coordinator acknowledgement.", sources: [], coordinatedTaskId: "worker-task-1" };
	const worker = { id: "worker-task-1", conversationId: "worker-conversation-1", workerId: "worker-1", depth: 0, urgency: "normal", mode: "chat", request: "Research personal agents.", conversationTitle: "Research personal agents", state: "succeeded", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:24:00.000Z", summary: "Worker-only final report content.", sources: [], steps: [] };
	const cancelledWorker = { ...worker, id: "worker-task-cancelled", conversationId: "worker-conversation-cancelled", workerName: "行业调研员", state: "cancelled", updatedAt: "2026-12-23T13:26:00.000Z", summary: undefined };
	const overviewMessage = { id: "main-request", request: message.request, response: message.summary, createdAt: message.createdAt, taskId: worker.id };
	const completionMessage = { id: "completion-worker-task-1", kind: "task_completion", request: "", response: "主对话中的完成通知结果。", createdAt: worker.updatedAt, taskId: worker.id, completionNotice: { workerName: "Personal agent 调研", state: "succeeded", taskId: worker.id } };
	const cancelledRequest = { id: "overview-message-cancel-request", conversationId: "coordinator-overview", mode: "chat", request: "Stop the current research.", conversationTitle: "Research personal agents", state: "succeeded", createdAt: "2026-12-23T13:25:00.000Z", updatedAt: "2026-12-23T13:25:00.000Z", summary: "好的，我先停止这项调研。", sources: [], coordinatedTaskId: cancelledWorker.id };
	const cancelledCompletion = { id: "completion-worker-task-cancelled", kind: "task_completion", request: "", response: "任务已由你手动终止。还有什么需要我继续做的吗？", createdAt: "2026-12-23T13:26:00.000Z", taskId: cancelledWorker.id, completionNotice: { workerName: "行业调研员", state: "cancelled", taskId: cancelledWorker.id } };
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, [message, worker, cancelledRequest, cancelledWorker]);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, [
			{ conversationId: "coordinator-overview", sessionId: "coordinator-overview", title: "Research personal agents", preview: "Main", cwd: "", recency: message.createdAt, tasks: [] },
			{ conversationId: worker.conversationId, sessionId: worker.conversationId, title: worker.conversationTitle, preview: "Worker", cwd: "", recency: worker.updatedAt, tasks: [] },
		]);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: "Research personal agents", messages: [overviewMessage, completionMessage, cancelledRequest, cancelledCompletion], tasks: [worker, cancelledWorker], summary: "" });
		if (request.method === "GET" && url.pathname === "/api/conversations/coordinator-overview/events") {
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
	const origin = `http://127.0.0.1:${address.port}/?conversation=coordinator-overview`;
	browser = await startChromium(chromium!);
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('Here is the coordinator acknowledgement.') === true");
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /“Personal agent 调研”已完成。/u);
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /主对话中的完成通知结果。/u);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.open-coordinated-task') !== null"), true);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.coordinator-completion-notice .open-coordinated-task')?.textContent === '打开任务上下文'"), true);
	assert.equal(await browser.evaluate<string>("document.querySelector('.coordinator-completion-notice')?.textContent ?? ''"), "✓“Personal agent 调研”已完成。打开任务上下文");
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#conversation-content .message-user').length"), 2, "completion notices should not render empty user messages");
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /“行业调研员”已取消。/u);
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /任务已由你手动终止。还有什么需要我继续做的吗？/u);
	assert.equal(await browser.evaluate<boolean>(`(() => { const rows = [...document.querySelectorAll('#conversation-content .message-row')]; const request = rows.findIndex((row) => row.textContent?.includes('Stop the current research.')); const notice = rows.findIndex((row) => row.textContent?.includes('“行业调研员”已取消。')); return request >= 0 && notice > request; })()`), true, "the cancellation response should render below its user's request");
	await browser.click("#worker-menu-trigger");
	await browser.waitFor("document.querySelector('#worker-menu-popup')?.textContent.includes('已取消') === true");
	assert.match(await browser.evaluate<string>("document.querySelector('#worker-menu-popup')?.textContent ?? ''"), /已取消/u);
	assert.doesNotMatch(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /Worker-only final report content/u);
	await browser.click(".open-coordinated-task");
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "coordinator-overview");
	assert.equal(await browser.evaluate<string>("document.querySelector('#worker-context-title')?.textContent ?? ''"), worker.conversationTitle);
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('Here is the coordinator acknowledgement.') === true");
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /主对话中的完成通知结果。/u);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden === true"), true);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.open-coordinated-task') !== null"), true);
	assert.doesNotMatch(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /Worker-only final report content/u);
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

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
