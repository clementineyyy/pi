// Browser coverage for exclusive conversation menu state and row highlighting.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("opening another conversation menu closes the previous menu and leaves one highlighted row", {
	skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false,
	timeout: 30_000,
}, async (t) => {
	const tasks = [
		{
			id: "menu-task-one",
			conversationId: "menu-conversation-one",
			mode: "chat" as const,
			request: "第一个会话",
			state: "succeeded" as const,
			createdAt: "2026-12-17T00:00:00.000Z",
			updatedAt: "2026-12-17T00:00:02.000Z",
			sources: [],
		},
		{
			id: "menu-task-two",
			conversationId: "menu-conversation-two",
			mode: "chat" as const,
			request: "第二个会话",
			state: "succeeded" as const,
			createdAt: "2026-12-16T00:00:00.000Z",
			updatedAt: "2026-12-16T00:00:02.000Z",
			sources: [],
		},
	];
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html"))
			return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, tasks);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks/events") return writeEvent(response, []);
		const conversationEvents = url.pathname.match(/^\/api\/conversations\/([^/]+)\/events$/u);
		if (request.method === "GET" && conversationEvents) {
			const conversation = tasks.find((task) => task.conversationId === conversationEvents[1]);
			return writeEvent(response, conversation ? [conversation] : []);
		}
		response.writeHead(404).end();
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => {
		await browser?.close();
		await close(server);
	});
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/?conversation=menu-conversation-one`);
	await browser.waitFor("document.querySelectorAll('#task-list .history-item').length === 2");
	await browser.waitFor(`(() => {
		const paths = performance.getEntriesByType("resource").map((entry) => new URL(entry.name).pathname);
		return paths.filter((path) => path === "/api/tasks").length >= 2 && paths.includes("/api/proactive-tasks");
	})()`);
	const clickStates = await browser.evaluate<readonly { readonly visibleMenus: number; readonly expandedTriggers: number; readonly overlap: boolean }[]>(`(() => {
		const triggers = document.querySelectorAll("#task-list .history-item-menu .proactive-task-menu-trigger");
		const readState = () => {
			const visibleMenus = [...document.querySelectorAll(".conversation-menu-popup:not([hidden])")];
			const bounds = visibleMenus.map((menu) => menu.getBoundingClientRect());
			const overlap = bounds.some((left, index) => bounds.slice(index + 1).some((right) =>
				left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top));
			return {
				visibleMenus: visibleMenus.length,
				expandedTriggers: document.querySelectorAll("#task-list .history-item-menu .proactive-task-menu-trigger[aria-expanded='true']").length,
				overlap,
			};
		};
		triggers[0].focus();
		triggers[0].click();
		const afterFirst = readState();
		triggers[1].focus();
		triggers[1].click();
		return [afterFirst, readState()];
	})()`);
	assert.equal(clickStates[0].visibleMenus, 1);
	assert.equal(clickStates[0].expandedTriggers, 1);
	assert.equal(clickStates[0].overlap, false);
	assert.equal(clickStates[1].visibleMenus, 1);
	assert.equal(clickStates[1].expandedTriggers, 1);
	assert.equal(clickStates[1].overlap, false);
	await browser.waitFor(`(() => {
		const expandedRows = [...document.querySelectorAll("#task-list .history-item-row")]
			.filter((row) => row.querySelector(".history-item-menu .proactive-task-menu-trigger[aria-expanded='true']"));
		const grayRows = [...document.querySelectorAll("#task-list .history-item")]
			.filter((row) => getComputedStyle(row).backgroundColor === "rgb(236, 236, 239)");
		return expandedRows.length === 1 && grayRows.length === 1 && expandedRows[0].querySelector(".history-item") === grayRows[0];
	})()`);
	const highlightedRows = await browser.evaluate<{ readonly expanded: readonly string[]; readonly gray: readonly string[] }>(`(() => ({
		expanded: [...document.querySelectorAll("#task-list .history-item-row")]
			.filter((row) => row.querySelector(".history-item-menu .proactive-task-menu-trigger[aria-expanded='true']"))
			.map((row) => row.querySelector(".history-item").title),
		gray: [...document.querySelectorAll("#task-list .history-item")]
			.filter((row) => getComputedStyle(row).backgroundColor === "rgb(236, 236, 239)")
			.map((row) => row.title),
	}))()`);
	assert.deepEqual(highlightedRows.expanded, highlightedRows.gray);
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

function writeEvent(response: import("node:http").ServerResponse, data: unknown): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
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
