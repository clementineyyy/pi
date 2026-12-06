// Public HTTP/SSE coverage for durable one-time proactive tasks (issue #2).

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ProactiveOccurrence, ProactiveTask } from "../src/shared/contracts.ts";

// Regression coverage for GitHub issue #9.
test("one-time proactive tasks remain scheduled through restart and execute once when due", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-proactive-"));
	const databasePath = join(directory, "agent.sqlite");
	const calls: string[] = [];
	const model = createModelEndpoint(calls);
	await listen(model);
	t.after(async () => {
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	let clock = Date.now();
	const modelAddress = model.address() as AddressInfo;
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "controlled-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: databasePath,
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	};
	const options = { env, taskServiceOptions: { now: () => clock, schedulerIntervalMs: 10 } };
	let service = await startPersonalAgentServer(options);
	let origin = `http://${service.host}:${service.port}`;

	try {
		for (const invalid of [
			{ requestId: "bad-date", request: "invalid date", runAt: "2025-02-31T10:00:00Z" },
			{ requestId: "bad-cadence", request: "invalid cadence", runAt: new Date(clock).toISOString(), cadence: { unit: "days", interval: 0 } },
			{ requestId: "bad-zone", request: "invalid time zone", runAt: new Date(clock).toISOString(), timeZone: "Not/AZone" },
		]) {
			const invalidResponse = await fetch(`${origin}/api/proactive-tasks`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(invalid),
			});
			assert.equal(invalidResponse.status, 400);
		}
		const request = {
			requestId: "scheduled-once-1",
			request: "Summarize today's priorities.",
			runAt: new Date(clock + 60_000).toISOString(),
		};
		const accepted = await createProactiveTask(origin, request);
		assert.equal(accepted.state, "scheduled");
		assert.equal(accepted.runAt, request.runAt);
		assert.equal(calls.length, 0);
		const initialHistory = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(accepted.id)}/history`).then((response) => response.json()) as ProactiveOccurrence[];
		assert.deepEqual(initialHistory, [], "scheduled work has no occurrence result before execution starts");

		const duplicate = await createProactiveTask(origin, request);
		assert.equal(duplicate.id, accepted.id);
		const listed = await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json()) as ProactiveTask[];
		assert.equal(listed.length, 1);
		assert.equal(listed[0]?.state, "scheduled");
		const fetched = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(accepted.id)}`);
		assert.equal(fetched.status, 200);
		assert.equal((await fetched.json() as ProactiveTask).id, accepted.id);

		const stream = new SseReader(await fetch(`${origin}/api/proactive-tasks/events`));
		const snapshot = await stream.next();
		assert.equal(snapshot.event, "snapshot");
		assert.equal((snapshot.data as ProactiveTask[])[0]?.id, accepted.id);

		clock += 60_000;
		await waitFor(() => calls.length === 1 ? true : undefined);
		const liveCompletion = await nextTaskWithState(stream, "succeeded");
		assert.equal(liveCompletion.id, accepted.id);
		assert.equal(liveCompletion.summary, "Priorities summarized.");
		await stream.cancel();

		const secondRequest = {
			requestId: "scheduled-once-2",
			request: "Summarize tomorrow's priorities.",
			runAt: new Date(clock + 60_000).toISOString(),
		};
		const acceptedBeforeRestart = await createProactiveTask(origin, secondRequest);
		assert.equal(acceptedBeforeRestart.state, "scheduled");

		await service.close();
		for (const suffix of ["", "-wal", "-shm"]) await rm(`${databasePath}${suffix}`, { force: true });
		clock += 60_000;
		service = await startPersonalAgentServer(options);
		origin = `http://${service.host}:${service.port}`;
		await waitFor(() => calls.length === 2 ? true : undefined);
		const completed = await waitFor(async () => {
			const task = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(acceptedBeforeRestart.id)}`).then((response) => response.json()) as ProactiveTask;
			return task.state === "succeeded" ? task : undefined;
		});
		assert.equal(completed.summary, "Priorities summarized.");
		assert.equal(completed.conversationId, acceptedBeforeRestart.conversationId);
		assert.equal(calls.length, 2, "restart recovery must submit the due request once");
		const completedStream = new SseReader(await fetch(`${origin}/api/proactive-tasks/events`));
		const reconnectSnapshot = await completedStream.next();
		assert.equal(reconnectSnapshot.event, "snapshot");
		const recovered = (reconnectSnapshot.data as ProactiveTask[]).find((task) => task.id === acceptedBeforeRestart.id);
		assert.equal(recovered?.state, "succeeded");
		assert.equal(recovered?.summary, "Priorities summarized.");
		await completedStream.cancel();
		const history = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(acceptedBeforeRestart.id)}/history`).then((response) => response.json()) as ProactiveOccurrence[];
		assert.equal(history.length, 1);
		assert.equal(history[0]?.id, acceptedBeforeRestart.id);
		assert.equal(history[0]?.scheduledAt, secondRequest.runAt);
		assert.ok(history[0]?.startedAt);
		assert.ok(history[0]?.completedAt);
		assert.equal(history[0]?.state, "succeeded");
		assert.equal(history[0]?.conversationId, acceptedBeforeRestart.conversationId);
		const exported = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
			readonly files: readonly { readonly content: string }[];
		};
		assert.ok(exported.files.some((file) => file.content.includes("Priorities summarized.")), "a settled scheduled occurrence is retained in its session archive");
	} finally {
		await service.close();
	}
});

