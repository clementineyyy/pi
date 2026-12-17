// Browser coverage for streamed conversation titles and sidebar renaming.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("the sidebar replaces its request fallback with the streamed title and supports renaming", {
	skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false,
	timeout: 30_000,
}, async (t) => {
	const conversationId = "title-browser-conversation";
	const taskId = "title-browser-task";
	let task: {
		id: string;
		conversationId: string;
		mode: "chat";
		request: string;
		state: "running";
		createdAt: string;
		updatedAt: string;
		sources: readonly unknown[];
		conversationTitle?: string;
	} = {
		id: taskId,
		conversationId,
		mode: "chat",
		request: "请帮我排查登录时的 401 错误。",
		state: "running",
		createdAt: "2026-12-07T00:00:00.000Z",
		updatedAt: "2026-12-07T00:00:01.000Z",
		sources: [],
	};
	let conversationEvents: ServerResponse | undefined;
	const server = createServer(async (request, response) => {
		const url = new URL(request.url ?? "/", "http://localhost");
		if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html"))
			return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, [task]);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && url.pathname === "/api/proactive-tasks/events") return writeEvent(response, "snapshot", []);
		if (request.method === "GET" && url.pathname === `/api/conversations/${conversationId}/events`) {
			response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
			response.write(`event: snapshot\ndata: ${JSON.stringify([task])}\n\n`);
			conversationEvents = response;
			response.on("close", () => { conversationEvents = undefined; });
			return;
		}
		if (request.method === "PATCH" && url.pathname === `/api/conversations/${conversationId}/title`) {
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			task = { ...task, conversationTitle: (JSON.parse(body) as { readonly title: string }).title };
			return writeJson(response, { title: task.conversationTitle });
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
	await browser.navigate(`http://127.0.0.1:${address.port}/`);
	await browser.waitFor("document.querySelector('.history-item') !== null");
	assert.equal(await browser.evaluate<string>("document.querySelector('.history-item').title"), "请帮我排查登录时的 401 错误。");
	const scrolledPage = await browser.evaluate<number>(`(() => {
		document.documentElement.style.height = "1600px";
		window.scrollTo(0, 200);
		return window.scrollY;
	})()`);
	assert.ok(scrolledPage > 0, "the page should scroll before opening the conversation menu");
	await waitFor(() => conversationEvents !== undefined);
	task = { ...task, conversationTitle: "排查登录接口的 401 错误" };
	conversationEvents!.write(`event: task\ndata: ${JSON.stringify(task)}\n\n`);
	await browser.waitFor("document.querySelector('.history-item')?.title === '排查登录接口的 401 错误'");
	await browser.click(".history-item");
	await browser.waitFor(`document.querySelector('#current-conversation-title')?.textContent === "排查登录接口的 401 错误"`);
	assert.deepEqual(await browser.evaluate<{ readonly text: string; readonly hidden: boolean; readonly position: string }>(`(() => {
		const title = document.querySelector("#current-conversation-title");
		return { text: title.textContent, hidden: title.hidden, position: getComputedStyle(document.querySelector("#chat-view > .topbar")).position };
	})()`), { text: "排查登录接口的 401 错误", hidden: false, position: "sticky" });
	const initialTopbarTop = await browser.evaluate<number>("document.querySelector('.topbar').getBoundingClientRect().top");
	const conversationScroll = await browser.evaluate<{ readonly topbarTop: number; readonly scrollTop: number }>(`(() => {
		const spacer = document.createElement("div");
		spacer.style.height = "2000px";
		spacer.style.flexShrink = "0";
		document.querySelector("#conversation-content").append(spacer);
		const scroll = document.querySelector("#conversation-scroll");
		scroll.style.height = "400px";
		scroll.style.flex = "0 0 400px";
		scroll.style.scrollBehavior = "auto";
		scroll.scrollTop = scroll.scrollHeight;
		return { topbarTop: document.querySelector(".topbar").getBoundingClientRect().top, scrollTop: scroll.scrollTop };
	})()`);
	assert.ok(conversationScroll.scrollTop > 0, "the conversation area should scroll down");
	assert.equal(conversationScroll.topbarTop, initialTopbarTop, "scrolling down through the conversation should leave the topbar in place");
	const conversationScrollTop = await browser.evaluate<number>(`(() => {
		const scroll = document.querySelector("#conversation-scroll");
		scroll.scrollTop = 0;
		return document.querySelector(".topbar").getBoundingClientRect().top;
	})()`);
	assert.equal(conversationScrollTop, initialTopbarTop, "scrolling up through the conversation should leave the topbar in place");

	await browser.click("#task-list .history-item-menu .proactive-task-menu-trigger");
	const menuPosition = await browser.evaluate<{ readonly triggerTop: number; readonly menuTop: number; readonly triggerRight: number; readonly menuLeft: number }>(`(() => {
		const trigger = document.querySelector("#task-list .history-item-menu .proactive-task-menu-trigger");
		const menu = document.querySelector(".conversation-menu-popup");
		return {
			triggerTop: trigger.getBoundingClientRect().top,
			menuTop: menu.getBoundingClientRect().top,
			triggerRight: trigger.getBoundingClientRect().right,
			menuLeft: menu.getBoundingClientRect().left,
		};
	})()`);
	assert.ok(Math.abs(menuPosition.menuTop - menuPosition.triggerTop) <= 1, `menu top ${menuPosition.menuTop} should align with trigger top ${menuPosition.triggerTop}`);
	assert.ok(Math.abs(menuPosition.menuLeft - (menuPosition.triggerRight + 6)) <= 1, `menu left ${menuPosition.menuLeft} should be 6px after trigger right ${menuPosition.triggerRight}`);
	const menuItems = await browser.evaluate<readonly { readonly label: string; readonly icon: boolean }[]>(
		"Array.from(document.querySelectorAll('.conversation-menu-popup [role=menuitem]')).map(item => ({ label: item.textContent.trim(), icon: item.querySelector('svg') !== null }))",
	);
	assert.deepEqual(menuItems, [
		{ label: "重命名", icon: true },
		{ label: "永久删除", icon: true },
	]);
	await browser.click(".conversation-menu-popup [role=menuitem]:first-child");
	await browser.waitFor("document.querySelector('#rename-conversation-dialog')?.open === true");
	assert.equal(await browser.evaluate<string>("document.querySelector('#rename-conversation-title').value"), "排查登录接口的 401 错误");
	await browser.click("#cancel-conversation-title");
	assert.equal(await browser.evaluate<string>("document.querySelector('.history-item').title"), "排查登录接口的 401 错误");

	await browser.click(".conversation-menu-popup [role=menuitem]:first-child");
	await browser.evaluate("document.querySelector('#rename-conversation-title').value = '登录接口鉴权排查'");
	await browser.click("#save-conversation-title");
	await browser.waitFor("document.querySelector('#rename-conversation-dialog')?.open === false");
	assert.equal(await browser.evaluate<string>("document.querySelector('.history-item').title"), "登录接口鉴权排查");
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

function writeEvent(response: ServerResponse, name: string, data: unknown): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function waitFor(read: () => boolean | undefined): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline) {
		if (read()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("Timed out waiting for the conversation event stream.");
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
