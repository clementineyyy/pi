// Browser coverage for manual capability selection and the capability management link.

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { CreateTaskRequest } from "../src/shared/contracts.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test(
	"the composer can select public web search and open capability management",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 45_000 },
	async (t) => {
		let submittedRequest: CreateTaskRequest | undefined;
		let signalTaskSubmitted: (() => void) | undefined;
		const taskSubmitted = new Promise<void>((resolve) => { signalTaskSubmitted = resolve; });
		const server = createServer(async (request, response) => {
			const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
			if (request.method === "GET" && (pathname === "/" || pathname === "/index.html"))
				return sendAsset(response, "index.html", "text/html; charset=utf-8");
			if (request.method === "GET" && pathname === "/app.js") return sendAsset(response, "app.js", "text/javascript; charset=utf-8");
			if (request.method === "GET" && pathname === "/markdown-it.min.js") return sendAsset(response, "markdown-it.min.js", "text/javascript; charset=utf-8");
			if (request.method === "GET" && pathname === "/style.css") return sendAsset(response, "style.css", "text/css; charset=utf-8");
			if (request.method === "GET" && pathname === "/api/tasks") return writeJson(response, []);
			if (request.method === "POST" && pathname === "/api/coordinator/conversations") {
				const input = JSON.parse(await requestText(request)) as { readonly conversationId: string };
				return writeJson(response, { conversationId: input.conversationId, title: "新对话", messages: [], tasks: [], summary: "" }, 201);
			}
			if (request.method === "POST" && pathname === "/api/tasks") {
				submittedRequest = await readTaskRequest(request);
				signalTaskSubmitted?.();
				return writeJson(response, {
					id: "selected-search-task",
					conversationId: "selected-search-conversation",
					mode: submittedRequest.mode ?? "chat",
					request: submittedRequest.request,
					state: "queued",
					createdAt: "2026-12-16T00:00:00.000Z",
					updatedAt: "2026-12-16T00:00:00.000Z",
					sources: [],
				}, 202);
			}
			if (request.method === "GET" && pathname === "/api/proactive-tasks") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/approvals") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/config") return writeJson(response, {
				modelId: "test-model",
				modelEndpoint: "http://localhost",
				searchEndpoint: "http://localhost/search",
				permissionClassifierModelId: "test-classifier",
				permissionClassifierModelEndpoint: "http://localhost/classifier",
				modelCredentialConfigured: true,
				searchCredentialConfigured: true,
				permissionClassifierCredentialConfigured: true,
				permissionMode: "auto",
			});
			if (request.method === "GET" && pathname === "/api/capability-packages") return writeJson(response, [{
				id: "personal-agent/public-web-search",
				name: "公开网页搜索",
				purpose: "搜索公开网页并附上来源。",
				capabilities: [],
				version: "1.0.0",
				installed: true,
				builtIn: true,
			}]);
			if (request.method === "GET" && pathname === "/api/capability-package-updates") return writeJson(response, []);
			if (request.method === "GET" && pathname === "/api/proactive-tasks/events") return writeEvent(response, []);
			if (request.method === "GET" && pathname === "/api/conversations/selected-search-conversation/events") return writeEvent(response, []);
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
		await browser.waitFor(`document.readyState === "complete"`);
		await browser.waitFor(`document.querySelector("#plugin-picker") !== null`);
		await browser.waitFor(`document.querySelector("#permission-mode-trigger")?.classList.contains("is-auto-mode")`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#composer-permission-status") !== null`), false);
		assert.deepEqual(await browser.evaluate<{ readonly background: string; readonly iconColor: string; readonly textColor: string; readonly boxShadow: string }>(`(() => {
			const trigger = document.querySelector("#permission-mode-trigger");
			return {
				background: getComputedStyle(trigger).backgroundColor,
				iconColor: getComputedStyle(trigger.querySelector("svg:first-child")).color,
				textColor: getComputedStyle(document.querySelector("#permission-mode-trigger-label")).color,
				boxShadow: getComputedStyle(trigger).boxShadow,
			};
		})()`), { background: "rgb(255, 255, 255)", iconColor: "rgb(184, 50, 117)", textColor: "rgb(184, 50, 117)", boxShadow: "none" });
		await browser.click("#plugin-picker");
		await browser.waitFor(`document.querySelector("#plugin-menu")?.hidden === false`);
		assert.equal(await browser.evaluate<string>(`document.querySelector("#plugin-picker")?.getAttribute("aria-expanded") ?? ""`), "true");

		await browser.click("#plugin-menu-search");
		await browser.waitFor(`document.querySelector("#research-toggle")?.hidden === false`);
		assert.equal(await browser.evaluate<string>(`document.querySelector("#research-toggle")?.getAttribute("aria-pressed") ?? ""`), "true");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#plugin-menu")?.hidden ?? false`), true);

		await browser.evaluate(`(() => {
			const input = document.querySelector("#task-request");
			input.value = "Search for current public information.";
			input.dispatchEvent(new Event("input", { bubbles: true }));
			document.querySelector("#task-form").requestSubmit();
		})()`);
		await browser.waitFor(`document.querySelector("#form-message")?.textContent === "已发送给 Cooky。"`);
		await taskSubmitted;
		assert.equal(submittedRequest?.request, "Search for current public information.");
		assert.equal(submittedRequest?.mode, "research");

		await browser.click(".plugin-manage-link");
		await browser.waitFor(`new URL(location.href).searchParams.get("view") === "plugins"`);
		await browser.waitFor(`document.querySelector("#plugins-view")?.hidden === false`);
		assert.equal(await browser.evaluate<string>(`document.querySelector("#plugins-title")?.textContent ?? ""`), "能力包");
		assert.equal(await browser.evaluate<number>(`document.querySelectorAll("#plugins-view .back-to-chat").length`), 0);
		await browser.click("#add-capability-package");
		await browser.waitFor(`document.querySelector("#capability-import-dialog")?.open === true`);
		await browser.click("#capability-import-market-tab");
		await browser.waitFor(`document.querySelector("#capability-import-message")?.textContent !== "正在读取能力包市场…"`);
		await browser.focus("#capability-import-market-tab");
		await browser.pressTab();
		assert.equal(await browser.evaluate<boolean>(`document.activeElement === document.querySelector("#capability-market-select")`), true);
		assert.equal(await browser.evaluate<string>(`getComputedStyle(document.querySelector("#capability-market-select")).borderColor`), "rgb(238, 181, 208)");
		await browser.pressTab();
		assert.equal(await browser.evaluate<boolean>(`document.activeElement === document.querySelector("#capability-github-url")`), true);
		assert.equal(await browser.evaluate<string>(`getComputedStyle(document.querySelector("#capability-github-url")).borderColor`), "rgb(238, 181, 208)");
		assert.equal(await browser.evaluate<boolean>(`(() => { const message = document.querySelector("#capability-import-message").getBoundingClientRect(); const actions = document.querySelector(".capability-import-footer").getBoundingClientRect(); return message.bottom <= actions.top; })()`), true);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#preflight-capability-upload").hidden === false`), true);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#preflight-capability-upload").textContent.trim() === "安装" && document.querySelector("#preflight-capability-upload").disabled`), true);
		await browser.evaluate(`(() => { const input = document.querySelector("#capability-github-url"); input.value = "https://github.com/example/package"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#preflight-capability-upload").disabled === false`), true);
		await browser.click("#capability-import-local-tab");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#close-capability-import") === null`), true);
		assert.equal(await browser.evaluate<boolean>(`(() => { const cancel = document.querySelector("#cancel-capability-import").getBoundingClientRect(); const check = document.querySelector("#preflight-capability-upload").getBoundingClientRect(); return cancel.right <= check.left && check.right <= document.querySelector("#capability-import-dialog").getBoundingClientRect().right; })()`), true);
		await browser.evaluate(`document.querySelector("#capability-import-dialog").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
		await browser.waitFor(`document.querySelector("#capability-import-dialog")?.open === false`);
		await browser.click("#add-capability-package");
		await browser.waitFor(`document.querySelector("#capability-import-dialog")?.open === true`);
		await browser.click("#cancel-capability-import");
		await browser.waitFor(`document.querySelector("#capability-import-dialog")?.open === false`);
	},
);

async function sendAsset(response: ServerResponse, fileName: "index.html" | "app.js" | "markdown-it.min.js" | "style.css", contentType: string): Promise<void> {
	const source = await readFile(fileName === "markdown-it.min.js" ? new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url) : new URL(`../public/${fileName}`, import.meta.url), "utf8");
	response.writeHead(200, { "Content-Type": contentType });
	response.end(fileName === "index.html" ? source.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, "") : source);
}

async function readTaskRequest(request: IncomingMessage): Promise<CreateTaskRequest> {
	return JSON.parse(await requestText(request)) as CreateTaskRequest;
}

async function requestText(request: AsyncIterable<Uint8Array>): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	return Buffer.concat(chunks).toString("utf8");
}

function writeJson(response: ServerResponse, value: unknown, status = 200): void {
	response.writeHead(status, { "Content-Type": "application/json" });
	response.end(JSON.stringify(value));
}

function writeEvent(response: ServerResponse, data: unknown): void {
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
