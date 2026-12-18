// Verifies the durable update endpoint applies task settings to the next occurrence.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo, Server } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ProactiveTask } from "../src/shared/contracts.ts";

test("editing a scheduled task immediately updates its persisted schedule", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-task-settings-"));
	const model = createModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const now = Date.parse("2026-03-01T00:00:00.000Z");
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "task-settings-server-model",
			AGENT_MODEL_API_KEY: "task-settings-server-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { now: () => now, schedulerIntervalMs: 60_000 },
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const createdResponse = await fetch(`${origin}/api/proactive-tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			requestId: "task-settings-update",
			request: "Summarize project changes every day.",
			runAt: new Date(now + 60 * 60_000).toISOString(),
			cadence: { interval: 1, unit: "days" },
			timeZone: "UTC",
			quietPeriodMs: 30_000,
		}),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ProactiveTask;

	const updatedRunAt = new Date(now + 2 * 60 * 60_000).toISOString();
	const updateResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(created.id)}`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			request: "Summarize project changes every weekday.",
			runAt: updatedRunAt,
			cadence: null,
			timeZone: "Asia/Shanghai",
			quietPeriodMs: 60_000,
		}),
	});
	assert.equal(updateResponse.status, 200);
	const updated = await updateResponse.json() as ProactiveTask;
	assert.equal(updated.id, created.id);
	assert.equal(updated.request, "Summarize project changes every weekday.");
	assert.equal(updated.runAt, updatedRunAt);
	assert.equal(updated.cadence, undefined, "clearing recurrence should make the task one-time");
	assert.equal(updated.timeZone, "Asia/Shanghai");
	assert.equal(updated.quietPeriodMs, 60_000);
	assert.equal(updated.state, "scheduled");

	const persistedResponse = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(created.id)}`);
	assert.equal(persistedResponse.status, 200);
	assert.deepEqual(await persistedResponse.json(), updated, "a subsequent read should see the new definition");

	const historyResponse = await fetch(`${origin}/api/proactive-tasks/history`);
	assert.equal(historyResponse.status, 200);
	assert.deepEqual(await historyResponse.json(), []);
	const invalidUpdate = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(created.id)}`, {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ request: "Invalid cadence", runAt: updatedRunAt, cadence: { interval: 0, unit: "days" } }),
	});
	assert.equal(invalidUpdate.status, 400);
});

function createModelServer(): Server {
	return createServer((_request, response) => response.writeHead(404).end());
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
	});
}
