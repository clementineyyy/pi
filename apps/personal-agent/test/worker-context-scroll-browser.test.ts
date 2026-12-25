// Browser regression for independent desktop scrolling between main and worker contexts.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("desktop wheel scrolling stays in the hovered conversation panel", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	const longText = Array.from({ length: 80 }, (_, index) => `Worker detail line ${index + 1}. This result contains enough text to scroll independently in its context panel.`).join("\n\n");
	const worker = { id: "worker-task-scroll", conversationId: "worker-conversation-scroll", workerId: "worker-1", depth: 0, urgency: "normal", mode: "chat", request: "Inspect the long report.", conversationTitle: "Inspect the long report", state: "succeeded", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:24:00.000Z", summary: longText, sources: [], steps: [] };
	const messages = Array.from({ length: 18 }, (_, index) => ({ id: `main-scroll-${index}`, request: `Main request ${index}. ${"Please review the topic and explain the relevant findings. ".repeat(8)}`, response: `Main response ${index}. ${"This is the coordinator reply and it should scroll in the center pane. ".repeat(8)}`, createdAt: `2026-12-23T13:${String(10 + index).padStart(2, "0")}:00.000Z`, ...(index === 17 ? { taskId: worker.id } : {}) }));
	const messageTasks = messages.map((message) => ({ id: `overview-message-${message.id}`, conversationId: "coordinator-overview", mode: "chat", request: message.request, conversationTitle: "Main scroll test", state: "succeeded", createdAt: message.createdAt, updatedAt: message.createdAt, summary: message.response, sources: [], ...(message.taskId ? { coordinatedTaskId: message.taskId } : {}) }));
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, [...messageTasks, worker]);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, [
			{ conversationId: "coordinator-overview", sessionId: "coordinator-overview", title: "Main scroll test", preview: "Main", cwd: "", recency: messages.at(-1)!.createdAt, tasks: [] },
			{ conversationId: worker.conversationId, sessionId: worker.conversationId, title: worker.conversationTitle, preview: "Worker", cwd: "", recency: worker.updatedAt, tasks: [] },
		]);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: "Main scroll test", messages, tasks: [worker], summary: "" });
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
	browser = await startChromium(chromium!);
	await browser.setViewport(1896, 1040);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=coordinator-overview`);
	await browser.waitFor("document.querySelector('.open-coordinated-task') !== null");
	await browser.waitFor("document.querySelector('#conversation-scroll')?.scrollHeight > document.querySelector('#conversation-scroll')?.clientHeight");
	assert.ok(await browser.evaluate<number>("Math.abs(document.querySelector('#conversation-scroll').getBoundingClientRect().bottom - innerHeight)" ) <= 1, "the main scrollbar track must continue to the bottom of the page behind the composer");
	assert.equal(await browser.evaluate<boolean>("document.scrollingElement.scrollHeight <= document.scrollingElement.clientHeight"), true, "the initial main conversation must scroll inside its pane without expanding the page");
	await browser.click(".open-coordinated-task");
	await browser.waitFor("document.querySelector('#worker-context-content')?.scrollHeight > document.querySelector('#worker-context-content')?.clientHeight");
	assert.ok(await browser.evaluate<number>("Math.abs(document.querySelector('#worker-context-content').getBoundingClientRect().bottom - innerHeight)" ) <= 1, "the worker scrollbar track must continue to the bottom of the page behind its composer");
	const workerLayout = await browser.evaluate<{ readonly panelWidth: number; readonly headingWidth: number; readonly composerLeft: number; readonly composerRight: number; readonly panelLeft: number; readonly panelRight: number }>("(() => { const panel = document.querySelector('#worker-context-panel').getBoundingClientRect(); const heading = document.querySelector('.worker-context-heading').getBoundingClientRect(); const composer = document.querySelector('.worker-context-composer-dock .composer').getBoundingClientRect(); return { panelWidth: panel.width, headingWidth: heading.width, composerLeft: composer.left, composerRight: composer.right, panelLeft: panel.left, panelRight: panel.right }; })()");
	assert.ok(workerLayout.panelWidth >= 330, "the desktop worker panel must keep its minimum width");
	assert.ok(workerLayout.headingWidth >= 100, "the worker title must retain horizontal room beside its actions");
	assert.ok(workerLayout.composerLeft >= workerLayout.panelLeft && workerLayout.composerRight <= workerLayout.panelRight, "the worker composer must stay inside the panel");
	await browser.setViewport(817, 1040);
	await browser.waitFor("document.querySelector('#worker-context-panel').getBoundingClientRect().width >= 330");
	assert.ok(await browser.evaluate<number>("document.querySelector('.worker-context-heading').getBoundingClientRect().width") >= 100, "the worker title must remain readable at a narrow desktop width");
	assert.equal(await browser.evaluate<boolean>("(() => { const panel = document.querySelector('#worker-context-panel').getBoundingClientRect(); const composer = document.querySelector('.worker-context-composer-dock .composer').getBoundingClientRect(); return composer.left >= panel.left && composer.right <= panel.right; })()"), true, "the worker composer must remain inside the panel at a narrow desktop width");
	await browser.setViewport(1896, 1040);
	await browser.waitFor("document.querySelector('#conversation-scroll')?.scrollHeight > document.querySelector('#conversation-scroll')?.clientHeight");
	await browser.click("#close-worker-context");
	await browser.waitFor("document.querySelector('#worker-context-panel').hidden === true");
	await browser.evaluate("document.querySelector('#conversation-scroll').style.scrollBehavior = 'auto'; document.querySelector('#conversation-scroll').scrollTop = document.querySelector('#conversation-scroll').scrollHeight");
	const closedMainPoint = await browser.evaluate<{ readonly x: number; readonly y: number }>("(() => { const r = document.querySelector('#conversation-scroll').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
	assert.equal(await browser.evaluate<boolean>("document.scrollingElement.scrollHeight <= document.scrollingElement.clientHeight"), true, "the closed worker panel must not let main conversation content expand the page");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#conversation-scroll').scrollHeight > document.querySelector('#conversation-scroll').clientHeight"), true, "the closed worker panel must keep main conversation scrolling inside its pane");
	await browser.wheel(closedMainPoint.x, closedMainPoint.y, -640);
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollHeight - document.querySelector('#conversation-scroll').scrollTop - document.querySelector('#conversation-scroll').clientHeight > 48");
	await browser.waitFor("document.querySelector('#jump-to-conversation-bottom').hidden === false");
	assert.equal(await browser.evaluate<boolean>("(() => { const button = document.querySelector('#jump-to-conversation-bottom'); const rect = button.getBoundingClientRect(); return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight; })()"), true, "the main jump button must be visible while the worker panel is closed");
	await browser.click("#jump-to-conversation-bottom");
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollTop + document.querySelector('#conversation-scroll').clientHeight >= document.querySelector('#conversation-scroll').scrollHeight - 1");
	await browser.waitFor("document.querySelector('#jump-to-conversation-bottom').hidden === true");
	await browser.click(".open-coordinated-task");
	await browser.waitFor("document.querySelector('#worker-context-content')?.scrollHeight > document.querySelector('#worker-context-content')?.clientHeight");
	await browser.waitFor("document.querySelector('#conversation-scroll')?.scrollHeight > document.querySelector('#conversation-scroll')?.clientHeight");
	const initialWorkerWidth = await browser.evaluate<number>("Number(document.querySelector('#worker-context-resizer')?.getAttribute('aria-valuenow'))");
	const resizerPoint = await browser.evaluate<{ readonly x: number; readonly y: number }>("(() => { const r = document.querySelector('#worker-context-resizer').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 100 }; })() ");
	await browser.drag(resizerPoint.x, resizerPoint.y, resizerPoint.x - 100, resizerPoint.y);
	const draggedWorkerWidth = await browser.evaluate<number>("Number(document.querySelector('#worker-context-resizer')?.getAttribute('aria-valuenow'))");
	assert.ok(draggedWorkerWidth >= initialWorkerWidth + 95);
	assert.equal(await browser.evaluate<number>("Number(localStorage.getItem('pi.personal-agent.worker-context-width'))"), draggedWorkerWidth);
	await browser.evaluate("document.querySelector('#worker-context-resizer').focus(); document.querySelector('#worker-context-resizer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))");
	assert.equal(await browser.evaluate<number>("Number(document.querySelector('#worker-context-resizer')?.getAttribute('aria-valuenow'))"), draggedWorkerWidth - 12);
	assert.equal(await browser.evaluate<string>("getComputedStyle(document.body).position"), "fixed", "opening the worker context must lock the document to the viewport");
	assert.equal(await browser.evaluate<boolean>("document.scrollingElement.scrollHeight <= document.scrollingElement.clientHeight"), true, "the page must not expose blank document space below the desktop app");
	assert.equal(await browser.evaluate<boolean>("document.body.getBoundingClientRect().bottom <= window.innerHeight"), true, "the app body must end within the desktop viewport");
	await browser.wheel(100, 1038, 640);
	assert.equal(await browser.evaluate<number>("window.scrollY"), 0, "wheel input over the bottom edge must not move the whole page");
	await browser.waitFor("document.querySelector('#connection-status')?.textContent.includes('服务已连接') === true");
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollTop + document.querySelector('#conversation-scroll').clientHeight >= document.querySelector('#conversation-scroll').scrollHeight - 1");
	await browser.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
	await browser.evaluate("document.querySelector('#conversation-scroll').style.scrollBehavior = 'auto'; document.querySelector('#conversation-scroll').scrollTop = document.querySelector('#conversation-scroll').scrollHeight; document.querySelector('#worker-context-content').scrollTop = 0; document.scrollingElement.scrollTop = 0");
	const mainPoint = await browser.evaluate<{ readonly x: number; readonly y: number }>("(() => { const r = document.querySelector('#conversation-scroll').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
	await browser.wheel(mainPoint.x, mainPoint.y, -640);
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollHeight - document.querySelector('#conversation-scroll').scrollTop - document.querySelector('#conversation-scroll').clientHeight > 48");
	await browser.waitFor("document.querySelector('#jump-to-conversation-bottom').hidden === false");
	await browser.click("#jump-to-conversation-bottom");
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollTop + document.querySelector('#conversation-scroll').clientHeight >= document.querySelector('#conversation-scroll').scrollHeight - 1");
	await browser.waitFor("document.querySelector('#jump-to-conversation-bottom').hidden === true");
	await browser.evaluate("document.querySelector('#conversation-scroll').scrollTop = 0; document.querySelector('#worker-context-content').scrollTop = 0");
	await browser.wheel(mainPoint.x, mainPoint.y, 640);
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollTop > 0");
	assert.equal(await browser.evaluate<number>("document.querySelector('#worker-context-content').scrollTop"), 0);
	await browser.evaluate("document.querySelector('#conversation-scroll').scrollTop = 0; document.querySelector('#worker-context-content').scrollTop = 0");
	await browser.waitFor("document.querySelector('#conversation-scroll').scrollTop === 0 && document.querySelector('#worker-context-content').scrollTop === 0");
	const workerPoint = await browser.evaluate<{ readonly x: number; readonly y: number }>("(() => { const r = document.querySelector('#worker-context-content').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
	assert.equal(await browser.evaluate<boolean>(`document.elementFromPoint(${workerPoint.x}, ${workerPoint.y})?.closest('#worker-context-panel') !== null`), true);
	await browser.wheel(workerPoint.x, workerPoint.y, 640);
	await browser.waitFor("document.querySelector('#worker-context-content').scrollTop > 0");
	assert.ok(await browser.evaluate<number>("document.querySelector('#worker-context-content').scrollTop") >= 500, "a 640 px wheel event must move the worker context by at least 500 px");
	assert.equal(await browser.evaluate<number>("document.querySelector('#conversation-scroll').scrollTop"), 0);
	await browser.wheel(workerPoint.x, workerPoint.y, 20_000);
	await browser.waitFor("document.querySelector('#worker-context-content').scrollTop + document.querySelector('#worker-context-content').clientHeight >= document.querySelector('#worker-context-content').scrollHeight - 1");
	await browser.wheel(workerPoint.x, workerPoint.y, 640);
	assert.equal(await browser.evaluate<number>("window.scrollY"), 0, "wheel input past the worker panel's lower edge must not scroll the document");
	assert.equal(await browser.evaluate<boolean>("document.scrollingElement.scrollHeight <= document.scrollingElement.clientHeight"), true, "the expanded worker panel must not extend the page below the viewport");
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=coordinator-overview`);
	await browser.waitFor(`Number(document.querySelector('#worker-context-resizer')?.getAttribute('aria-valuenow')) === ${draggedWorkerWidth - 12}`);
	assert.equal(await browser.evaluate<string>("getComputedStyle(document.documentElement).getPropertyValue('--worker-context-width').trim()"), `${draggedWorkerWidth - 12}px`);
});