// Regression coverage for GitHub issue #9.
test("deleting a proactive task removes its archive and execution history across restart", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-controls-"));
	const sessionArchiveDir = join(directory, "sessions");
	const model = createModelEndpoint([]);
	await listen(model);
	const clock = Date.now();
	const address = model.address() as AddressInfo;
	let service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir },
		taskServiceOptions: { now: () => clock, schedulerIntervalMs: 10 },
	});
	let serviceClosed = false;
	t.after(async () => {
		if (!serviceClosed) await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const task = await createProactiveTask(origin, { requestId: "controls-1", request: "Pause and cancel me.", runAt: new Date(clock + 60_000).toISOString() });
	const paused = await fetch(`${origin}/api/proactive-tasks/${task.id}/pause`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resumeAt: new Date(clock + 120_000).toISOString() }) }).then((response) => response.json()) as ProactiveTask;
	assert.equal(paused.state, "paused");
	assert.equal(paused.pausedUntil, new Date(clock + 120_000).toISOString());
	const resumed = await fetch(`${origin}/api/proactive-tasks/${task.id}/resume`, { method: "POST" }).then((response) => response.json()) as ProactiveTask;
	assert.equal(resumed.state, "scheduled");
	const cancelled = await fetch(`${origin}/api/proactive-tasks/${task.id}/cancel`, { method: "POST" }).then((response) => response.json()) as ProactiveTask;
	assert.equal(cancelled.state, "cancelled");
	const archiveName = (await readdir(sessionArchiveDir)).find((name) => name.endsWith(".jsonl"));
	assert.ok(archiveName, "the proactive task owns a JSONL session archive");
	const restoredArchive = join(directory, "restored-session.jsonl");
	await copyFile(join(sessionArchiveDir, archiveName), restoredArchive);
	const deleted = await fetch(`${origin}/api/proactive-tasks/${task.id}`, { method: "DELETE" }).then((response) => response.json()) as ProactiveTask;
	assert.equal(deleted.state, "deleted");
	assert.equal(await fetch(`${origin}/api/proactive-tasks/${task.id}`).then((response) => response.status), 404);
	assert.equal(await fetch(`${origin}/api/proactive-tasks/${task.id}/history`).then((response) => response.status), 404);
	assert.equal((await fetch(`${origin}/api/proactive-tasks`).then((response) => response.json() as Promise<ProactiveTask[]>)).some((item) => item.id === task.id), false);
	assert.equal((await readdir(sessionArchiveDir)).includes(archiveName), false);
	await service.close();
	serviceClosed = true;
	await copyFile(restoredArchive, join(sessionArchiveDir, archiveName));
	service = await startPersonalAgentServer({
		env: { AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`, AGENT_MODEL_ID: "controlled-test-model", AGENT_MODEL_API_KEY: "controlled-test-key", AGENT_STORAGE_PATH: join(directory, "agent.sqlite"), AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir },
		taskServiceOptions: { now: () => clock, schedulerIntervalMs: 10 },
	});
	serviceClosed = false;
	const restartedOrigin = `http://${service.host}:${service.port}`;
	assert.equal((await readdir(sessionArchiveDir)).includes(archiveName), false);
	assert.equal(await fetch(`${restartedOrigin}/api/proactive-tasks/${task.id}`).then((response) => response.status), 404);
	assert.equal((await fetch(`${restartedOrigin}/api/proactive-tasks`).then((response) => response.json() as Promise<ProactiveTask[]>)).some((item) => item.id === task.id), false);
});

// Regression coverage for GitHub issue #9.
test("monitoring tasks deduplicate exact source events, serialize changed content, and recover accepted work after restart", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-monitoring-"));
	const databasePath = join(directory, "agent.sqlite");
	const calls: string[] = [];
	let releaseFirst: () => void = () => {};
	const firstReply = new Promise<void>((resolve) => { releaseFirst = resolve; });
	const model = createModelEndpoint(calls, [
		async (call) => { await firstReply; writeCompletion(call.response, "First event handled."); },
		async (call) => writeCompletion(call.response, "Changed event handled."),
		async (call) => await call.aborted,
		async (call) => writeCompletion(call.response, "Recovered event handled."),
	]);
	await listen(model);
	t.after(async () => { await close(model); await rm(directory, { recursive: true, force: true }); });
	const address = model.address() as AddressInfo;
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
		AGENT_MODEL_ID: "controlled-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: databasePath,
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	};
	const options = { env, taskServiceOptions: { schedulerIntervalMs: 10 } };
	let service = await startPersonalAgentServer(options);
	let origin = `http://${service.host}:${service.port}`;
	try {
		const task = await createMonitoringTask(origin, { requestId: "monitor-1", request: "Notify me about new creator uploads." });
		assert.equal(task.kind, "monitoring");
		assert.equal(task.state, "scheduled");
		assert.equal(task.runAt, undefined);
		const firstEvent = { source: "creator-feed", eventId: "video-7", content: "Title: First upload" };
		assert.deepEqual(await postMonitorEvent(origin, task.id, firstEvent), { accepted: true, duplicate: false });
		const acceptedExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
			readonly files: readonly { readonly content: string }[];
		};
		assert.ok(acceptedExport.files.some((file) => file.content.includes("Title: First upload")), "an accepted source event is archived before HTTP acknowledgement");
		await waitFor(() => calls.length === 1 ? true : undefined);
		assert.deepEqual(await postMonitorEvent(origin, task.id, firstEvent), { accepted: true, duplicate: true });
		assert.deepEqual(await postMonitorEvent(origin, task.id, { ...firstEvent, content: "Title: Updated upload" }), { accepted: true, duplicate: false });
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(calls.length, 1, "a changed event must wait until the current event finishes");
		releaseFirst();
		await waitFor(() => calls.length === 2 ? true : undefined);
		const historyAfterChanges = await waitFor(async () => {
			const history = await fetch(`${origin}/api/proactive-tasks/${task.id}/history`).then((response) => response.json()) as ProactiveOccurrence[];
			return history.length === 2 ? history : undefined;
		});
		assert.deepEqual(historyAfterChanges.map((record) => record.summary), ["First event handled.", "Changed event handled."]);
		const settledExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
			readonly files: readonly { readonly content: string }[];
		};
		assert.ok(settledExport.files.some((file) => file.content.includes("First event handled.")), "settled occurrence details are archived before they are returned");
		assert.equal((await fetch(`${origin}/api/proactive-tasks/${task.id}`).then((response) => response.json() as Promise<ProactiveTask>)).state, "scheduled");

		assert.deepEqual(await postMonitorEvent(origin, task.id, { source: "creator-feed", eventId: "video-8", content: "Title: Another upload" }), { accepted: true, duplicate: false });
		await waitFor(() => calls.length === 3 ? true : undefined);
		await service.close();
		service = await startPersonalAgentServer(options);
		origin = `http://${service.host}:${service.port}`;
		await waitFor(() => calls.length === 4 ? true : undefined);
		const recoveredHistory = await waitFor(async () => {
			const history = await fetch(`${origin}/api/proactive-tasks/${task.id}/history`).then((response) => response.json()) as ProactiveOccurrence[];
			return history.length === 3 ? history : undefined;
		});
		assert.equal(recoveredHistory[2]?.summary, "Recovered event handled.");
		assert.equal(recoveredHistory[2]?.state, "succeeded");
		const reopenedExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as {
			readonly files: readonly { readonly content: string }[];
		};
		assert.ok(reopenedExport.files.some((file) => file.content.includes("Title: Another upload")), "the accepted source event survives service restart in JSONL");
		assert.ok(reopenedExport.files.some((file) => file.content.includes("Recovered event handled.")), "the settled occurrence survives service restart in JSONL");
		assert.equal((await fetch(`${origin}/api/proactive-tasks/${task.id}`).then((response) => response.json() as Promise<ProactiveTask>)).state, "scheduled");
		const cancelResponse = await fetch(`${origin}/api/proactive-tasks/${task.id}/cancel`, { method: "POST" });
		assert.equal(cancelResponse.status, 404, "monitoring work cannot be canceled one event at a time");
	} finally {
		await service.close();
	}
});

