// Browser coverage for conversation navigation while the startup session list is loading.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { CreateTaskRequest } from "../src/shared/contracts.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test(
	"a late startup task-list response does not leave a newly created conversation",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 },
	async (t) => {
		let releaseTasks: (() => void) | undefined;
		let tasksRequested: (() => void) | undefined;
		const tasksRequestStarted = new Promise<void>((resolve) => { tasksRequested = resolve; });
		const tasksResponse = new Promise<void>((resolve) => { releaseTasks = resolve; });
		const server = createServer(async (request, response) => {
			const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
			if (request.method === "GET" && (pathname === "/" || pathname === "/index.html"))
				return sendAsset(response, "index.html", "text/html; charset=utf-8");
			if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
			if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
			if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
			if (request.method === "GET" && pathname === "/api/tasks") {
				tasksRequested?.();
				await tasksResponse;
				return writeJson(response, [{
					id: "old-task",
					conversationId: "old-conversation",
					mode: "chat",
					request: "An existing conversation.",
					state: "succeeded",
					createdAt: "2026-12-06T00:00:00.000Z",
					updatedAt: "2026-12-06T00:00:01.000Z",
					sources: [],
				}]);
			}
			if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/proactive-tasks/events")
				return writeEvent(response, []);
			response.writeHead(404).end();
		});
		await listen(server);
		let browser: ChromiumPage | undefined;
		t.after(async () => {
			releaseTasks?.();
			await browser?.close();
			await close(server);
		});

		const address = server.address() as AddressInfo;
		browser = await startChromium(chromium!);
		await browser.navigate(`http://127.0.0.1:${address.port}/`);
		await tasksRequestStarted;
		await browser.click("#new-chat");
		assert.equal(await browser.evaluate<string>("location.search"), "");
		releaseTasks?.();
		await browser.waitFor("document.querySelector('.history-item') !== null");
		assert.equal(await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation')"), null);
		assert.doesNotMatch(await browser.evaluate<string>("document.querySelector('#conversation-content')?.textContent ?? ''"), /An existing conversation/u);
	},
);

test(
	"a late submission response does not restore the previous conversation after starting a new one",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 },
	async (t) => {
		const previousTask = {
			id: "previous-task",
			conversationId: "old-conversation",
			mode: "chat" as const,
			request: "An existing conversation.",
			state: "succeeded" as const,
			createdAt: "2026-12-06T00:00:00.000Z",
			updatedAt: "2026-12-06T00:00:01.000Z",
			sources: [],
		};
		let releaseSubmission: (() => void) | undefined;
		let notifyFirstPost: () => void = () => {};
		let notifySecondPost: () => void = () => {};
		let firstPostBody: CreateTaskRequest | undefined;
		let secondPostBody: CreateTaskRequest | undefined;
		const firstPostStarted = new Promise<void>((resolve) => { notifyFirstPost = resolve; });
		const secondPostStarted = new Promise<void>((resolve) => { notifySecondPost = resolve; });
		const submissionResponse = new Promise<void>((resolve) => { releaseSubmission = resolve; });
		let postCount = 0;
		const server = createServer(async (request, response) => {
			const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
			if (request.method === "GET" && (pathname === "/" || pathname === "/index.html"))
				return sendAsset(response, "index.html", "text/html; charset=utf-8");
			if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
			if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
			if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
			if (request.method === "GET" && pathname === "/api/tasks") return writeJson(response, [previousTask]);
			if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/proactive-tasks/events") return writeEvent(response, []);
			if (request.method === "GET" && pathname === "/api/conversations/old-conversation/events")
				return writeEvent(response, [previousTask]);
			if (request.method === "POST" && pathname === "/api/tasks") {
				const body = await readTaskRequest(request);
				postCount++;
				if (postCount === 1) {
					firstPostBody = body;
					notifyFirstPost();
					await submissionResponse;
				} else {
					secondPostBody = body;
					notifySecondPost();
				}
				return writeJson(response, {
					...previousTask,
					id: `task-${postCount}`,
					conversationId: body.conversationId ?? "new-conversation",
					request: body.request,
				}, 202);
			}
			response.writeHead(404).end();
		});
		await listen(server);
		let browser: ChromiumPage | undefined;
		t.after(async () => {
			releaseSubmission?.();
			await browser?.close();
			await close(server);
		});

		const address = server.address() as AddressInfo;
		browser = await startChromium(chromium!);
		await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=old-conversation`);
		await browser.waitFor("document.querySelector('#conversation-content')?.textContent.includes('An existing conversation.') === true");
		await browser.evaluate("document.querySelector('#task-request').value='A request already in flight'; document.querySelector('#task-form').requestSubmit()");
		await firstPostStarted;
		assert.equal(firstPostBody?.conversationId, "old-conversation");

		await browser.click("#new-chat");
		assert.equal(await browser.evaluate<string>("location.search"), "");
		releaseSubmission?.();
		await browser.waitFor("document.querySelector('#form-message')?.textContent === '已发送给 Cooky。'");
		const queryAfterPreviousResponse = await browser.evaluate<string>("new URLSearchParams(location.search).get('conversation') ?? ''");

		await browser.evaluate("document.querySelector('#task-request').value='A fresh request'; document.querySelector('#task-form').requestSubmit()");
		await secondPostStarted;
		assert.equal(queryAfterPreviousResponse, "");
		assert.equal(secondPostBody?.conversationId, undefined);
	},
);

async function sendAsset(response: import("node:http").ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

function writeJson(response: import("node:http").ServerResponse, value: unknown, status = 200): void {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify(value));
}

async function readTaskRequest(request: import("node:http").IncomingMessage): Promise<CreateTaskRequest> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	return JSON.parse(Buffer.concat(chunks).toString("utf8")) as CreateTaskRequest;
}

function writeEvent(response: import("node:http").ServerResponse, data: unknown): void {
	response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`event: snapshot\ndata: ${JSON.stringify(data)}\n\n`);
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}
