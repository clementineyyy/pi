// Real-browser acceptance for recurring task cadence, execution, and visible history (issue #2).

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

test(
	"the PC UI keeps a daily task active and displays two completed occurrences",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 90_000 },
	async (t) => {
		const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-recurring-browser-"));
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
			AGENT_MODEL_ID: "controlled-recurring-browser-model",
			AGENT_MODEL_API_KEY: "controlled-recurring-browser-key",
			AGENT_STORAGE_PATH: join(directory, "personal-agent.sqlite"),
		};
		const staticAssets = {
			"index.html": (await readFile(new URL("../public/index.html", import.meta.url), "utf8"))
				.replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/gu, ""),
			"app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
			"style.css": await readFile(new URL("../public/style.css", import.meta.url), "utf8"),
		};
		service = await startPersonalAgentServer({
			env,
			staticAssets,
			taskServiceOptions: {
				now: () => simulatedNow,
				schedulerIntervalMs: 20,
			},
		});
		const origin = `http://${service.host}:${service.port}`;
		browser = await startChromium(chromium!);
		await browser.navigate(origin);
		await browser.waitFor(`document.querySelector("#proactive-task-list")?.textContent !== "正在加载…"`);
		await browser.click('[data-view="proactive"]');

		const request = "Check my daily priorities and summarize the result.";
		const firstExecutionAt = await browser.evaluate<number>(`Date.now() + 300000`);
		const localDateTime = await browser.evaluate<string>(`(() => {
			const date = new Date(${firstExecutionAt});
			return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
		})()`);
		await browser.click("#proactive-task-list .proactive-action-card:first-child");
		await browser.evaluate(`(() => {
			const scheduleKind = document.querySelector("#proactive-schedule-kind");
			scheduleKind.value = "recurring";
			scheduleKind.dispatchEvent(new Event("change", { bubbles: true }));
			const interval = document.querySelector("#proactive-cadence-interval");
			interval.value = "1";
			interval.dispatchEvent(new Event("input", { bubbles: true }));
			const unit = document.querySelector("#proactive-cadence-unit");
			unit.value = "days";
			unit.dispatchEvent(new Event("change", { bubbles: true }));
			const request = document.querySelector("#proactive-request");
			request.value = ${JSON.stringify(request)};
			request.dispatchEvent(new Event("input", { bubbles: true }));
			const runAt = document.querySelector("#proactive-run-at");
			runAt.value = ${JSON.stringify(localDateTime)};
			runAt.dispatchEvent(new Event("input", { bubbles: true }));
		})()`);
		await browser.click("#proactive-submit");
		await browser.waitFor(`document.querySelector('.proactive-detail-card [data-state="scheduled"]') !== null`);
		const scheduledLabel = await browser.evaluate<string>(`document.querySelector(".proactive-detail-card .proactive-task-schedule")?.textContent ?? ""`);
		assert.match(scheduledLabel, /每\s*1\s*天/u);

		const scheduled = await waitFor(async () => {
			const tasks = await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json()) as ProactiveTask[];
			return tasks.find((task) => task.request === request);
		});
	const scheduledRunAt = scheduled.runAt;
		assert.ok(scheduledRunAt);
		assert.deepEqual(scheduled.cadence, { interval: 1, unit: "days" });
		const timeZone = await browser.evaluate<string>(`Intl.DateTimeFormat().resolvedOptions().timeZone`);
		assert.equal(scheduled.timeZone, timeZone);

		// Move the controlled clock to the first due time without waiting five real minutes.
		simulatedNow = Date.parse(scheduledRunAt) + 1;
		await waitFor(async () => model.callCount() === 1 ? true : undefined);
		const afterFirst = await waitFor(async () => {
			const task = await getTask(origin, scheduled.id);
			return task.state === "scheduled" && task.runAt !== undefined && Date.parse(task.runAt) > Date.parse(scheduledRunAt) ? task : undefined;
		});
		const afterFirstRunAt = afterFirst.runAt;
		assert.ok(afterFirstRunAt);
		assert.ok(Date.parse(afterFirstRunAt) > simulatedNow, "the next daily occurrence should remain in the future");
		await browser.waitFor(`document.querySelector(".proactive-detail-card .proactive-task-schedule")?.textContent !== ${JSON.stringify(scheduledLabel)}`);
		const afterFirstLabel = await browser.evaluate<string>(`document.querySelector(".proactive-detail-card .proactive-task-schedule")?.textContent ?? ""`);
		assert.match(afterFirstLabel, /每\s*1\s*天/u, "the task card should continue displaying its daily cadence");
		const firstHistoryResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(scheduled.id)}/history`);
		assert.equal(firstHistoryResponse.status, 200);
		const firstHistory = await firstHistoryResponse.json() as readonly { readonly summary?: string }[];
		assert.equal(firstHistory.length, 1, "the first occurrence should have one durable history record");
		assert.equal(firstHistory[0]?.summary, "Recurring occurrence 1 completed.");

		await browser.waitFor(`document.querySelectorAll(".proactive-history-messages .message-row").length === 2`);
		assert.equal(
			await browser.evaluate<number>(`document.querySelectorAll(".proactive-history-messages .message-row").length`),
			2,
			await browser.evaluate<string>(`document.querySelector(".proactive-history-content")?.textContent ?? ""`),
		);
		assert.match(
			await browser.evaluate<string>(`document.querySelector(".proactive-history-messages")?.textContent ?? ""`),
			/Recurring occurrence 1 completed\./u,
		);
		assert.equal(await browser.evaluate<number>(`document.querySelectorAll(".proactive-history-messages .message-time").length`), 2);

		// Advancing to the persisted next run exercises another occurrence of the same definition.
		simulatedNow = Date.parse(afterFirstRunAt) + 1;
		await waitFor(async () => model.callCount() === 2 ? true : undefined);
		const afterSecond = await waitFor(async () => {
			const task = await getTask(origin, scheduled.id);
			return task.state === "scheduled" && task.runAt !== undefined && Date.parse(task.runAt) > Date.parse(afterFirstRunAt) ? task : undefined;
		});
		const afterSecondRunAt = afterSecond.runAt;
		assert.ok(afterSecondRunAt);
		assert.ok(Date.parse(afterSecondRunAt) > simulatedNow, "the recurring task should retain a future next occurrence");
		await browser.waitFor(`document.querySelector(".proactive-detail-card .proactive-task-schedule")?.textContent !== ${JSON.stringify(afterFirstLabel)}`);
		const afterSecondLabel = await browser.evaluate<string>(`document.querySelector(".proactive-detail-card .proactive-task-schedule")?.textContent ?? ""`);
		assert.match(afterSecondLabel, /每\s*1\s*天/u, "the next occurrence should remain visible with its cadence");
		await browser.waitFor(`document.querySelectorAll(".proactive-history-messages .message-row").length === 4`);
		const historyText = await browser.evaluate<string>(`[...document.querySelectorAll(".proactive-history-messages .message-row")].map((item) => item.textContent).join("\\n")`);
		assert.match(historyText, /Recurring occurrence 1 completed\./u);
		assert.match(historyText, /Recurring occurrence 2 completed\./u);
		assert.equal(model.callCount(), 2, "two due times should produce exactly two model calls");
		await browser.click('[data-view="proactive"]');
		await browser.evaluate(`(() => {
			const button = [...document.querySelectorAll("#proactive-task-list .proactive-action-card")]
				.find((item) => item.getAttribute("aria-label")?.startsWith(${JSON.stringify(request)}));
			button.click();
		})()`);
		await browser.waitFor(`document.querySelector("#proactive-detail-title")?.textContent === ${JSON.stringify(request)}`);
		await browser.waitFor(`document.querySelectorAll(".proactive-history-messages .message-row").length === 4`);
	},
);

async function getTask(origin: string, id: string): Promise<ProactiveTask> {
	const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(id)}`);
	assert.equal(response.status, 200);
	return await response.json() as ProactiveTask;
}

function createScriptedModelServer(): { readonly server: Server; callCount(): number } {
	let calls = 0;
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		for await (const _chunk of request) {
			// Read the entire request before returning its deterministic completion.
		}
		calls += 1;
		writeCompletion(response, `Recurring occurrence ${calls} completed.`);
	});
	return { server, callCount: () => calls };
}

function writeCompletion(response: ServerResponse, summary: string): void {
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
	});
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-recurring-browser",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-recurring-browser-model",
		choices: [{ index: 0, delta: { role: "assistant", content: summary }, finish_reason: null }],
	})}\n\n`);
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-recurring-browser",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-recurring-browser-model",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	})}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for the recurring task state.");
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