// Regression coverage for GitHub issue #9.
test("recurring tasks skip missed overlapping times, recover one occurrence, and retain ordered history", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-recurring-"));
	const databasePath = join(directory, "agent.sqlite");
	const calls: string[] = [];
	const model = createModelEndpoint(calls, [
		async (call) => await call.aborted,
		async (call) => writeCompletion(call.response, "First recurring result."),
		async (call) => writeCompletion(call.response, "Second recurring result."),
	]);
	await listen(model);
	t.after(async () => {
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});

	let clock = Date.now();
	const firstRunAt = new Date(clock + 60_000).toISOString();
	const modelAddress = model.address() as AddressInfo;
	const env: NodeJS.ProcessEnv = {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "controlled-test-model",
		AGENT_MODEL_API_KEY: "controlled-test-key",
		AGENT_STORAGE_PATH: databasePath,
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
	};
	const options = { env, taskServiceOptions: { now: () => clock, schedulerIntervalMs: 10, proactiveTimeoutMs: { chat: 24 * 60 * 60 * 1_000 } } };
	let service = await startPersonalAgentServer(options);
	let origin = `http://${service.host}:${service.port}`;

	try {
		const request = {
			requestId: "recurring-hourly-1",
			request: "Summarize the current priorities.",
			runAt: firstRunAt,
			cadence: { unit: "hours" as const, interval: 1 },
			timeZone: "UTC",
		};
		const accepted = await createProactiveTask(origin, request);
		assert.equal(accepted.state, "scheduled");
		assert.deepEqual(accepted.cadence, request.cadence);
		assert.equal(accepted.timeZone, "UTC");

		clock = Date.parse(firstRunAt);
		await waitFor(() => calls.length === 1 ? true : undefined);
		clock += 3.5 * 60 * 60 * 1_000;
		await new Promise((resolve) => setTimeout(resolve, 60));
		assert.equal(calls.length, 1, "a running occurrence must prevent overlap and catch-up submissions");

		await service.close();
		service = await startPersonalAgentServer(options);
		origin = `http://${service.host}:${service.port}`;
		await waitFor(() => calls.length === 2 ? true : undefined);
		const firstHistory = await waitFor(async () => {
			const entries = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(accepted.id)}/history`).then((response) => response.json()) as ProactiveOccurrence[];
			return entries.length === 1 ? entries : undefined;
		});
		assert.equal(firstHistory[0]?.scheduledAt, firstRunAt);
		assert.equal(firstHistory[0]?.state, "succeeded");
		assert.equal(firstHistory[0]?.summary, "First recurring result.");
		assert.equal(firstHistory[0]?.conversationId, accepted.conversationId);
		assert.equal(firstHistory[0]?.id, JSON.stringify([accepted.id, firstRunAt]));

		const afterFirst = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(accepted.id)}`).then((response) => response.json()) as ProactiveTask;
		assert.equal(afterFirst.state, "scheduled");
		assert.equal(afterFirst.runAt, new Date(Date.parse(firstRunAt) + 4 * 60 * 60 * 1_000).toISOString());
		const repeatedSubmit = await createProactiveTask(origin, request);
		assert.equal(repeatedSubmit.id, accepted.id);
		assert.equal(calls.length, 2, "retrying the original schedule request must not create another occurrence");

		clock = Date.parse(afterFirst.runAt);
		await waitFor(() => calls.length === 3 ? true : undefined);
		const orderedHistory = await waitFor(async () => {
			const entries = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(accepted.id)}/history`).then((response) => response.json()) as ProactiveOccurrence[];
			return entries.length === 2 ? entries : undefined;
		});
		assert.deepEqual(orderedHistory.map((entry) => entry.scheduledAt), [firstRunAt, afterFirst.runAt]);
		assert.equal(orderedHistory[1]?.state, "succeeded");
		assert.equal(orderedHistory[1]?.summary, "Second recurring result.");
		const finalTask = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(accepted.id)}`).then((response) => response.json()) as ProactiveTask;
		assert.equal(finalTask.state, "scheduled");
		assert.equal(calls.length, 3);
	} finally {
		await service.close();
	}
});

