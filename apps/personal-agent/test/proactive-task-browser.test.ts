// Real-browser acceptance for scheduling and completing a proactive personal-agent task (issue #2).

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ProactiveTask } from "../src/shared/contracts.ts";
import { findChromium, startChromium, type ChromiumPage } from "./chromium.ts";

const chromium = findChromium();

test(
	"the PC UI schedules a future task and shows its completed result",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 60_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-proactive-browser-"));
		const model = createScriptedModelServer();
		let service: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
		let browser: ChromiumPage | undefined;
		let simulatedNow = Date.now();
		t.after(async () => {
			try {
				await browser?.close();
			} finally {
				try {
					await service?.close();
				} finally {
					try {
						await closeServer(model.server);
					} finally {
						await rm(directory, { recursive: true, force: true });
					}
				}
			}
		});

		await listen(model.server);
		const modelAddress = model.server.address() as AddressInfo;
		const env: NodeJS.ProcessEnv = {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "controlled-browser-test-model",
			AGENT_MODEL_API_KEY: "controlled-browser-test-key",
			AGENT_STORAGE_PATH: join(directory, "personal-agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		};
		const staticAssets = {
			"index.html": (await readFile(new URL("../public/index.html", import.meta.url), "utf8"))
				.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, ""),
			"app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
			"markdown-it.min.js": await readFile(new URL("../../../node_modules/markdown-it/dist/markdown-it.min.js", import.meta.url), "utf8"),
			"style.css": await readFile(new URL("../public/style.css", import.meta.url), "utf8"),
		};
		service = await startPersonalAgentServer({
			env,
			staticAssets,
			taskServiceOptions: {
				now: () => simulatedNow,
				schedulerIntervalMs: 25,
			},
		});
		const origin = `http://${service.host}:${service.port}`;
		const proactiveResponse = await fetch(`${origin}/api/proactive-tasks`, { signal: AbortSignal.timeout(5_000) });
		assert.equal(proactiveResponse.status, 200, await proactiveResponse.text());
		browser = await startChromium(chromium!);
		await browser.navigate(origin);
		await browser.waitFor(`document.readyState === "complete"`);
		await browser.waitFor(`document.querySelector("#proactive-open-create") !== null`);
		await browser.click('[data-view="proactive"]');
		await browser.waitFor(`new URL(location.href).searchParams.get("view") === "proactive"`);
		assert.equal(
			await browser.evaluate<boolean>(`document.querySelector("#proactive-open-create") !== null`),
			true,
		);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-view > .topbar") === null`), true, "the proactive page should not show the global top bar");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-open-settings") === null`), true, "the proactive page should not show its settings button");
		assert.deepEqual(
			await browser.evaluate<string[]>(`[...document.querySelectorAll("#proactive-task-tabs [role=tab]")].map((tab) => tab.textContent.trim())`),
			["未完成任务 0", "任务执行记录 0"],
			"execution history should be a peer tab beside unfinished tasks",
		);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-open-history") === null`), true);
		const taskLayout = await browser.evaluate<{ readonly top: number; readonly left: number }>(`(() => { const rect = document.querySelector(".proactive-home-header .proactive-eyebrow").getBoundingClientRect(); return { top: rect.top, left: rect.left }; })()`);
		await browser.click('[data-view="plugins"]');
		await browser.waitFor(`document.querySelector("#plugins-view")?.hidden === false`);
		const capabilityLayout = await browser.evaluate<{ readonly top: number; readonly left: number }>(`(() => { const rect = document.querySelector("#plugins-view .secondary-header .eyebrow").getBoundingClientRect(); return { top: rect.top, left: rect.left }; })()`);
		assert.ok(Math.abs(taskLayout.top - capabilityLayout.top) < 1 && Math.abs(taskLayout.left - capabilityLayout.left) < 1, JSON.stringify({ taskLayout, capabilityLayout }));
		await browser.click('[data-view="proactive"]');
		await browser.waitFor(`new URL(location.href).searchParams.get("view") === "proactive"`);

		const request = "Summarize the scheduled task result.";
		const executionAt = Date.now() + 60_000;
		const localDateTime = await browser.evaluate<string>(`(() => {
			const date = new Date(${executionAt});
			return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
		})()`);
		await browser.click("#proactive-open-create");
		await browser.waitFor(`new URL(location.href).searchParams.get("proactiveTask") === "create"`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-create-dialog").open`), true, "task creation should open in a modal dialog");
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-home-screen").hidden === false`), true, "the task page should remain visible behind the modal");
		assert.equal(await browser.evaluate<string>(`document.querySelector("#proactive-submit").textContent.trim()`), "添加");
		await browser.evaluate(`document.querySelector("#proactive-create-dialog").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
		await browser.waitFor(`new URL(location.href).searchParams.has("proactiveTask") === false`);
		await browser.click("#proactive-open-create");
		await browser.waitFor(`new URL(location.href).searchParams.get("proactiveTask") === "create"`);
		await browser.evaluate(`(() => {
			const request = document.querySelector("#proactive-request");
			request.value = ${JSON.stringify(request)};
			request.dispatchEvent(new Event("input", { bubbles: true }));
			const runAt = document.querySelector("#proactive-run-at");
			runAt.value = ${JSON.stringify(localDateTime)};
			runAt.dispatchEvent(new Event("input", { bubbles: true }));
		})()`);
		await browser.click("#proactive-submit");
		await browser.waitFor(`document.querySelector("#proactive-home-screen:not([hidden])") !== null`);
		await browser.waitFor(`new URL(location.href).searchParams.has("proactiveTask") === false`);
		await browser.waitFor(`!document.querySelector("#task-list")?.textContent.includes("正在加载")`);
		assert.equal(await browser.evaluate<boolean>(`[...document.querySelectorAll("#proactive-task-list .proactive-agenda-event")].some((button) => button.textContent.includes(${JSON.stringify(request)}))`), true);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#task-list")?.textContent.includes(${JSON.stringify(request)}) ?? false`), false);
		assert.equal(await browser.evaluate<boolean>(`(() => {
			const card = [...document.querySelectorAll("#proactive-task-list .proactive-agenda-event")]
				.find((button) => button.textContent.includes(${JSON.stringify(request)}));
			const cardBounds = card.getBoundingClientRect();
			const menuBounds = card.parentElement.querySelector(".proactive-task-menu-trigger").getBoundingClientRect();
			return menuBounds.left >= cardBounds.left && menuBounds.right <= cardBounds.right;
		})()`), true);
		const tasks = await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json()) as ProactiveTask[];
		const task = tasks.find((item) => item.request === request);
		assert.ok(task);
		await browser.evaluate(`(() => [...document.querySelectorAll("#proactive-task-list .proactive-agenda-event")]
			.find((button) => button.textContent.includes(${JSON.stringify(request)})).click())()`);
		await browser.click("#proactive-task-open-chat");
		await browser.waitFor(`document.querySelector("#proactive-detail-screen:not([hidden])") !== null`);

		// Advance the injected clock after the UI has accepted and displayed the future local time.
		simulatedNow = executionAt + 1;
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("Scheduled work completed.")`, 30_000);
		assert.equal(model.callCount(), 1, "the scheduled occurrence should invoke the model once");
		assert.equal(await browser.evaluate<string>(`[...document.querySelectorAll("#proactive-task-detail .message-assistant .message-text")].map((item) => item.textContent).find((value) => value === "Scheduled work completed.")`), "Scheduled work completed.");
		await browser.navigate(`${origin}/?view=proactive&conversation=${encodeURIComponent(task.conversationId ?? "")}&proactiveTask=${encodeURIComponent(task.id)}`);
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("Scheduled work completed.")`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-detail-screen")?.hidden === false && document.querySelector(".proactive-page-scroll")?.hidden === true`), true);
		const secondRequest = "A second completed scheduled task.";
		const secondRunAt = new Date(simulatedNow + 300_000).toISOString();
		const secondResponse = await fetch(`${origin}/api/proactive-tasks`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			body: JSON.stringify({ requestId: randomUUID(), request: secondRequest, mode: "chat", runAt: secondRunAt, timeZone: "UTC" }),
		});
		assert.equal(secondResponse.status, 202);
		const secondTask = await secondResponse.json() as ProactiveTask;
		await browser.navigate(`${origin}/?view=proactive`);
		await browser.waitFor(`document.querySelector("#proactive-home-screen:not([hidden])") !== null`);
		await browser.waitFor(`document.querySelector("#proactive-task-list")?.textContent.includes(${JSON.stringify(secondRequest)})`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-task-list")?.textContent.includes(${JSON.stringify(request)}) ?? false`), false);
		await browser.click("#proactive-history-tab");
		await browser.waitFor(`new URL(location.href).searchParams.get("proactiveTask") === "history"`);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-history-tab").getAttribute("aria-selected") === "true"`), true);
		assert.equal(await browser.evaluate<boolean>(`getComputedStyle(document.querySelector(".proactive-schedule-layout")).display === "none"`), true);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-history-screen").getBoundingClientRect().top < document.querySelector("#proactive-task-tabs").getBoundingClientRect().bottom + 30`), true);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-history-occurrence-list")?.textContent.includes(${JSON.stringify(request)}) ?? false`), true);
		assert.equal(await browser.evaluate<boolean>(`document.querySelector("#proactive-history-occurrence-list")?.textContent.includes(${JSON.stringify(secondRequest)}) ?? false`), false);
		simulatedNow = Date.parse(secondRunAt) + 1;
		await waitForTaskState(origin, secondTask.id, "succeeded");
		await browser.waitFor(`document.querySelector("#proactive-history-occurrence-list")?.textContent.includes(${JSON.stringify(secondRequest)})`);
		assert.deepEqual(
			await browser.evaluate<string[]>(`[...document.querySelectorAll("#proactive-history-occurrence-list [data-proactive-task-id]")].map((item) => item.dataset.proactiveTaskId)`),
			[secondTask.id, task.id],
			"completed occurrences should appear newest first",
		);
		await browser.click(`#proactive-history-occurrence-list [data-proactive-task-id="${secondTask.id}"]`);
		await browser.waitFor(`document.querySelector("#proactive-task-editor[open]") !== null`);
		const editedRequest = "An updated completed scheduled task.";
		await browser.evaluate(`(() => {
			const request = document.querySelector("#proactive-edit-request");
			request.value = ${JSON.stringify(editedRequest)};
			request.dispatchEvent(new Event("input", { bubbles: true }));
			const runAt = document.querySelector("#proactive-edit-run-at");
			const date = new Date(Date.now() + 60 * 60_000);
			runAt.value = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
			runAt.dispatchEvent(new Event("input", { bubbles: true }));
		})()`);
		await browser.click("#proactive-task-editor-save");
		await browser.waitFor(`document.querySelector("#proactive-task-editor[open]") === null`);
		const editedTask = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(secondTask.id)}`).then((response) => response.json()) as ProactiveTask;
		assert.equal(editedTask.request, editedRequest, "editing from a completed occurrence should update the task definition");
		await browser.click(`#proactive-history-occurrence-list [data-proactive-task-id="${secondTask.id}"]`);
		await browser.click("#proactive-task-open-chat");
		await browser.waitFor(`document.querySelector(".proactive-history-messages")?.textContent.includes("Scheduled work completed.")`);

		// Regression for issue #2: deleting a recent conversation removes every turn and leaves no stale route.
		const firstTurn = await fetch(`${origin}/api/tasks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: randomUUID(), request: "First turn to delete", mode: "chat" }),
		});
		assert.equal(firstTurn.status, 202);
		const createdTurn = await firstTurn.json() as { readonly id: string; readonly conversationId: string };
		await waitForResearchTask(origin, createdTurn.id, "succeeded");
		const secondTurn = await fetch(`${origin}/api/tasks`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ requestId: randomUUID(), request: "Second turn to delete", mode: "chat", conversationId: createdTurn.conversationId }),
		});
		assert.equal(secondTurn.status, 202);
		const secondCreatedTurn = await secondTurn.json() as { readonly id: string };
		await waitForResearchTask(origin, secondCreatedTurn.id, "succeeded");
		await browser.navigate(origin);
		await browser.waitFor(`document.readyState === "complete" && new URL(location.href).searchParams.get("conversation") === "coordinator-overview"`);
		await browser.waitFor(`document.querySelector("#task-list")?.textContent.includes("First turn to delete")`);
		// The EventSource snapshot can replace the history rows after the initial task request renders them.
		await browser.evaluate<boolean>(`new Promise((resolve) => {
			const history = document.querySelector("#task-list");
			let timeout;
			const observer = new MutationObserver(() => settle());
			const settle = () => {
				clearTimeout(timeout);
				timeout = setTimeout(() => { observer.disconnect(); resolve(true); }, 250);
			};
			observer.observe(history, { childList: true, subtree: true });
			settle();
		})`);
		assert.equal(await browser.evaluate<boolean>(`[...document.querySelectorAll("#task-list .history-item")].filter((item) => item.textContent.includes("First turn to delete")).length === 1`), true);
		await browser.evaluate(`[...document.querySelectorAll("#task-list .history-item-row")]
			.find((row) => row.querySelector(".history-item")?.textContent.includes("First turn to delete"))
			.querySelector(".proactive-task-menu-trigger").click()`);
		await browser.waitFor(`document.querySelector(".conversation-menu-popup[role=menu]:not([hidden])") !== null`);
		const popupPosition = await browser.evaluate<{ readonly besideTrigger: boolean; readonly top: number; readonly bottom: number; readonly height: number; readonly position: string; readonly inlineTop: string; readonly trigger: { readonly left: number; readonly right: number } }>(`(() => {
			const trigger = document.querySelector("#task-list .history-item-menu .proactive-task-menu-trigger").getBoundingClientRect();
			const popup = document.querySelector(".conversation-menu-popup[role=menu]").getBoundingClientRect();
			const besideTrigger = popup.left >= trigger.right || popup.right <= trigger.left;
			const popupElement = document.querySelector(".conversation-menu-popup[role=menu]");
			return { besideTrigger, top: popup.top, bottom: popup.bottom, height: window.innerHeight, position: getComputedStyle(popupElement).position, inlineTop: popupElement.style.top, trigger: { left: trigger.left, right: trigger.right } };
		})()`);
		assert.equal(popupPosition.besideTrigger && popupPosition.top >= 0 && popupPosition.bottom <= popupPosition.height, true, JSON.stringify(popupPosition));
		await browser.evaluate(`[...document.querySelectorAll(".conversation-menu-popup [role=menuitem]")]
			.find((item) => item.textContent.includes("永久删除")).click()`);
		await browser.waitFor(`!document.querySelector("#task-list")?.textContent.includes("First turn to delete")`);
		assert.equal(new URL(await browser.evaluate<string>("location.href")).searchParams.get("conversation"), "coordinator-overview");
		const remainingTasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as readonly { readonly conversationId: string }[];
		assert.equal(remainingTasks.some((item) => item.conversationId === createdTurn.conversationId), false);
	},
);

function createScriptedModelServer(): { readonly server: Server; callCount(): number } {
	let calls = 0;
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		for await (const _chunk of request) {
			// Consume the request body before returning the scripted model response.
		}
		calls += 1;
		writeCompletion(response);
	});
	return { server, callCount: () => calls };
}

function writeCompletion(response: ServerResponse): void {
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
	});
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-proactive-browser",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-browser-test-model",
		choices: [{ index: 0, delta: { role: "assistant", content: "Scheduled work completed." }, finish_reason: null }],
	})}\n\n`);
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-proactive-browser",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-browser-test-model",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	})}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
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

async function closeServer(server: Server): Promise<void> {
	if (!server.listening) return;
	server.closeAllConnections();
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
	});
}

async function waitForTaskState(origin: string, id: string, state: ProactiveTask["state"]): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		const task = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(id)}`).then((response) => response.json()) as ProactiveTask;
		if (task.state === state) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`Timed out waiting for task ${id} to enter state ${state}.`);
}

async function waitForResearchTask(origin: string, id: string, state: "succeeded"): Promise<void> {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		const task = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`).then((response) => response.json()) as { readonly state: string };
		if (task.state === state) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error(`Timed out waiting for task ${id} to enter state ${state}.`);
}
