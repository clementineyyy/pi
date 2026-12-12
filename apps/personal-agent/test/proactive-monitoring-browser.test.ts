// Real-browser acceptance for monitoring task creation and visible notifications (issue #2).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";
import type { ProactiveTask } from "../src/shared/contracts.ts";

const chromium = findChromium();

// Regression coverage for GitHub issue #9.
test(
	"the PC UI creates a monitoring task and shows its event notification and history",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 60_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-monitor-browser-"));
		const model = createModelServer();
		let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
		let browser: ChromiumPage | undefined;
		let simulatedNow = Date.now();
		t.after(async () => {
			await browser?.close();
			await service?.close();
			await closeServer(model.server);
			await rm(directory, { recursive: true, force: true });
		});

		await listen(model.server);
		const address = model.server.address() as AddressInfo;
		service = await startPersonalAgentServer({
			env: {
				AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
				AGENT_MODEL_ID: "controlled-monitor-browser-model",
				AGENT_MODEL_API_KEY: "controlled-monitor-browser-key",
				AGENT_STORAGE_PATH: join(directory, "personal-agent.sqlite"),
				AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			},
			staticAssets: {
				"index.html": (await readFile(new URL("../public/index.html", import.meta.url), "utf8"))
					.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, ""),
				"app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
				"markdown-it.min.js": await readFile(new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url), "utf8"),
				"style.css": await readFile(new URL("../public/style.css", import.meta.url), "utf8"),
			},
			taskServiceOptions: { now: () => simulatedNow, schedulerIntervalMs: 20 },
		});
		const origin = `http://${service.host}:${service.port}`;
		browser = await startChromium(chromium!);
		await browser.navigate(origin);
		await browser.waitFor(`document.querySelector("#proactive-task-list .proactive-action-card") !== null`);
		await browser.click('[data-view="proactive"]');
		await browser.click("#proactive-task-list .proactive-action-card:first-child");
		const request = "Watch the creator feed for new uploads.";
		await browser.evaluate(`(() => {
			const kind = document.querySelector("#proactive-schedule-kind");
			kind.value = "monitoring";
			kind.dispatchEvent(new Event("change", { bubbles: true }));
			const request = document.querySelector("#proactive-request");
			request.value = ${JSON.stringify(request)};
			request.dispatchEvent(new Event("input", { bubbles: true }));
			const quietPeriod = document.querySelector("#proactive-quiet-period");
			quietPeriod.value = "1";
			quietPeriod.dispatchEvent(new Event("input", { bubbles: true }));
		})()`);
		await browser.click("#proactive-submit");
		await browser.waitFor(`document.querySelector("#proactive-home-screen:not([hidden])") !== null`);
		const tasks = await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json()) as ProactiveTask[];
		const task = tasks.find((item) => item.kind === "monitoring");
		assert.ok(task);
		await browser.evaluate(`(() => [...document.querySelectorAll("#proactive-task-list .proactive-action-card")]
			.find((button) => button.textContent.includes(${JSON.stringify(request)})).click())()`);
		await browser.waitFor(`document.querySelector("#proactive-detail-screen:not([hidden])") !== null`);
		const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}/events`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ source: "creator-feed", eventId: "upload-42", content: "Title: New upload" }),
		});
		assert.equal(response.status, 202);
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("1 条更新将在静默期结束后合并通知")`);
		const changedEventResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}/events`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ source: "creator-feed", eventId: "upload-42", content: "Title: New upload; description changed" }),
		});
		assert.equal(changedEventResponse.status, 202);
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("2 条更新将在静默期结束后合并通知")`);
		assert.equal(model.callCount(), 2);
		simulatedNow += 60_000;
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("Creator updated the upload details.")`);
		const notificationText = await browser.evaluate<string>(`document.querySelector(".proactive-history-messages")?.textContent ?? ""`);
		assert.match(notificationText, /Creator published a new upload\.[\s\S]*Creator updated the upload details\./u);
		// Task snapshots and execution history arrive through separate reads; wait for the rendered turns too.
		await browser.waitFor(`document.querySelectorAll(".proactive-history-messages .message-row").length >= 4`);
		await browser.waitFor(`document.querySelectorAll(".proactive-history-messages .message-time").length >= 4`);
		// issue #2: occurrence summaries and their matching notifications must appear only once.
		assert.equal(await browser.evaluate<number>(`[...document.querySelectorAll(".proactive-history-messages .message-assistant .message-text")]
			.filter((message) => message.textContent === "Creator published a new upload.").length`), 1);
		assert.equal(await browser.evaluate<number>(`[...document.querySelectorAll(".proactive-history-messages .message-assistant .message-text")]
			.filter((message) => message.textContent === "Creator updated the upload details.").length`), 1);
		model.setPermanentFailure(true);
		const failingEventResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(task.id)}/events`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ source: "creator-feed", eventId: "upload-43", content: "Title: Another upload" }),
		});
		assert.equal(failingEventResponse.status, 202);
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("Invalid API key")`);
	},
);

// issue #2: verify the user-facing pause, resume, skip, and deletion controls.
// Regression coverage for GitHub issue #9.
test(
	"the PC UI pauses, resumes, skips, and deletes a recurring task while retaining history",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 60_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-controls-browser-"));
		const model = createModelServer();
		let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
		let browser: ChromiumPage | undefined;
		t.after(async () => {
			await browser?.close();
			await service?.close();
			await closeServer(model.server);
			await rm(directory, { recursive: true, force: true });
		});
		await listen(model.server);
		const address = model.server.address() as AddressInfo;
		service = await startPersonalAgentServer({
			env: {
				AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
				AGENT_MODEL_ID: "controlled-monitor-browser-model",
				AGENT_MODEL_API_KEY: "controlled-monitor-browser-key",
				AGENT_STORAGE_PATH: join(directory, "personal-agent.sqlite"),
				AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			},
			staticAssets: {
				"index.html": (await readFile(new URL("../public/index.html", import.meta.url), "utf8"))
					.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, ""),
				"app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
				"markdown-it.min.js": await readFile(new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url), "utf8"),
				"style.css": await readFile(new URL("../public/style.css", import.meta.url), "utf8"),
			},
			taskServiceOptions: { schedulerIntervalMs: 20 },
		});
		const origin = `http://${service.host}:${service.port}`;
		browser = await startChromium(chromium!);
		await browser.navigate(origin);
		await browser.waitFor(`document.querySelector("#proactive-task-list .proactive-action-card") !== null`);
		await browser.click('[data-view="proactive"]');
		await browser.click("#proactive-task-list .proactive-action-card:first-child");
		const request = "Check my recurring priorities.";
		const firstRunAt = Date.now() + 10 * 60_000;
		const localDateTime = await browser.evaluate<string>(`(() => {
			const date = new Date(${firstRunAt});
			return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
		})()`);
		await browser.evaluate(`(() => {
			const kind = document.querySelector("#proactive-schedule-kind");
			kind.value = "recurring";
			kind.dispatchEvent(new Event("change", { bubbles: true }));
			const interval = document.querySelector("#proactive-cadence-interval");
			interval.value = "1";
			interval.dispatchEvent(new Event("input", { bubbles: true }));
			const unit = document.querySelector("#proactive-cadence-unit");
			unit.value = "hours";
			unit.dispatchEvent(new Event("change", { bubbles: true }));
			const request = document.querySelector("#proactive-request");
			request.value = ${JSON.stringify(request)};
			request.dispatchEvent(new Event("input", { bubbles: true }));
			const time = document.querySelector("#proactive-run-at");
			time.value = ${JSON.stringify(localDateTime)};
			time.dispatchEvent(new Event("input", { bubbles: true }));
		})()`);
		await browser.click("#proactive-submit");
		await browser.waitFor(`document.querySelector("#proactive-home-screen:not([hidden])") !== null`);
		const task = await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json()) as ProactiveTask[];
		const created = task.find((item) => item.request === request);
		assert.ok(created);
		await browser.click('[data-view="proactive"]');
		await browser.waitFor(`document.querySelector(".proactive-task-entry .proactive-task-menu-trigger") !== null`);
		const clickAction = async (label: string): Promise<void> => {
			await browser!.waitFor(`document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry")?.textContent.includes(${JSON.stringify(label)})`);
			await browser!.evaluate(`(() => {
				const entry = document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry");
				entry.querySelector(".proactive-task-menu-trigger").click();
			})()`);
			if (label === "暂停" || label === "跳过下一次") {
				await browser!.evaluate(`document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry")?.querySelector(".proactive-task-submenu")?.dispatchEvent(new PointerEvent("pointerenter"))`);
				await browser!.waitFor(`document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry")?.querySelector(".proactive-task-submenu-panel:not([hidden])") !== null`);
			}
			if (label === "暂停") {
				assert.equal(await browser!.evaluate<boolean>(`[...document.querySelectorAll('[data-proactive-task-id="${created.id}"] ~ .proactive-task-menu .proactive-task-menu-item')]
					.every((button) => getComputedStyle(button).color === "rgb(0, 0, 0)")`), true);
				assert.equal(await browser!.evaluate<string>(`getComputedStyle(document.querySelector('[data-proactive-task-id="${created.id}"]')
					?.closest(".proactive-task-entry").querySelector(".proactive-pause-until")).color`), "rgb(0, 0, 0)");
			}
			await browser!.evaluate(`(() => {
				const entry = document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry");
				const button = [...entry.querySelectorAll(".proactive-task-menu-item")].find((item) => item.textContent === ${JSON.stringify(label)});
				button.click();
			})()`);
		};
		const readState = async (predicate: (task: ProactiveTask) => boolean): Promise<ProactiveTask> => {
			const deadline = Date.now() + 10_000;
			while (Date.now() < deadline) {
				const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(created.id)}`);
				const current = await response.json() as ProactiveTask;
				if (predicate(current)) return current;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			throw new Error("Timed out waiting for the lifecycle control.");
		};
		await clickAction("暂停");
		await readState((current) => current.state === "paused");
		await clickAction("恢复任务");
		await readState((current) => current.state === "scheduled");
		const beforeSkip = await readState(() => true);
		await clickAction("跳过下一次");
		await readState((current) => current.state === "scheduled" && current.runAt !== beforeSkip.runAt);
		await browser.waitFor(`document.querySelector('[data-proactive-task-id="${created.id}"]')
			?.closest(".proactive-task-entry")?.textContent.includes("任务状态已更新。")`);
		await browser.evaluate(`document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry")?.querySelector(".proactive-task-menu-trigger")?.click()`);
		await browser.waitFor(`document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry")?.querySelector("[role=menu]:not([hidden])") !== null`);
		await browser.evaluate(`document.querySelector('[data-proactive-task-id="${created.id}"]')?.closest(".proactive-task-entry")?.querySelector('[data-proactive-action="delete"]')?.click()`);
		await browser.waitFor(`!document.querySelector('[data-proactive-task-id="${created.id}"]')`);
		const deletedResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(created.id)}`);
		assert.equal(deletedResponse.status, 404);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-task-list")?.textContent.includes("已删除") ?? false`), false);
		assert.equal((await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(created.id)}/history`)).status, 404);
		assert.equal(model.callCount(), 0);
	},
);

function createModelServer(): { readonly server: Server; callCount(): number; setPermanentFailure(enabled: boolean): void } {
	let calls = 0;
	let permanentFailure = false;
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) {
			// Consume the complete request before sending a deterministic result.
		}
		calls += 1;
		if (permanentFailure) {
			response.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Invalid API key" } }));
			return;
		}
		writeCompletion(response, calls === 1 ? "Creator published a new upload." : "Creator updated the upload details.");
	});
	return { server, callCount: () => calls, setPermanentFailure: (enabled) => { permanentFailure = enabled; } };
}

function writeCompletion(response: ServerResponse, summary: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ id: "monitor-browser", object: "chat.completion.chunk", created: 0, model: "controlled-monitor-browser-model", choices: [{ index: 0, delta: { role: "assistant", content: summary }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ id: "monitor-browser", object: "chat.completion.chunk", created: 0, model: "controlled-monitor-browser-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
	});
}

async function closeServer(server: Server): Promise<void> {
	if (!server.listening) return;
	server.closeAllConnections();
	await new Promise<void>((resolve, reject) => { server.close((error) => error ? reject(error) : resolve()); });
}