class SseReader {
	private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
	private readonly decoder = new TextDecoder();
	private buffered = "";

	constructor(response: Response) {
		assert.equal(response.status, 200);
		assert.ok(response.body);
		this.reader = response.body.getReader();
	}

	async next(): Promise<{ readonly event: string; readonly data: unknown }> {
		for (;;) {
			const end = this.buffered.indexOf("\n\n");
			if (end >= 0) {
				const block = this.buffered.slice(0, end);
				this.buffered = this.buffered.slice(end + 2);
				const event = block.split("\n").find((line) => line.startsWith("event: "))?.slice(7) ?? "message";
				const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
				if (data !== undefined) return { event, data: JSON.parse(data) as unknown };
				continue;
			}
			const { done, value } = await this.reader.read();
			if (done) throw new Error("The SSE stream ended before the expected event.");
			this.buffered += this.decoder.decode(value, { stream: true });
		}
	}

	cancel(): Promise<void> {
		return this.reader.cancel();
	}
}

async function nextTaskWithState(stream: SseReader, state: ProactiveTask["state"]): Promise<ProactiveTask> {
	for (;;) {
		const event = await stream.next();
		if (event.event !== "task") continue;
		const task = event.data as ProactiveTask;
		if (task.state === state) return task;
	}
}

async function createProactiveTask(
	origin: string,
	request: { readonly requestId: string; readonly request: string; readonly runAt: string },
): Promise<ProactiveTask> {
	const response = await fetch(`${origin}/api/proactive-tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(request),
	});
	assert.equal(response.status, 202);
	return await response.json() as ProactiveTask;
}

async function createMonitoringTask(
	origin: string,
	request: { readonly requestId: string; readonly request: string },
): Promise<ProactiveTask> {
	const response = await fetch(`${origin}/api/proactive-tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ ...request, kind: "monitoring" }),
	});
	assert.equal(response.status, 202);
	return await response.json() as ProactiveTask;
}

