// Browser acceptance for worker hierarchy navigation and the coordinator overview (issue #39).

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("the worker task tree switches views and opens child context from the overview", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let postedWorkerSubmission: { readonly conversationId: string; readonly request: string } | undefined;
	const tasks = [
		{ id: "root", conversationId: "root-conversation", mode: "chat", request: "Prepare the combined report", workerName: "综合报告负责人", state: "succeeded", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:02:00.000Z", summary: "Combined report", sources: [{ title: "Market report", url: "https://example.com/market-report", snippet: "Current figures" }], steps: [{ id: "search", summary: "Search public sources", state: "completed", updatedAt: "2026-12-21T00:01:00.000Z", capabilityUse: { packageName: "公开网页搜索", capabilityName: "网页搜索", operationName: "搜索来源" } }], workerId: "worker-1", depth: 0, urgency: "normal" },
		{ id: "root-followup", conversationId: "root-conversation", mode: "chat", request: "Add the latest market figures", conversationTitle: "综合报告负责人", workerName: "综合报告负责人", state: "succeeded", createdAt: "2026-12-21T00:03:00.000Z", updatedAt: "2026-12-21T00:04:00.000Z", summary: "Latest market figures added", sources: [], workerId: "worker-1", depth: 0, urgency: "normal" },
		{ id: "child", conversationId: "child-conversation", mode: "chat", request: "Check the first system", workerName: "系统核验", state: "succeeded", createdAt: "2026-12-21T00:01:00.000Z", updatedAt: "2026-12-21T00:01:30.000Z", summary: "First system checked", sources: [], workerId: "worker-2", parentTaskId: "root", depth: 1, urgency: "normal" },
		{ id: "research", conversationId: "research-conversation", mode: "chat", request: "Collect examples for the report", workerName: "案例收集", state: "succeeded", createdAt: "2026-12-21T00:00:30.000Z", updatedAt: "2026-12-21T00:01:45.000Z", summary: "Examples collected", sources: [], workerId: "worker-1", depth: 0, urgency: "normal" },
		{ id: "overview-message", conversationId: "coordinator-overview", mode: "chat", request: "Compare both systems", state: "succeeded", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:02:00.000Z", summary: "The combined result is ready.", sources: [], coordinatedTaskId: "root" },
	];
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, ["coordinator-overview", "root-conversation", "child-conversation", "research-conversation"].map((conversationId) => ({ conversationId, sessionId: conversationId, preview: "Task", title: conversationId, cwd: "", recency: "2026-12-21T00:02:00.000Z", tasks: [] })));
		if (request.method === "GET" && url.pathname === "/api/conversations/coordinator-overview/events") return writeEvent(response, tasks);
		if (request.method === "GET" && url.pathname.endsWith("/events")) return writeEvent(response, tasks.filter((task) => task.conversationId === url.pathname.split("/")[3]));
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/clarifications") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: "任务总览", messages: [{ id: "message", request: "Compare both systems", response: "The combined result is ready.", createdAt: "2026-12-21T00:00:00.000Z", taskId: "root" }], tasks, summary: "The combined result is ready.", onboarding: { agentName: "Cooky", userName: "小明", languages: ["中文为主"], greeting: "你好，小明。我是 Cooky。" } });
		if (request.method === "POST" && url.pathname === "/api/tasks") {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const submission = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { readonly conversationId: string; readonly request: string; readonly mode: string };
			postedWorkerSubmission = { conversationId: submission.conversationId, request: submission.request };
			return writeJson(response, { id: "worker-followup-new", conversationId: submission.conversationId, mode: submission.mode, request: submission.request, workerName: "综合报告负责人", state: "queued", createdAt: "2026-12-21T00:05:00.000Z", updatedAt: "2026-12-21T00:05:00.000Z", summary: "" });
		}
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	const origin = `http://127.0.0.1:${address.port}/?conversation=coordinator-overview`;
	browser = await startChromium(chromium!);
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('#task-list .task-tree-item') !== null");
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('The combined result is ready.') === true");
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /The combined result is ready/u);
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /你好，小明。我是 Cooky。/u);
	const overview = await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''");
	assert.match(overview, /The combined result is ready/u);
	await browser.click(".open-coordinated-task");
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "coordinator-overview");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden === false"), true);
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('The combined result is ready.') === true");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden === true"), true);
	await browser.click("#task-tree-workers");
	const grouped = await browser.evaluate<string>("document.querySelector('#task-list')?.textContent ?? ''");
	assert.match(grouped, /综合报告负责人/u);
	assert.match(grouped, /系统核验/u);
	assert.match(grouped, /案例收集/u);
	assert.doesNotMatch(grouped, /worker-1|worker-2/u);
	assert.doesNotMatch(grouped, /Compare both systems/u);
	assert.equal(await browser.evaluate<number>("[...document.querySelectorAll('#task-list .task-tree-item')].filter((button) => button.title === 'root-conversation').length"), 1);
	// #39: worker titles open a separate context without replacing the main conversation.
	await browser.click("#worker-menu-trigger");
	const workerMenu = await browser.evaluate<string>("document.querySelector('#worker-menu-popup')?.textContent ?? ''");
	assert.match(workerMenu, /综合报告负责人/u);
	assert.match(workerMenu, /Worker 对话 · 2/u);
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#worker-menu-popup [data-worker-context-task-id]').length"), 2);
	assert.doesNotMatch(workerMenu, /Check the first system/u);
	await browser.click("#worker-menu-popup [data-worker-context-task-id='root-followup']");
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "coordinator-overview");
	await browser.waitFor("document.querySelector('#worker-context-panel')?.hidden === false");
	const workerContext = await browser.evaluate<string>("document.querySelector('#worker-context-content')?.textContent ?? ''");
	assert.match(workerContext, /Prepare the combined report/u);
	assert.match(workerContext, /Latest market figures added/u);
	assert.match(workerContext, /Check the first system/u);
	assert.match(workerContext, /公开网页搜索/u);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-content .assistant-progress') !== null"), true);
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-content .message-sources a[href=' + JSON.stringify('https://example.com/market-report') + ']') !== null"), true);
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#worker-context-content .message-assistant .message-time').length"), 2);
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#worker-context-content .message-assistant .message-copy-button').length"), 2);
	const workerAssistantMarkup = await browser.evaluate<string>("JSON.stringify([...document.querySelectorAll('#worker-context-content .message-assistant')].map((row) => row.outerHTML))");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-task-form') !== null && document.querySelector('#worker-task-request') !== null"), true);
	await browser.evaluate("const input = document.querySelector('#worker-task-request'); input.value = 'Continue the combined report'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#worker-task-form').requestSubmit()");
	await browser.waitFor("document.querySelector('#worker-task-request')?.value === ''");
	assert.deepEqual(postedWorkerSubmission, { conversationId: "root-conversation", request: "Continue the combined report" });
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "coordinator-overview");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden === false"), true);
	assert.match(await browser.evaluate<string>("document.querySelector('#worker-context-content')?.textContent ?? ''"), /Continue the combined report/u);
	assert.equal(await browser.evaluate<string>("document.querySelector('#open-worker-conversation')?.getAttribute('aria-label') ?? ''"), "打开独立对话");
	await browser.click("#open-worker-conversation");
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "root-conversation");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden ?? false"), true);
	await browser.click("#worker-menu-trigger");
	const subagentMenu = await browser.evaluate<string>("document.querySelector('#worker-menu-popup')?.textContent ?? ''");
	assert.equal(await browser.evaluate<string>("document.querySelector('#worker-menu-trigger')?.getAttribute('aria-label') ?? ''"), "Subagent 任务");
	assert.match(subagentMenu, /Subagent 任务 · 1/u);
	assert.match(subagentMenu, /Check the first system/u);
	assert.match(subagentMenu, /已完成/u);
	assert.doesNotMatch(subagentMenu, /Worker 对话 ·|综合报告负责人/u);
	await browser.waitFor("document.querySelector('#conversation-content .message-assistant .message-sources a') !== null");
	assert.equal(await browser.evaluate<string>("JSON.stringify([...document.querySelectorAll('#conversation-content .message-assistant')].map((row) => row.outerHTML))"), workerAssistantMarkup);
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('The combined result is ready.') === true");
	await browser.click("#worker-menu-trigger");
	await browser.click("#worker-menu-popup [data-worker-context-task-id='root-followup']");
	await browser.waitFor("document.querySelector('#worker-context-panel')?.hidden === false");
	await browser.click("#worker-context-content [data-worker-context-task-id='child']");
	const subagentContext = await browser.evaluate<string>("document.querySelector('#worker-context-content')?.textContent ?? ''");
	assert.match(subagentContext, /Prepare the combined report/u);
	assert.match(subagentContext, /First system checked/u);
	await browser.click(".worker-context-parent");
	await browser.click("#task-tree-flat");
	const flatItems = await browser.evaluate<number>("document.querySelectorAll('#task-list .task-tree-item').length");
	assert.equal(flatItems, 4);
	await browser.evaluate("[...document.querySelectorAll('#task-list .task-tree-item')].find((button) => button.title === 'child-conversation').click()");
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "child-conversation");
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('First system checked') === true");
	await browser.click(".brand");
	assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), "coordinator-overview");
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('The combined result is ready.') === true");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#worker-context-panel')?.hidden ?? true"), true);
});

