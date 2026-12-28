// Browser regression for navigating immediately when the first message starts a new main conversation.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("submitting the first message navigates away from the new-chat welcome screen immediately", { skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 }, async (t) => {
	let releaseCreation: (() => void) | undefined;
	let releaseTaskSubmission: (() => void) | undefined;
	let signalCreationStarted: (() => void) | undefined;
	let signalTaskSubmissionStarted: (() => void) | undefined;
	let conversationCreated = false;
	let unknownOverviewRequested = false;
	const creationStarted = new Promise<void>((resolve) => { signalCreationStarted = resolve; });
	const taskSubmissionStarted = new Promise<void>((resolve) => { signalTaskSubmissionStarted = resolve; });
	let conversationId = "";
	let conversations = [{ conversationId: "coordinator-overview", title: "主对话", recency: "2026-12-26T00:00:00.000Z" }];
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/conversations") return writeJson(response, conversations);
		if (request.method === "GET" && url.pathname === "/api/coordinator/overview") {
			const requestedId = url.searchParams.get("conversationId");
			if (requestedId && requestedId !== "coordinator-overview" && !conversationCreated) {
				unknownOverviewRequested = true;
				return writeJson(response, { error: "Conversation not found." }, 404);
			}
			return writeJson(response, { conversationId: requestedId ?? "coordinator-overview", title: "主对话", messages: [], tasks: [], summary: "" });
		}
		if (request.method === "GET" && url.pathname === "/api/conversations/coordinator-overview/events") {
			response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
			return;
		}
		if (request.method === "POST" && url.pathname === "/api/coordinator/conversations") {
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			const creation = JSON.parse(body) as { readonly conversationId: string };
			conversationId = creation.conversationId;
			signalCreationStarted?.();
			await new Promise<void>((resolve) => { releaseCreation = resolve; });
			conversationCreated = true;
			conversations.push({ conversationId: creation.conversationId, title: "新对话", recency: "2026-12-26T00:00:00.000Z" });
			return writeJson(response, { conversationId: creation.conversationId, title: "新对话", messages: [], tasks: [], summary: "" });
		}
		if (request.method === "DELETE" && url.pathname === "/api/conversations/coordinator-overview") {
			conversations = [];
			return writeJson(response, { deleted: true });
		}
		if (request.method === "POST" && url.pathname === "/api/tasks") {
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			const submission = JSON.parse(body) as { readonly requestId: string; readonly request: string; readonly conversationId: string };
			signalTaskSubmissionStarted?.();
			await new Promise<void>((resolve) => { releaseTaskSubmission = resolve; });
			response.writeHead(202, { "Content-Type": "text/event-stream; charset=utf-8" });
			response.end(`event: result\ndata: ${JSON.stringify({ id: `overview-message-${submission.requestId}`, conversationId: submission.conversationId, mode: "chat", request: submission.request, state: "succeeded", createdAt: "2026-12-26T00:00:00.000Z", updatedAt: "2026-12-26T00:00:00.000Z", summary: "Message received.", sources: [] })}\n\n`);
			return;
		}
		if (request.method === "GET" && url.pathname.endsWith("/events")) {
			response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
			const eventConversationId = url.pathname.slice("/api/conversations/".length, -"/events".length);
			if (eventConversationId.startsWith("main-conversation-")) response.write("event: snapshot\ndata: []\n\n");
			return;
		}
		if (request.method === "GET" && ["/api/proactive-tasks", "/api/approvals", "/api/clarifications"].includes(url.pathname)) return writeJson(response, []);
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { releaseCreation?.(); releaseTaskSubmission?.(); await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=coordinator-overview`);
	await browser.waitFor(`[...document.querySelectorAll("#task-list .history-item-row")].some((row) => row.querySelector(".history-item")?.textContent.trim() === "主对话")`);
	await browser.evaluate(`[...document.querySelectorAll("#task-list .history-item-row")].find((row) => row.querySelector(".history-item")?.textContent.trim() === "主对话").querySelector(".proactive-task-menu-trigger").click()`);
	await browser.click(".conversation-menu-popup .conversation-menu-item:nth-of-type(2)");
	await browser.waitFor("new URL(location.href).searchParams.has('conversation') === false && document.querySelector('#welcome-state') !== null");
	await browser.evaluate("window.__welcomeVisibilitySamples = []; const sample = () => { window.__welcomeVisibilitySamples.push(document.querySelector('#welcome-state') !== null); if (window.__welcomeVisibilitySamples.length < 90) requestAnimationFrame(sample); }; requestAnimationFrame(sample); const input = document.querySelector('#task-request'); input.value = 'Start a new conversation.'; input.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#task-form').requestSubmit()");
	await creationStarted;
	await new Promise<void>((resolve) => setTimeout(resolve, 100));
	conversationId = await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation') ?? ''");
	assert.match(conversationId, /^main-conversation-/u, "the URL should switch to the new main conversation without waiting for the create request response");
	assert.equal(unknownOverviewRequested, false, "task refresh must not load an overview before its new conversation has been created");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#welcome-state') === null"), true, "the new-chat welcome screen should disappear as soon as the first message is submitted");
	assert.equal(await browser.evaluate<boolean>("window.__welcomeVisibilitySamples.every((visible) => !visible)"), true, "the welcome screen must not reappear on any animation frame while the new conversation request is pending");
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /Start a new conversation\./u);
	releaseCreation?.();
	await taskSubmissionStarted;
	await browser.click("#refresh-tasks");
	await new Promise<void>((resolve) => setTimeout(resolve, 100));
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#welcome-state') === null"), true, "empty SSE and coordinator snapshots must not erase the first message while its task submission is pending");
	assert.match(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /Start a new conversation\./u, "the first user message must remain visible through a coordinator overview refresh");
	releaseTaskSubmission?.();
	await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('Message received.') === true");
});

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

function writeJson(response: ServerResponse, value: unknown, status = 200): void {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify(value));
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