async function postMonitorEvent(
	origin: string,
	taskId: string,
	event: { readonly source: string; readonly eventId: string; readonly content: string },
): Promise<{ readonly accepted: boolean; readonly duplicate: boolean }> {
	const response = await fetch(`${origin}/api/proactive-tasks/${encodeURIComponent(taskId)}/events`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(event),
	});
	assert.ok(response.status === 200 || response.status === 202, `Unexpected monitor event response: ${response.status}`);
	return await response.json() as { readonly accepted: boolean; readonly duplicate: boolean };
}

type ModelCall = {
	readonly body: string;
	readonly response: ServerResponse;
	readonly aborted: Promise<void>;
};

type ModelReply = (call: ModelCall) => Promise<void>;

function createModelEndpoint(calls: string[], replies: readonly ModelReply[] = []): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") {
			response.writeHead(404).end();
			return;
		}
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		let resolveAborted = (): void => {};
		const aborted = new Promise<void>((resolve) => {
			resolveAborted = resolve;
		});
		response.once("close", () => {
			if (!response.writableEnded) resolveAborted();
		});
		const call = { body, response, aborted };
		const reply = replies[calls.length];
		calls.push(body);
		try {
			if (reply) await reply(call);
			else writeCompletion(response, "Priorities summarized.");
		} catch (error) {
			if (!response.destroyed && !response.headersSent) response.writeHead(500).end(String(error));
		}
	});
}

function writeCompletion(response: ServerResponse, answer: string): void {
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
	});
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-proactive",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-test-model",
		choices: [{ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }],
	})}\n\n`);
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-proactive",
		object: "chat.completion.chunk",
		created: 0,
		model: "controlled-test-model",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	})}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error("Timed out waiting for the proactive task.");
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
