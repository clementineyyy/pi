// Exercises the browser card queue while a conversation continues accepting new work.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

// GitHub issue #42: one card is visible, replies target its task, and ordinary prompts stay independent.
test("clarification cards appear in order without blocking a new prompt", {
	skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false,
	timeout: 30_000,
}, async (t) => {
	const clarifications = [
		{ conversationId: "conversation-1", requestId: "request-1", callId: "call-1", taskId: 11, actionName: "first_write", question: "First question?", createdAt: "2026-12-14T00:00:00.000Z" },
		{ conversationId: "conversation-1", requestId: "request-2", callId: "call-2", taskId: 12, actionName: "second_write", question: "Second question?", createdAt: "2026-12-14T00:00:01.000Z" },
	];
	const replies: unknown[] = [];
	const submissions: unknown[] = [];
	const streams = new Set<ServerResponse>();
	const task = { id: "request-1", conversationId: "conversation-1", mode: "chat", request: "Do the first task.", state: "running", createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z", sources: [] };
	const server = createServer(async (request, response) => {
		const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
		if (request.method === "GET" && (pathname === "/" || pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && pathname === "/api/tasks") return writeJson(response, [task]);
		if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/clarifications") return writeJson(response, clarifications);
		if (request.method === "GET" && pathname === "/api/proactive-tasks/events") return stream(response, []);
		if (request.method === "GET" && pathname === "/api/conversations/conversation-1/events") return stream(response, [task]);
		if (request.method === "POST" && pathname === "/api/tasks") {
			const body = JSON.parse(await requestText(request)) as { readonly requestId: string; readonly request: string };
			submissions.push(body);
			return writeJson(response, { ...task, id: body.requestId, request: body.request, state: "queued" }, 202);
		}
		if (request.method === "POST" && pathname === "/api/clarifications/call-1") {
			const body = JSON.parse(await requestText(request)) as unknown;
			replies.push(body);
			clarifications.shift();
			return writeJson(response, { accepted: true }, 202);
		}
		writeJson(response, { error: "Not found" }, 404);
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => {
		await browser?.close();
		for (const response of streams) response.end();
		await close(server);
	});
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=conversation-1`);
	await browser.waitFor("document.querySelector('.clarification-question')?.textContent === 'First question?'");
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('.clarification-card').length"), 1);
	assert.equal(await browser.evaluate<string>("document.querySelector('.clarification-action')?.textContent ?? ''"), "待确认操作：first_write");

	await browser.evaluate("document.querySelector('#task-request').value = 'Independent instruction'; document.querySelector('#task-form').requestSubmit()");
	await browser.waitFor("document.querySelector('#form-message')?.textContent?.includes('已发送')");
	assert.equal(submissions.length, 1);
	assert.equal((submissions[0] as { readonly conversationId: string }).conversationId, "conversation-1");
	assert.equal(await browser.evaluate<string>("document.querySelector('.clarification-question')?.textContent ?? ''"), "First question?");

	await browser.evaluate("document.querySelector('.clarification-reply-form textarea').value = 'Use blue'; document.querySelector('.clarification-reply-form').requestSubmit()");
	await browser.waitFor("document.querySelector('.clarification-question')?.textContent === 'Second question?'");
	assert.deepEqual(replies, [{ conversationId: "conversation-1", requestId: "request-1", taskId: 11, reply: "Use blue" }]);
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('.clarification-card').length"), 1);

	function stream(response: ServerResponse, snapshot: unknown): void {
		response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
		response.write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
		streams.add(response);
		response.once("close", () => streams.delete(response));
	}
});

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

async function requestText(request: AsyncIterable<Uint8Array>): Promise<string> {
	let body = "";
	for await (const chunk of request) body += chunk.toString();
	return body;
}

function writeJson(response: ServerResponse, value: unknown, status = 200): void {
	response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
	response.end(JSON.stringify(value));
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => server.listen(0, "127.0.0.1", () => resolve()));
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => error ? reject(error) : resolve());
		server.closeAllConnections();
	});
}
