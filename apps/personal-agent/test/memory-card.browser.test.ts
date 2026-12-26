// Checks that memory proposals remain queued in the browser while normal tasks continue.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test("memory cards persist, queue one at a time, and do not block task submission", {
	skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false,
	timeout: 30_000,
}, async (t) => {
	const proposals = [
		{ id: "proposal-1", category: "preferences", content: "Use concise answers.", source: "I prefer concise answers." },
		{ id: "proposal-2", category: "work-rules", content: "Run checks before reporting.", source: "Please run checks before reporting." },
	];
	const decisions: unknown[] = [];
	const submissions: unknown[] = [];
	let signalTaskSubmitted: (() => void) | undefined;
	const taskSubmitted = new Promise<void>((resolve) => { signalTaskSubmitted = resolve; });
	const memories: { id: string; category: string; content: string; createdAt: string; path: string; markdown: string }[] = [];
	const server = createServer(async (request, response) => {
		const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
		if (request.method === "GET" && (pathname === "/" || pathname === "/index.html")) return sendAsset(response, "index.html", "text/html; charset=utf-8");
		if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
		if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
		if (request.method === "GET" && pathname === "/memory-suggestion.svg") return sendAsset(response, "memory-suggestion.svg", "image/svg+xml");
		if (request.method === "POST" && pathname === "/api/coordinator/conversations") {
			const input = JSON.parse(await requestText(request)) as { readonly conversationId: string };
			return writeJson(response, { conversationId: input.conversationId, title: "新对话", messages: [], tasks: [], summary: "" }, 201);
		}
		if (request.method === "GET" && pathname === "/api/memory-proposals") return writeJson(response, proposals);
		if (request.method === "GET" && pathname === "/api/memories") return writeJson(response, memories);
		if (request.method === "POST" && pathname === "/api/memories") {
			const input = JSON.parse(await requestText(request)) as { category: string; content: string; createdAt: string };
			memories.push({ id: "new-memory", ...input, path: `${input.category}/new-memory.md`, markdown: `---\ncreatedAt: ${input.createdAt}\n---\n\n# new-memory\n\n${input.content}\n` });
			return writeJson(response, memories[0], 201);
		}
		if (request.method === "GET" && pathname === "/api/tasks") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/clarifications") return writeJson(response, []);
		if (request.method === "GET" && pathname === "/api/proactive-tasks/events") return writeEvent(response);
		const proposalPath = /^\/api\/memory-proposals\/([^/]+)$/u.exec(pathname);
		if (request.method === "POST" && proposalPath) {
			const body = JSON.parse(await requestText(request)) as unknown;
			decisions.push({ id: proposalPath[1], body });
			proposals.shift();
			return writeJson(response, { changed: true });
		}
		if (request.method === "POST" && pathname === "/api/tasks") {
			submissions.push(JSON.parse(await requestText(request)));
			signalTaskSubmitted?.();
			return writeJson(response, { id: "new-task", conversationId: "new-conversation", mode: "chat", request: "Independent task", state: "queued", createdAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:00.000Z", sources: [] }, 202);
		}
		writeJson(response, { error: "Not found" }, 404);
	});
	await listen(server);
	let browser: ChromiumPage | undefined;
	t.after(async () => { await browser?.close(); await close(server); });
	const address = server.address() as AddressInfo;
	browser = await startChromium(chromium!);
	await browser.navigate(`http://127.0.0.1:${address.port}/`);
	await browser.waitFor("document.querySelector('.nav-item[data-view=\"memories\"] img')?.naturalWidth === 200");
	await browser.waitFor("document.querySelector('#memory-proposal-card')?.hidden === false");
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-proposal-content')?.textContent ?? ''"), "Use concise answers.");
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-proposal-title')?.textContent ?? ''"), "准备记录到「preferences」");
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-proposal-source')?.textContent ?? ''"), "原话依据：I prefer concise answers.");
	assert.equal(await browser.evaluate<boolean>("document.querySelector('#memory-proposal-card')?.hidden ?? true"), false);

	await browser.evaluate("document.querySelector('#task-request').value = 'Continue the independent task'; document.querySelector('#task-form').requestSubmit()");
	await browser.waitFor("document.querySelector('#form-message')?.textContent?.includes('已发送')");
	await taskSubmitted;
	assert.equal(submissions.length, 1);
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-proposal-content')?.textContent ?? ''"), "Use concise answers.");

	await browser.click("#reject-memory-proposal");
	await browser.waitFor("document.querySelector('#memory-proposal-content')?.textContent === 'Run checks before reporting.'");
	await browser.evaluate("document.querySelector('#memory-proposal-clarification').value = 'Run the package check and report its result.'");
	await browser.click("#save-memory-proposal");
	await browser.waitFor("document.querySelector('#memory-proposal-card')?.hidden === true");
	assert.equal(await browser.evaluate<string>("getComputedStyle(document.querySelector('#memory-proposal-card')).display"), "none");
	assert.deepEqual(decisions, [
		{ id: "proposal-1", body: { decision: "reject", clarification: "" } },
		{ id: "proposal-2", body: { decision: "save", clarification: "Run the package check and report its result." } },
	]);

	await browser.click('[data-view="memories"]');
	const navigationLabelPositions = await browser.evaluate<number[]>(`[...document.querySelectorAll(".sidebar-nav [data-view] > span:first-of-type")].map((label) => label.getBoundingClientRect().left)`);
	assert.ok(Math.max(...navigationLabelPositions) - Math.min(...navigationLabelPositions) < 1, JSON.stringify(navigationLabelPositions));
	const memoryCategoryAlignment = await browser.evaluate<boolean>(`(() => { const category = document.querySelector("#memory-categories").getBoundingClientRect(); const heading = document.querySelector("#memories-view .secondary-header .eyebrow").getBoundingClientRect(); return Math.abs(category.left - heading.left) < 1; })()`);
	assert.equal(memoryCategoryAlignment, true);
	assert.equal(await browser.evaluate<number>(`document.querySelectorAll("#memories-view > header .back-to-chat").length`), 0);
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-categories')?.textContent ?? ''"), "全部偏好个人信息工作规则");
	await browser.click("#memory-categories button:nth-of-type(2)");
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-list')?.textContent ?? ''"), "这个分类下还没有记忆。");
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-categories button.is-active')?.textContent ?? ''"), "偏好");
	assert.equal(await browser.evaluate<number>("document.querySelectorAll('#memory-categories button.is-active').length"), 1);
	await browser.click("#new-memory");
	assert.equal(await browser.evaluate<boolean>(`document.querySelector("#memory-create-dialog").matches(":modal")`), true);
	assert.equal(await browser.evaluate<boolean>(`document.querySelector("#cancel-new-memory") === null`), true);
	await browser.focus("#new-memory-form select[name='category']");
	assert.equal(await browser.evaluate<string>(`getComputedStyle(document.querySelector("#new-memory-form select[name='category']")).borderColor`), "rgb(238, 181, 208)");
	await browser.focus("#new-memory-form input[name='createdAt']");
	assert.equal(await browser.evaluate<boolean>(`document.activeElement === document.querySelector("#new-memory-form input[name='createdAt']")`), true);
	assert.equal(await browser.evaluate<string>(`getComputedStyle(document.querySelector("#new-memory-form input[name='createdAt']")).borderColor`), "rgb(238, 181, 208)");
	await browser.focus("#new-memory-form textarea[name='content']");
	assert.equal(await browser.evaluate<boolean>(`document.activeElement === document.querySelector("#new-memory-form textarea[name='content']")`), true);
	assert.equal(await browser.evaluate<string>(`getComputedStyle(document.querySelector("#new-memory-form textarea[name='content']")).borderColor`), "rgb(238, 181, 208)");
	assert.equal(await browser.evaluate<boolean>(`getComputedStyle(document.querySelector("#new-memory-form")).borderTopStyle === "none"`), true);
	const dialogAlignment = await browser.evaluate<boolean>(`(() => { const dialog = document.querySelector("#memory-create-dialog").getBoundingClientRect(); const form = document.querySelector("#new-memory-form").getBoundingClientRect(); return Math.abs((form.left + form.right) / 2 - (dialog.left + dialog.right) / 2) < 10; })()`);
	assert.equal(dialogAlignment, true);
	assert.equal(await browser.evaluate<boolean>(`getComputedStyle(document.querySelector("#memory-create-dialog"), "::backdrop").backgroundColor === "rgba(25, 25, 35, 0.35)"`), true);
	await browser.evaluate(`document.querySelector("#memory-create-dialog").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
	await browser.waitFor("document.querySelector('#memory-create-dialog')?.open === false");
	await browser.click("#new-memory");
	assert.equal(await browser.evaluate<string>(`document.querySelector("#new-memory-form select[name='category']")?.tagName ?? ""`), "SELECT");
	assert.equal(await browser.evaluate<boolean>(`[...document.querySelectorAll("#new-memory-form select[name='category'] option")].some((option) => option.value === "work-rules")`), true);
	await browser.evaluate("const form = document.querySelector('#new-memory-form'); form.elements.category.value = 'preferences'; form.elements.content.value = 'Prefer source files that remain directly editable.'; form.requestSubmit()");
	await browser.waitFor("document.querySelector('#memory-create-dialog')?.open === false");
	await browser.waitFor("document.querySelector('#memory-list textarea')?.value?.includes('Prefer source files')");
	assert.equal(memories.length, 1);
	assert.equal(await browser.evaluate<string>("document.querySelector('#memory-categories')?.textContent ?? ''"), "全部偏好个人信息工作规则");
	assert.equal(await browser.evaluate<string>(`document.querySelector("#memory-list select[aria-label='分类']")?.tagName ?? ""`), "SELECT");
});

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css" | "memory-suggestion.svg", contentType: string): Promise<void> {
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

function writeEvent(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
	response.write("event: snapshot\ndata: []\n\n");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); server.closeAllConnections(); });
}