test("worker context has no assistant reply for a request cancelled by a related supplement", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	const conversationId = "related-worker-conversation";
	const tasks = [
		{ id: "related-first", conversationId, mode: "chat", request: "Review recent releases.", state: "failed", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:00:30.000Z", failure: "Cancelled because a related request was added.", sources: [], responseDiscarded: true },
		{ id: "related-latest", conversationId, mode: "chat", request: "Limit that review to the last month.", state: "succeeded", createdAt: "2026-12-21T00:02:00.000Z", updatedAt: "2026-12-21T00:03:00.000Z", summary: "The final one-month review.", sources: [] },
	];
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, [{ conversationId, sessionId: conversationId, preview: "Limit that review to the last month.", title: "Release review", cwd: "", recency: "2026-12-21T00:03:00.000Z", tasks: [] }]);
		if (request.method === "GET" && url.pathname === `/api/conversations/${conversationId}/events`) return writeEvent(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && (url.pathname === "/api/approvals" || url.pathname === "/api/clarifications")) return writeJson(response, []);
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=${conversationId}`);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('The final one-month review.') === true");
	const transcript = await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''");
	assert.match(transcript, /Review recent releases/u);
	assert.match(transcript, /Limit that review to the last month/u);
	assert.doesNotMatch(transcript, /The outdated broad review|这条消息没有完成|Cancelled because/u);
	assert.match(transcript, /The final one-month review/u);
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#conversation-content .message-assistant').length"), 1);
});

test("worker context renders partial assistant text while its task is still running", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	const conversationId = "streaming-worker-conversation";
	const tasks = [{ id: "streaming-worker-task", conversationId, mode: "chat", request: "Write a streamed answer.", state: "running", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:21:02.000Z", summary: "The worker is still writing this answer.", sources: [], steps: [] }];
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, [{ conversationId, sessionId: conversationId, title: "Streaming worker", preview: "Write a streamed answer.", cwd: "", recency: tasks[0]!.updatedAt, tasks: [] }]);
		if (request.method === "GET" && url.pathname === `/api/conversations/${conversationId}/events`) return writeEvent(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && (url.pathname === "/api/approvals" || url.pathname === "/api/clarifications")) return writeJson(response, []);
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=${conversationId}`);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('The worker is still writing this answer.') === true");
	assert.equal(await browser.evaluate<string>("document.querySelector('#conversation-content .assistant-answer.is-streaming')?.textContent?.trim()"), "The worker is still writing this answer.");
});

function writeEvent(response: import("node:http").ServerResponse, value: unknown): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`event: snapshot\ndata: ${JSON.stringify(value)}\n\n`);
}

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