test("the first main conversation visit completes and restores onboarding", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let onboarding: { readonly agentName: string; readonly userName: string; readonly languages: readonly string[]; readonly greeting: string } | undefined;
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && (url.pathname === "/api/approvals" || url.pathname === "/api/clarifications")) return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") return writeJson(response, { conversationId: "coordinator-overview", title: "主对话", messages: [], tasks: [], summary: "", ...(onboarding ? { onboarding } : {}) });
		if (request.method === "POST" && url.pathname === "/api/coordinator/conversations") return writeJson(response, { conversationId: "main-conversation-fresh", title: "主对话", messages: [], tasks: [], summary: "" });
		if (request.method === "GET" && url.pathname === "/api/conversations/coordinator-overview/events") return writeEvent(response, []);
		if (request.method === "POST" && url.pathname === "/api/coordinator/onboarding") {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(Buffer.from(chunk));
			const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { readonly agentName: string; readonly userName: string; readonly languages: readonly string[] };
			onboarding = { ...input, greeting: `好，以后我叫 ${input.agentName}，称呼你为 ${input.userName}。语言偏好 ${input.languages.join("、")}` };
			return writeJson(response, onboarding);
		}
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	const origin = `http://127.0.0.1:${address.port}/?conversation=coordinator-overview`;
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('.first-run-onboarding') !== null");
	await browser.click("#new-chat");
	await browser.waitFor("document.querySelector('#welcome-state') !== null");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#welcome-state') !== null"), true);
	await browser.click(".brand");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#welcome-state') === null && document.querySelector('.first-run-onboarding') !== null"), true);
	assert.match(await browser.evaluate<string>("document.querySelector('.first-run-onboarding')?.textContent ?? ''"), /怎么称呼自己/u);
	assert.equal(await browser.evaluate<string>("getComputedStyle(document.querySelector('.onboarding-primary')).backgroundColor"), "rgb(217, 79, 154)");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.onboarding-custom-input').hidden"), true);
	await browser.evaluate("[...document.querySelectorAll('.onboarding-choice')].find((choice) => choice.textContent.trim() === '其他').click()");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.onboarding-custom-input').hidden"), false);
	await browser.focus(".onboarding-custom-input");
	await browser.waitFor("document.activeElement === document.querySelector('.onboarding-custom-input')");
	assert.equal(await browser.evaluate<string>("getComputedStyle(document.querySelector('.onboarding-custom-input')).borderColor"), "rgb(238, 181, 208)");
	await browser.click(".onboarding-options .onboarding-choice");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.onboarding-custom-input').hidden"), true);
	await browser.click(".onboarding-actions .onboarding-primary");
	await browser.click(".onboarding-actions .onboarding-primary");
	await browser.click(".onboarding-actions .onboarding-primary");
	await browser.waitFor("document.querySelector('.coordinator-greeting')?.textContent.includes('好，以后我叫 Cooky') === true");
	await browser.navigate(origin);
	await browser.waitFor("document.querySelector('.coordinator-greeting')?.textContent.includes('好，以后我叫 Cooky') === true");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('.first-run-onboarding') === null"), true);
});

test("worker context hides a reply superseded by a related main-conversation follow-up", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	const conversationId = "related-worker-conversation";
	const tasks = [
		{ id: "related-first", conversationId, mode: "chat", request: "Review recent releases.", state: "succeeded", createdAt: "2026-12-21T00:00:00.000Z", updatedAt: "2026-12-21T00:01:00.000Z", summary: "The outdated broad review.", sources: [], responseSuperseded: true },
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
	assert.doesNotMatch(transcript, /The outdated broad review/u);
	assert.match(transcript, /The final one-month review/u);
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#conversation-content .message-assistant').length"), 1);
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
