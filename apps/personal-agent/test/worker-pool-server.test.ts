// Verifies coordinator task routes reach the configured persistent worker pool.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

test("the HTTP task API creates and restores tasks through its worker pool", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-server-"));
	const modelRequests: string[] = [];
	const model = createModelServer(modelRequests);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const options = { env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "worker-server-test-model",
			AGENT_MODEL_API_KEY: "worker-server-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "coordinator-sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "coordinator"),
			AGENT_WORKER_COUNT: "1",
		} };
	let service = await startPersonalAgentServer(options);
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const memoryResponse = await fetch(`${origin}/api/memories`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ category: "preferences", content: "Worker memory fixture must be available across assignments." }),
	});
	assert.equal(memoryResponse.status, 201);
	const createdResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "server-worker-task", request: "Answer through a worker." }),
	});
	assert.equal(createdResponse.status, 202);
	const created = await createdResponse.json() as ResearchTask;
	assert.equal(created.conversationId, "coordinator-overview");

	const completed = await waitForTask(origin, "server-worker-task");
	assert.equal(completed.workerId, "worker-1");
	assert.equal(completed.workerName, "任务执行负责人");
	assert.equal(completed.state, "succeeded");
	const listed = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
	assert.equal(listed.find((task) => task.id === "server-worker-task")?.summary, "The configured worker completed this task.");
	assert.ok(modelRequests.some((body) => body.includes("Worker memory fixture must be available across assignments.")), "the worker reads confirmed memory from the shared cross-task store");
	const directFollowUpResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "direct-worker-follow-up", request: "Add one more sentence to this result.", conversationId: completed.conversationId, delivery: "followUp" }),
	});
	assert.equal(directFollowUpResponse.status, 202);
	const directFollowUp = await waitForTask(origin, "direct-worker-follow-up");
	assert.equal(directFollowUp.conversationId, completed.conversationId);
	assert.equal(directFollowUp.workerId, completed.workerId);
	assert.equal(directFollowUp.workerName, completed.workerName);
	assert.ok(modelRequests.filter((body) => body.includes("Worker memory fixture must be available across assignments.")).length >= 3, "the coordinator and subsequent worker turns can read shared memory");
	const taskContext = await readEventSnapshot(`${origin}/api/conversations/${encodeURIComponent(completed.conversationId)}/events`);
	assert.deepEqual(taskContext.map((task) => task.request), [completed.request, directFollowUp.request]);
	const conversations = await fetch(`${origin}/api/conversations`).then((response) => response.json()) as { readonly conversationId: string }[];
	assert.ok(conversations.some((conversation) => conversation.conversationId === created.conversationId));
	const workerConversationEntries = conversations.filter((conversation) => conversation.conversationId === completed.conversationId) as { readonly title?: string }[];
	assert.equal(workerConversationEntries.length, 1, "follow-up turns remain one worker conversation in the sidebar and task menu");
	assert.equal(workerConversationEntries[0]?.title, completed.conversationTitle ?? completed.request.slice(0, 80), "the conversation title stays based on the first worker request after a follow-up");
	const firstSnapshot = await readEventSnapshot(`${origin}/api/conversations/coordinator-overview/events`);
	assert.equal(firstSnapshot.some((task) => task.id === "overview-task-server-worker-task"), false);
	await service.close();
	service = await startPersonalAgentServer(options);
	const restoredOrigin = `http://127.0.0.1:${service.port}`;
	const restored = await waitForTask(restoredOrigin, "server-worker-task");
	assert.equal(restored.summary, completed.summary);
	assert.equal(restored.workerName, "任务执行负责人");
	const restoredSnapshot = await readEventSnapshot(`${restoredOrigin}/api/conversations/coordinator-overview/events`);
	assert.equal(restoredSnapshot.some((task) => task.id === "overview-task-server-worker-task"), false);
	const deletedMainConversation = await fetch(`${restoredOrigin}/api/conversations/coordinator-overview`, { method: "DELETE" });
	assert.equal(deletedMainConversation.status, 200);
	const tasksAfterMainDeletion = await fetch(`${restoredOrigin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
	assert.equal(tasksAfterMainDeletion.some((task) => task.conversationId === completed.conversationId), false, "deleting the main conversation must delete its worker conversation tasks");
	const conversationsAfterMainDeletion = await fetch(`${restoredOrigin}/api/conversations`).then((response) => response.json()) as { readonly conversationId: string }[];
	assert.equal(conversationsAfterMainDeletion.some((conversation) => conversation.conversationId === completed.conversationId), false, "deleting the main conversation must remove its worker conversation from history");
});

test("a task budget reminder reaches the next model request after tool execution", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-task-budget-"));
	const modelRequests: string[] = [];
	let coordinatorRequests = 0;
	let workerRequests = 0;
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		modelRequests.push(body);
		if (body.includes("You are the task coordinator.")) {
			coordinatorRequests++;
			return writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "已分配任务。", workerName: "任务执行负责人" }));
		}
		if (workerRequests++ === 0) return writeSearchPackageToolCall(response);
		writeTextAnswer(response, "The result is supported by the retrieved package list.");
	});
	await listen(model);
	const address = model.address() as AddressInfo;
	const options = { env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
		AGENT_MODEL_ID: "task-budget-test-model",
		AGENT_MODEL_API_KEY: "task-budget-test-key",
		AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "coordinator-sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
		AGENT_COORDINATOR_STATE_DIR: join(directory, "coordinator"),
		AGENT_WORKER_COUNT: "1",
	} };
	const service = await startPersonalAgentServer(options);
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const created = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "task-budget-reminder", request: "What capability packages are available?" }),
	});
	assert.equal(created.status, 202);
	const task = await waitForTask(origin, "task-budget-reminder");
	assert.equal(task.state, "succeeded");
	assert.equal(coordinatorRequests, 1);
	assert.equal(workerRequests, 2);
	assert.equal(modelRequests.some((body) => body.includes("This is the **first** reminder") && body.includes("Turns: 1/3 turns | 33%")), true);
});

test("deleting a main-conversation branch preserves its shared worker conversation", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-branch-worker-deletion-"));
	const model = createModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "branch-worker-deletion-test-model",
		AGENT_MODEL_API_KEY: "branch-worker-deletion-test-key",
		AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
		AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
		AGENT_WORKER_COUNT: "1",
	} });
	t.after(async () => { await service.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "branch-delete-source-task", request: "Create a worker conversation to share with a branch." }),
	});
	assert.equal(accepted.status, 202);
	const sourceTask = await waitForTask(origin, "branch-delete-source-task");
	assert.equal(sourceTask.state, "succeeded");
	const branchResponse = await fetch(`${origin}/api/conversations/coordinator-overview/branches`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "branch-delete-source-task" }),
	});
	assert.equal(branchResponse.status, 201);
	const branch = await branchResponse.json() as { readonly conversationId: string };
	const deleted = await fetch(`${origin}/api/conversations/${encodeURIComponent(branch.conversationId)}`, { method: "DELETE" });
	assert.equal(deleted.status, 200);
	const tasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
	assert.equal(tasks.some((task) => task.id === sourceTask.id && task.conversationId === sourceTask.conversationId), true, "deleting a branch must preserve the worker task referenced by the source main conversation");
	const conversations = await fetch(`${origin}/api/conversations`).then((response) => response.json()) as { readonly conversationId: string }[];
	assert.equal(conversations.some((conversation) => conversation.conversationId === sourceTask.conversationId), true, "the source worker conversation must remain available after deleting a branch");
});

test("worker task responses reach the task API before the model finishes streaming", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-stream-"));
	const model = createStreamingWorkerModelServer();
	await listen(model.server);
	const modelAddress = model.server.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "worker-stream-test-model",
		AGENT_MODEL_API_KEY: "worker-stream-test-key",
		AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "coordinator-sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
		AGENT_COORDINATOR_STATE_DIR: join(directory, "coordinator"),
		AGENT_WORKER_COUNT: "1",
	} });
	t.after(async () => {
		model.release();
		await service.close();
		await close(model.server);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "streaming-worker-task", request: "Answer in two streamed parts.", conversationId: "coordinator-overview" }),
	});
	assert.equal(accepted.status, 202);
	await model.firstDelta;
	const running = await waitFor(async () => {
		const task = await fetch(`${origin}/api/tasks/streaming-worker-task`).then((response) => response.json()) as ResearchTask;
		return task.state === "running" && task.summary ? task : undefined;
	}, 5_000);
	assert.equal(running.state, "running", "the first answer text is visible while the worker is still generating");
	assert.ok(running.summary);
	assert.equal(running.summary, "This answer is streaming");
	assert.doesNotMatch(running.summary, /Private reasoning/u);
	const workerEventsResponse = await fetch(`${origin}/api/conversations/${encodeURIComponent(running.conversationId)}/events`);
	assert.equal(workerEventsResponse.status, 200);
	assert.ok(workerEventsResponse.body);
	const workerEvents = createEventReader(workerEventsResponse.body);
	assert.match(await readEventBlock(workerEvents), /^event: snapshot$/mu);
	model.release();
	const eventUpdates: { readonly summary: string; readonly at: number }[] = [];
	while (eventUpdates.at(-1)?.summary !== "This answer is streaming and the answer appears one piece at a time.") {
		const block = await readEventBlock(workerEvents);
		if (!/^event: task$/mu.test(block)) continue;
		const line = block.split("\n").find((item) => item.startsWith("data: "));
		assert.ok(line);
		const task = JSON.parse(line.slice("data: ".length)) as ResearchTask;
		if (task.summary && eventUpdates.at(-1)?.summary !== task.summary) eventUpdates.push({ summary: task.summary, at: performance.now() });
	}
	await workerEvents.reader.cancel();
	assert.ok(eventUpdates.length >= 3, `worker context should paint intermediate answer updates, received ${eventUpdates.length}`);
	const largestGap = Math.max(...eventUpdates.slice(1).map((update, index) => update.at - eventUpdates[index]!.at));
	assert.ok(largestGap < 300, `worker context should not pause over 300 ms between streamed updates, observed ${Math.round(largestGap)} ms`);
	const completed = await fetch(`${origin}/api/tasks/streaming-worker-task`).then((response) => response.json()) as ResearchTask;
	assert.equal(completed.state, "succeeded");
	assert.equal(completed.summary, "This answer is streaming and the answer appears one piece at a time.");
});

test("manually stopping a worker is reported as a cancellation below the main request", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-cancel-"));
	const model = createCancellableWorkerModelServer();
	await listen(model.server);
	const modelAddress = model.server.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "worker-cancel-test-model",
		AGENT_MODEL_API_KEY: "worker-cancel-test-key",
		AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
		AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
		AGENT_WORKER_COUNT: "1",
	} });
	t.after(async () => { await service.close(); await close(model.server); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "cancelled-worker-task", request: "Research this topic.", conversationId: "coordinator-overview" }),
	});
	assert.equal(accepted.status, 202);
	await model.workerStarted;
	const running = await waitFor(async () => {
		const tasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		return tasks.find((task) => task.id === "cancelled-worker-task" && task.state === "running");
	});
	assert.ok(running);
	const cancelledResponse = await fetch(`${origin}/api/conversations/${encodeURIComponent(running.conversationId)}/cancel`, { method: "POST" });
	assert.equal(cancelledResponse.status, 202);
	await model.workerAborted;
	const cancelled = await waitFor(async () => {
		const response = await fetch(`${origin}/api/tasks/cancelled-worker-task`);
		const task = await response.json() as ResearchTask;
		return task.state === "cancelled" ? task : undefined;
	});
	assert.equal(cancelled.state, "cancelled");
	const overview = await fetch(`${origin}/api/coordinator/overview`).then((response) => response.json()) as { readonly messages: readonly { readonly request: string; readonly response: string; readonly completionNotice?: { readonly state: string } }[] };
	const requestIndex = overview.messages.findIndex((message) => message.request === "Research this topic.");
	const noticeIndex = overview.messages.findIndex((message) => message.completionNotice?.state === "cancelled");
	assert.ok(requestIndex >= 0 && noticeIndex > requestIndex, "the cancellation notice must be below its user's request");
	assert.equal(overview.messages[noticeIndex]?.response, "任务已由你手动终止。还有什么需要我继续做的吗？");
});

test("a main-conversation stop request cancels the matching active worker", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-main-stop-worker-"));
	const model = createCancellableWorkerModelServer();
	await listen(model.server);
	const modelAddress = model.server.address() as AddressInfo;
	const service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "main-stop-worker-test-model",
		AGENT_MODEL_API_KEY: "main-stop-worker-test-key",
		AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		AGENT_MEMORY_DIR: join(directory, "memory"),
		AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
		AGENT_WORKER_COUNT: "1",
	} });
	t.after(async () => { await service.close(); await close(model.server); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "main-stop-worker-task", request: "Research this topic.", conversationId: "coordinator-overview" }),
	});
	assert.equal(accepted.status, 202);
	await model.workerStarted;
	const stopResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
		body: JSON.stringify({ requestId: "main-stop-worker-request", request: "停止本次任务", conversationId: "coordinator-overview" }),
	});
	assert.equal(stopResponse.status, 202);
	const stopEvents = await stopResponse.text();
	assert.match(stopEvents, /event: delta\ndata: \{"text":"已停止“行业调研员”任务。还有什么需要我继续做的吗？"\}/u);
	assert.doesNotMatch(stopEvents, /我已停止本次任务。/u, "the coordinator must not stream a success claim before the worker is stopped");
	await model.workerAborted;
	const task = await waitFor(async () => {
		const response = await fetch(`${origin}/api/tasks/main-stop-worker-task`);
		const value = await response.json() as ResearchTask;
		return value.state === "cancelled" ? value : undefined;
	});
	assert.equal(task.state, "cancelled", "a main-conversation cancellation must stop the active worker run");
});

test("the overview stream omits worker execution while worker context reports the result", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-overview-events-"));
	const modelFixture = createDelayedWorkerModelServer();
	await listen(modelFixture.server);
	const modelAddress = modelFixture.server.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "overview-events-test-model",
			AGENT_MODEL_API_KEY: "overview-events-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
		},
	});
	t.after(async () => { modelFixture.releaseWorker(); await service.close(); await close(modelFixture.server); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "live-overview-task", request: "Wait for a controlled worker result." }) });
	assert.equal(accepted.status, 202);
	await modelFixture.workerStarted;
	const response = await fetch(`${origin}/api/conversations/coordinator-overview/events`);
	assert.equal(response.status, 200);
	assert.ok(response.body);
	const stream = createEventReader(response.body);
	const initial = await readEventBlock(stream);
	assert.match(initial, /^event: snapshot$/mu);
	const initialData = initial.split("\n").find((line) => line.startsWith("data: "));
	assert.ok(initialData);
	const snapshot = JSON.parse(initialData.slice("data: ".length)) as ResearchTask[];
	assert.equal(snapshot.some((task) => task.id === "overview-task-live-overview-task"), false);
	await stream.reader.cancel();
	modelFixture.releaseWorker();
	const completed = await waitForTask(origin, "live-overview-task");
	assert.equal(completed.state, "succeeded");
	assert.equal(completed.summary, "The delayed worker completed the task.");
	const workerSnapshot = await readEventSnapshot(`${origin}/api/conversations/${encodeURIComponent(completed.conversationId)}/events`);
	assert.equal(workerSnapshot.find((task) => task.id === completed.id)?.summary, completed.summary);
});

test("coordinator task submissions stream response text before the final task result", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-coordinator-stream-"));
	const model = createStreamingCoordinatorModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-stream-test-model",
			AGENT_MODEL_API_KEY: "coordinator-stream-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
		},
	});
	t.after(async () => { await service.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const response = await fetch(`http://127.0.0.1:${service.port}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
		body: JSON.stringify({ requestId: "streaming-coordinator-reply", request: "Say hello." }),
	});
	assert.equal(response.status, 202);
	assert.equal(response.headers.get("content-type")?.includes("text/event-stream"), true);
	assert.ok(response.body);
	const stream = createEventReader(response.body);
	const firstBlock = await readEventBlock(stream);
	assert.match(firstBlock, /^event: delta$/mu);
	const first = JSON.parse(readEventData(firstBlock)) as { readonly text: string };
	assert.match(first.text, /The answer/u);
	const secondBlock = await readEventBlock(stream);
	assert.match(secondBlock, /^event: delta$/mu);
	const second = JSON.parse(readEventData(secondBlock)) as { readonly text: string };
	assert.match(second.text, /arrives in pieces/u);
	const resultBlock = await readEventBlock(stream);
	assert.match(resultBlock, /^event: result$/mu);
	const result = JSON.parse(readEventData(resultBlock)) as ResearchTask;
	assert.equal(result.state, "succeeded");
	assert.equal(result.summary, "The answer arrives in pieces.");
});

test("deleting a main conversation deletes its worker and subagent conversations", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-main-worker-deletion-"));
	const model = createWorkerDelegationModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "main-worker-deletion-model",
			AGENT_MODEL_API_KEY: "main-worker-deletion-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "2",
		},
	});
	t.after(async () => { await service.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "main-worker-deletion-root", request: "Delegate this report to parent and child workers." }),
	});
	assert.equal(accepted.status, 202);
	const completed = await waitFor(async () => {
		const tasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		const parent = tasks.find((task) => task.id === "main-worker-deletion-root");
		const children = tasks.filter((task) => task.parentTaskId === "main-worker-deletion-root");
		return parent?.state === "succeeded" && children.length === 3 && children.every((task) => task.state === "succeeded") ? tasks : undefined;
	}, 35_000);
	const deleted = await fetch(`${origin}/api/conversations/coordinator-overview`, { method: "DELETE" });
	assert.equal(deleted.status, 200);
	const remainingTasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
	assert.equal(remainingTasks.some((task) => task.id === "main-worker-deletion-root" || task.parentTaskId === "main-worker-deletion-root"), false);
	const deletedConversationIds = new Set(completed.filter((task) => task.id === "main-worker-deletion-root" || task.parentTaskId === "main-worker-deletion-root").map((task) => task.conversationId));
	const remainingConversations = await fetch(`${origin}/api/conversations`).then((response) => response.json()) as { readonly conversationId: string }[];
	assert.equal(remainingConversations.some((conversation) => deletedConversationIds.has(conversation.conversationId)), false);
});

test("the worker pool proxies PC companion commands and approvals to their owning worker", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-worker-companion-"));
	const model = createPcModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "worker-companion-test-model",
			AGENT_MODEL_API_KEY: "worker-companion-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
			AGENT_PC_COMPANION_TOKEN: "worker-companion-token",
			AGENT_PERMISSION_MODE: "approval",
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const acceptedResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "worker-companion-task", request: "List a folder on my PC." }),
	});
	const accepted = await acceptedResponse.json() as ResearchTask;
	assert.equal(acceptedResponse.status, 202);
	assert.equal(accepted.conversationId, "coordinator-overview");
	const approval = await waitFor(async () => {
		const pending = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly { readonly commandId: string; readonly command: string }[];
		return pending[0];
	});
	assert.equal(approval.command, "Get-ChildItem C:\\work");
	const decision = await fetch(`${origin}/api/approvals/${encodeURIComponent(approval.commandId)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command: approval.command, approved: true }),
	});
	assert.equal(decision.status, 202);
	const headers = { Authorization: "Bearer worker-companion-token" };
	const command = await waitFor(async () => {
		const response = await fetch(`${origin}/api/companion/commands/next`, { headers });
		return await response.json() as { readonly commandId: string; readonly kind: string; readonly command: string } | null || undefined;
	});
	assert.equal(command.kind, "execute");
	assert.equal(command.command, "Get-ChildItem C:\\work");
	const reported = await fetch(`${origin}/api/companion/commands/${encodeURIComponent(command.commandId)}/result`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({ state: "exited", processId: "worker-process-1", stdout: "Tuesday", stderr: "", exitCode: 0 }),
	});
	assert.equal(reported.status, 202);
	const completed = await waitFor(async () => {
		const task = await fetch(`${origin}/api/tasks/worker-companion-task`).then((response) => response.json()) as ResearchTask;
		return task.state === "succeeded" ? task : undefined;
	});
	assert.equal(completed.summary, "The worker PC reported Tuesday.");
});

test("the coordinator answers ordinary conversation in a persisted overview", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-coordinator-"));
	const coordinatorRequests: string[] = [];
	const model = createCoordinatorModelServer(coordinatorRequests);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const options = {
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-test-model",
			AGENT_MODEL_API_KEY: "coordinator-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
		},
	};
	let service = await startPersonalAgentServer(options);
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const firstRun = await fetch(`${origin}/api/coordinator/overview`).then((item) => item.json()) as { readonly onboarding?: unknown; readonly messages: readonly unknown[] };
	assert.equal(firstRun.onboarding, undefined);
	assert.deepEqual(firstRun.messages, []);
	const onboardingResponse = await fetch(`${origin}/api/coordinator/onboarding`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ agentName: "Rena", userName: "Markus", languages: ["中英混用，术语保留英文"] }),
	});
	assert.equal(onboardingResponse.status, 200);
	assert.match((await onboardingResponse.json() as { readonly greeting: string }).greeting, /Rena.*Markus.*中英混用/u);
	const memoryResponse = await fetch(`${origin}/api/memories`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ category: "preferences", content: "The overview should use this confirmed memory." }),
	});
	assert.equal(memoryResponse.status, 201);
	const response = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "overview-greeting", request: "你好，今天怎么样？" }),
	});
	assert.equal(response.status, 202);
	const overviewMessage = await response.json() as ResearchTask;
	assert.equal(overviewMessage.conversationId, "coordinator-overview");
	assert.equal(overviewMessage.summary, "你好，我可以帮你处理任务或回答问题。");
	assert.ok(coordinatorRequests[0]?.includes("The overview should use this confirmed memory."), "the coordinator reads from the shared memory store");
	assert.ok(coordinatorRequests[0]?.includes("Confirmed conversation preferences") && coordinatorRequests[0]?.includes("Markus"), "the coordinator uses saved onboarding preferences");
	const conversations = await fetch(`${origin}/api/conversations`).then((item) => item.json()) as { readonly conversationId: string }[];
	assert.ok(conversations.some((item) => item.conversationId === "coordinator-overview"));
	await service.close();
	service = await startPersonalAgentServer(options);
	const restoredOrigin = `http://127.0.0.1:${service.port}`;
	const restoredOverview = await fetch(`${restoredOrigin}/api/coordinator/overview`).then((item) => item.json()) as { readonly onboarding?: { readonly agentName: string; readonly userName: string }; readonly messages: readonly unknown[] };
	assert.equal(restoredOverview.onboarding?.agentName, "Rena");
	assert.equal(restoredOverview.onboarding?.userName, "Markus");
	assert.equal(restoredOverview.messages.length, 1);
	const restored = await fetch(`${restoredOrigin}/api/tasks`).then((item) => item.json()) as ResearchTask[];
	assert.ok(restored.some((item) => item.id === "overview-message-overview-greeting" && item.summary === overviewMessage.summary));
});

test("the main conversation onboarding persists when the worker pool is disabled", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-main-onboarding-"));
	const model = createCoordinatorModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const options = {
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-test-model",
			AGENT_MODEL_API_KEY: "coordinator-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "coordinator"),
		},
	};
	let service = await startPersonalAgentServer(options);
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const firstRun = await fetch(`${origin}/api/coordinator/overview`).then((response) => response.json()) as { readonly onboarding?: unknown; readonly messages: readonly unknown[] };
	assert.equal(firstRun.onboarding, undefined);
	assert.deepEqual(firstRun.messages, []);
	const onboardingResponse = await fetch(`${origin}/api/coordinator/onboarding`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ agentName: "Aria", userName: "小明", languages: ["中文为主"] }),
	});
	assert.equal(onboardingResponse.status, 200);
	await service.close();
	service = await startPersonalAgentServer(options);
	const restoredOrigin = `http://127.0.0.1:${service.port}`;
	const restored = await fetch(`${restoredOrigin}/api/coordinator/overview`).then((response) => response.json()) as { readonly onboarding?: { readonly agentName: string; readonly userName: string; readonly greeting: string } };
	assert.equal(restored.onboarding?.agentName, "Aria");
	assert.equal(restored.onboarding?.userName, "小明");
	assert.match(restored.onboarding?.greeting ?? "", /Aria.*小明/u);
});

test("the coordinator sends a matched follow-up to the existing worker conversation", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-coordinator-routing-"));
	const model = createRoutingModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-routing-model",
			AGENT_MODEL_API_KEY: "coordinator-routing-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const firstResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "routing-root", request: "Prepare a report." }),
	});
	assert.equal(firstResponse.status, 202);
	const rootTask = await waitForTask(origin, "routing-root");
	const followUpResponse = await fetch(`${origin}/api/tasks`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "routing-update", request: "Add the missing budget section.", conversationId: "coordinator-overview", delivery: "followUp" }),
	});
	assert.equal(followUpResponse.status, 202);
	const followUp = await waitForTask(origin, "routing-update");
	assert.equal(followUp.conversationId, rootTask.conversationId);
	assert.equal(followUp.workerId, rootTask.workerId);
	assert.equal(followUp.state, "succeeded");
});

test("a related main-conversation follow-up aborts the incomplete worker answer and generates from both messages", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-related-follow-up-"));
	const model = createRelatedFollowUpModelServer();
	await listen(model.server);
	const modelAddress = model.server.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "related-follow-up-model",
			AGENT_MODEL_API_KEY: "related-follow-up-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
		},
	});
	t.after(async () => { model.releaseFirstWorker(); await service.close(); await close(model.server); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	const firstAccepted = await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "related-root", request: "Review all recent releases." }) });
	assert.equal(firstAccepted.status, 202);
	await model.workerStarted;
	const latestAccepted = await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "related-update", request: "Limit the review to the last month.", conversationId: "coordinator-overview" }) });
	assert.equal(latestAccepted.status, 202);
	await waitFor(() => model.firstWorkerAborted() ? true : undefined, 5_000);
	const latestTask = await waitForTask(origin, "related-update");
	const firstTask = await fetch(`${origin}/api/tasks/related-root`).then((response) => response.json()) as ResearchTask & { readonly responseDiscarded?: boolean };
	const contextTasks = await readEventSnapshot(`${origin}/api/conversations/${encodeURIComponent(latestTask.conversationId)}/events`) as (ResearchTask & { readonly responseDiscarded?: boolean })[];
	assert.equal(firstTask.state, "failed", "the incomplete task is aborted before it can produce an answer");
	assert.equal(firstTask.responseDiscarded, true, "the aborted task has no assistant reply to render");
	assert.equal(latestTask.summary, "Final answer based on both requests.");
	assert.equal(model.generatedWorkerAnswers(), 1, "only the final worker generation is allowed to finish");
	assert.match(model.workerBodies().at(-1) ?? "", /Review all recent releases\.[\s\S]*Limit the review to the last month\./u);
	assert.equal(contextTasks.filter((task) => task.summary === "Final answer based on both requests.").length, 1);
});

test("the coordinator bounds decomposition to child tasks and folds child results into the parent", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-coordinator-children-"));
	const model = createDecompositionModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-child-test-model",
			AGENT_MODEL_API_KEY: "coordinator-child-test-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "2",
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://127.0.0.1:${service.port}`;
	const accepted = await fetch(`${origin}/api/tasks`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "parent-analysis", request: "Compare these two systems and produce one report." }),
	});
	assert.equal(accepted.status, 202);
	let latestTasks: readonly ResearchTask[] = [];
	const tree = await waitFor(async () => {
		const tasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		latestTasks = tasks;
		const children = tasks.filter((task) => task.parentTaskId === "parent-analysis");
		const parent = tasks.find((task) => task.id === "parent-analysis");
		return parent?.state === "succeeded" && children.length === 2 && children.every((task) => task.state === "succeeded") ? { parent, children } : undefined;
	}, 30_000).catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)} Latest tasks: ${JSON.stringify(latestTasks)}`); });
	assert.ok(tree.children.every((task) => task.depth === 1));
	assert.equal(tree.parent.depth, 0);
	assert.ok(tree.parent.summary);
	assert.ok(tree.children.every((task) => !latestTasks.some((candidate) => candidate.parentTaskId === task.id)));
});

test("a parent worker delegates child tasks and receives their results before completing (issue #39)", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-parent-delegation-"));
	const model = createWorkerDelegationModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "parent-worker-delegation-model",
			AGENT_MODEL_API_KEY: "parent-worker-delegation-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "2",
		},
	});
	t.after(async () => { await service.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "model-delegates", request: "Delegate two independent checks." }) });
	let latest: readonly ResearchTask[] = [];
	const tasks = await waitFor(async () => {
		const current = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		latest = current;
		const parent = current.find((task) => task.id === "model-delegates");
		const children = current.filter((task) => task.parentTaskId === "model-delegates");
		return parent?.state === "succeeded" && children.length === 3 && children.every((task) => task.state === "succeeded") ? current : undefined;
	}, 35_000).catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)} Latest tasks: ${JSON.stringify(latest)}`); });
	const parent = tasks.find((task) => task.id === "model-delegates");
	assert.match(parent?.summary ?? "", /Child result one/u);
	assert.match(parent?.summary ?? "", /Child result two/u);
	assert.match(parent?.summary ?? "", /Child result three/u);
	assert.equal(tasks.some((task) => task.request === "Forbidden grandchild."), false, "child workers cannot create a grandchild");
	assert.equal(tasks.filter((task) => task.id.startsWith("model-delegates:children-summary:")).length, 0, "the parent integrated delegated results during its own run");
});

test("the coordinator can add child work to an existing parent and fold the new result (issue #39)", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-coordinator-continued-children-"));
	const model = createContinuedDecompositionModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-continued-child-model",
			AGENT_MODEL_API_KEY: "coordinator-continued-child-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "2",
		},
	});
	t.after(async () => { await service.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "continued-root", request: "Complete this analysis." }) });
	let latestTasks: readonly ResearchTask[] = [];
	const firstParent = await waitFor(async () => {
		const tasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		latestTasks = tasks;
		const parent = tasks.find((task) => task.id === "continued-root");
		return parent?.state === "succeeded" && tasks.some((task) => task.parentTaskId === "continued-root" && task.state === "succeeded") ? parent : undefined;
	}, 30_000).catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)} Latest tasks: ${JSON.stringify(latestTasks)}`); });
	assert.match(firstParent.summary ?? "", /Combined child results/u);
	await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "continued-update", request: "Check one more independent angle." }) });
	const finalTasks = await waitFor(async () => {
		const tasks = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		latestTasks = tasks;
		const parent = tasks.find((task) => task.id === "continued-root");
		const secondChild = tasks.find((task) => task.parentTaskId === "continued-root" && task.request === "Second child check.");
		const thirdChild = tasks.find((task) => task.parentTaskId === "continued-root" && task.request === "Third child check.");
		return parent?.state === "succeeded" && secondChild?.state === "succeeded" && thirdChild?.state === "succeeded" && /Combined child results/u.test(parent.summary ?? "") ? tasks : undefined;
	}, 30_000).catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)} Latest tasks: ${JSON.stringify(latestTasks)}`); });
	assert.equal(finalTasks.filter((task) => task.parentTaskId === "continued-root").length, 3);
	assert.match(finalTasks.find((task) => task.id === "continued-root")?.summary ?? "", /Second child check\./u);
	assert.match(finalTasks.find((task) => task.id === "continued-root")?.summary ?? "", /Third child check\./u);
});

test("the parent result reports a failed child instead of remaining stuck (issue #39)", { timeout: 45_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-coordinator-child-failure-"));
	const model = createChildFailureModelServer();
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "coordinator-child-failure-model",
			AGENT_MODEL_API_KEY: "coordinator-child-failure-key",
			AGENT_STORAGE_PATH: join(directory, "coordinator.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
			AGENT_MEMORY_DIR: join(directory, "memory"),
			AGENT_COORDINATOR_STATE_DIR: join(directory, "workers"),
			AGENT_WORKER_COUNT: "1",
		},
	});
	t.after(async () => { await service.close(); await close(model); await rm(directory, { recursive: true, force: true }); });
	const origin = `http://127.0.0.1:${service.port}`;
	await fetch(`${origin}/api/tasks`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: "failed-child-root", request: "Review this failure case." }) });
	let latest: readonly ResearchTask[] = [];
	const tasks = await waitFor(async () => {
		const current = await fetch(`${origin}/api/tasks`).then((response) => response.json()) as ResearchTask[];
		latest = current;
		const parent = current.find((task) => task.id === "failed-child-root");
		const child = current.find((task) => task.parentTaskId === "failed-child-root");
		return parent?.state === "succeeded" && child?.state === "failed" ? current : undefined;
	}, 35_000).catch((error: unknown) => { throw new Error(`${error instanceof Error ? error.message : String(error)} Latest tasks: ${JSON.stringify(latest)}`); });
	assert.match(tasks.find((task) => task.id === "failed-child-root")?.summary ?? "", /Fail child task\./u);
});

function createModelServer(requestBodies: string[] = []): Server {
	let responseCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		requestBodies.push(body);
		if (responseCount++ === 0) writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "已分配任务。", workerName: "任务执行负责人" }));
		else writeAnswer(response);
	});
}

function createPcModelServer(): Server {
	let responseCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the model request body. */ }
		if (responseCount++ === 0) return writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "已分配任务。" }));
		if (responseCount === 2) return writeToolCall(response);
		writeTextAnswer(response, "The worker PC reported Tuesday.");
	});
}

function createCoordinatorModelServer(requestBodies: string[] = []): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		requestBodies.push(body);
		writeTextAnswer(response, JSON.stringify({ kind: "conversation", response: "你好，我可以帮你处理任务或回答问题。" }));
	});
}

function createStreamingCoordinatorModelServer(): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the coordinator model request body. */ }
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: '{"response":"The answer' }, finish_reason: null }] })}\n\n`);
		await new Promise((resolve) => setTimeout(resolve, 30));
		response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: " arrives in pieces.", }, finish_reason: null }] })}\n\n`);
		response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '","kind":"conversation"}' }, finish_reason: null }] })}\n\n`);
		response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
		response.end("data: [DONE]\n\n");
	});
}

function createDelayedWorkerModelServer(): { readonly server: Server; readonly workerStarted: Promise<void>; releaseWorker(): void } {
	let requestCount = 0;
	let announceWorkerStarted: () => void = () => {};
	const workerStarted = new Promise<void>((resolve) => { announceWorkerStarted = resolve; });
	let release: () => void = () => {};
	const released = new Promise<void>((resolve) => { release = resolve; });
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the model request body. */ }
		if (requestCount++ === 0) return writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "The task has been assigned." }));
		announceWorkerStarted();
		await released;
		writeTextAnswer(response, "The delayed worker completed the task.");
	});
	return { server, workerStarted, releaseWorker: release };
}

function createCancellableWorkerModelServer(): { readonly server: Server; readonly workerStarted: Promise<void>; readonly workerAborted: Promise<void> } {
	let announceWorkerStarted: () => void = () => {};
	let announceWorkerAborted: () => void = () => {};
	const workerStarted = new Promise<void>((resolve) => { announceWorkerStarted = resolve; });
	const workerAborted = new Promise<void>((resolve) => { announceWorkerAborted = resolve; });
	let coordinatorRequestCount = 0;
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		if (body.includes("You are the task coordinator.")) {
			if (coordinatorRequestCount++ === 0) return writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "我会开始调研。", workerName: "行业调研员" }));
			return writeTextAnswer(response, JSON.stringify({ kind: "cancel_task", taskId: "main-stop-worker-task", response: "我已停止本次任务。" }));
		}
		response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
		response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "The worker started" }, finish_reason: null }] })}\n\n`);
		response.once("close", announceWorkerAborted);
		announceWorkerStarted();
	});
	return { server, workerStarted, workerAborted };
}

function createRoutingModelServer(): Server {
	let responseCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the routing model request body. */ }
		if (responseCount === 0) writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "任务已分配。" }));
		else if (responseCount === 2) writeTextAnswer(response, JSON.stringify({ kind: "related_task", taskId: "routing-root", delivery: "followUp", response: "已将补充要求加入现有任务。" }));
		else writeTextAnswer(response, `Worker result ${responseCount}.`);
		responseCount++;
	});
}

function createRelatedFollowUpModelServer(): { readonly server: Server; readonly workerStarted: Promise<void>; readonly workerBodies: () => readonly string[]; readonly firstWorkerAborted: () => boolean; readonly generatedWorkerAnswers: () => number; releaseFirstWorker(): void } {
	let coordinatorRequests = 0;
	let workerAnswers = 0;
	const workerBodies: string[] = [];
	let announceWorkerStarted: () => void = () => {};
	const workerStarted = new Promise<void>((resolve) => { announceWorkerStarted = resolve; });
	let markFirstWorkerAborted: () => void = () => {};
	let firstWorkerWasAborted = false;
	const firstWorkerAborted = new Promise<void>((resolve) => { markFirstWorkerAborted = () => { firstWorkerWasAborted = true; resolve(); }; });
	let releaseFirstWorker: () => void = () => {};
	const firstWorkerGate = new Promise<void>((resolve) => { releaseFirstWorker = resolve; });
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		if (body.includes("You are the task coordinator.")) {
			if (coordinatorRequests++ === 0) writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "我来检查近期发布。", workerName: "发布记录检查" }));
			else writeTextAnswer(response, JSON.stringify({ kind: "related_task", taskId: "related-root", delivery: "followUp", response: "我会把范围缩小到一个月。" }));
			return;
		}
		workerBodies.push(body);
		if (workerBodies.length === 1) {
			response.once("close", markFirstWorkerAborted);
			announceWorkerStarted();
			await Promise.race([firstWorkerGate, firstWorkerAborted]);
			if (firstWorkerWasAborted) return;
			workerAnswers++;
			writeTextAnswer(response, "The outdated broad review.");
			return;
		}
		workerAnswers++;
		writeTextAnswer(response, "Final answer based on both requests.");
	});
	return { server, workerStarted, workerBodies: () => workerBodies, firstWorkerAborted: () => firstWorkerWasAborted, generatedWorkerAnswers: () => workerAnswers, releaseFirstWorker: releaseFirstWorker };
}

function createStreamingWorkerModelServer(): { readonly server: Server; readonly firstDelta: Promise<void>; release(): void } {
	let announceFirstDelta: () => void = () => {};
	const firstDelta = new Promise<void>((resolve) => { announceFirstDelta = resolve; });
	let release: () => void = () => {};
	const gate = new Promise<void>((resolve) => { release = resolve; });
	const server = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		if (body.includes("You are the task coordinator.")) {
			writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "I will prepare the answer.", workerName: "Streaming answer" }));
			return;
		}
		if (body.includes("Summarize the user's first message as a concise conversation title")) {
			writeTextAnswer(response, "Streaming worker answer");
			return;
		}
		response.writeHead(200, { "Content-Type": "text/event-stream" });
		response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", reasoning_content: "Private reasoning stays hidden.", content: "This answer is streaming" }, finish_reason: null }] })}\n\n`);
		announceFirstDelta();
		await gate;
		for (const content of [" and", " the", " answer", " appears", " one", " piece", " at", " a", " time."]) {
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 75));
			response.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`);
		}
		response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
		response.end("data: [DONE]\n\n");
	});
	return { server, firstDelta, release: () => release() };
}

function createDecompositionModelServer(): Server {
	let responseCount = 0;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		for await (const _chunk of request) { /* Consume the decomposition model request body. */ }
		if (responseCount++ === 0) return writeTextAnswer(response, JSON.stringify({ kind: "decompose", response: "I split the work into two independent checks.", subtasks: ["Check system one.", "Check system two."] }));
		writeAnswer(response);
	});
}

function createContinuedDecompositionModelServer(): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const messages = (JSON.parse(body) as { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] }).messages;
		const userContent = String([...messages].reverse().find((message) => message.role === "user")?.content ?? "");
		let requestText = userContent;
		try {
			const decoded = JSON.parse(userContent) as { readonly request?: unknown };
			if (typeof decoded.request === "string") requestText = decoded.request;
		} catch { /* Worker task messages are plain text. */ }
		if (requestText.includes("Complete this analysis.")) return writeTextAnswer(response, JSON.stringify({ kind: "decompose", response: "I split the analysis.", subtasks: ["First child check."] }));
		if (requestText.includes("Check one more independent angle.")) return writeTextAnswer(response, JSON.stringify({ kind: "decompose", taskId: "continued-root", response: "I added another check.", subtasks: ["Second child check.", "Third child check."] }));
		if (requestText.includes("Integrate these child-worker results")) return writeTextAnswer(response, `Combined child results: ${requestText}`);
		return writeTextAnswer(response, `Completed worker assignment: ${requestText}`);
	});
}

function createChildFailureModelServer(): Server {
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const messages = (JSON.parse(body) as { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] }).messages;
		const userContent = String([...messages].reverse().find((message) => message.role === "user")?.content ?? "");
		if (userContent.includes("Review this failure case.")) return writeTextAnswer(response, JSON.stringify({ kind: "decompose", response: "I split the review.", subtasks: ["Fail child task."] }));
		if (userContent.includes("Integrate these child-worker results")) return writeTextAnswer(response, `The result records the failure: ${userContent}`);
		if (userContent.includes("Fail child task.")) return response.writeHead(400).end("Child failed.");
		return writeTextAnswer(response, "The parent completed its analysis.");
	});
}

function createWorkerDelegationModelServer(): Server {
	let coordinatorAnswered = false;
	return createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const messages = (JSON.parse(body) as { readonly messages: readonly { readonly role: string; readonly content?: unknown }[] }).messages;
		if (!coordinatorAnswered) {
			coordinatorAnswered = true;
			return writeTextAnswer(response, JSON.stringify({ kind: "new_task", response: "I assigned this task to a parent worker." }));
		}
		const userContent = String([...messages].reverse().find((message) => message.role === "user")?.content ?? "");
		if (userContent.includes("Child task one.")) {
			if (messages.some((message) => message.role === "tool")) return writeTextAnswer(response, "Child result one.");
			return writeWorkerDelegateToolCall(response, ["Forbidden grandchild."], "child-nesting-attempt-one");
		}
		if (userContent.includes("Child task two.")) {
			if (messages.some((message) => message.role === "tool")) return writeTextAnswer(response, "Child result two.");
			return writeWorkerDelegateToolCall(response, ["Forbidden grandchild."], "child-nesting-attempt-two");
		}
		if (userContent.includes("Child task three.")) return writeTextAnswer(response, "Child result three.");
		const toolResults = messages.filter((message) => message.role === "tool").length;
		if (toolResults >= 2) return writeTextAnswer(response, "Combined parent result includes Child result one, Child result two, and Child result three.");
		if (toolResults === 1) return writeWorkerDelegateToolCall(response, ["Child task three."], "parent-delegation-call-two");
		return writeWorkerDelegateToolCall(response, ["Child task one.", "Child task two."], "parent-delegation-call-one");
	});
}

function writeAnswer(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content: "The configured worker completed this task." }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

function writeToolCall(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "worker-pc-call", type: "function", function: { name: "powershell", arguments: JSON.stringify({ command: "Get-ChildItem C:\\work" }) } }] }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

function writeSearchPackageToolCall(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "budget-search-call", type: "function", function: { name: "search_packages", arguments: JSON.stringify({ query: "available capabilities" }) } }] }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

function writeWorkerDelegateToolCall(response: ServerResponse, tasks: readonly string[], callId: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: callId, type: "function", function: { name: "delegate_child_tasks", arguments: JSON.stringify({ tasks }) } }] }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

function writeTextAnswer(response: ServerResponse, content: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: "assistant", content }, finish_reason: null }] })}\n\n`);
	response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
	response.end("data: [DONE]\n\n");
}

async function waitForTask(origin: string, id: string): Promise<ResearchTask> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`);
		if (response.ok) {
			const task = await response.json() as ResearchTask;
			if (task.state === "succeeded" || task.state === "failed") return task;
		}
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
	}
	throw new Error("The configured worker did not finish its task.");
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
	}
	throw new Error("Timed out waiting for the worker companion exchange.");
}

async function readEventSnapshot(url: string): Promise<readonly ResearchTask[]> {
	const response = await fetch(url);
	assert.equal(response.status, 200);
	assert.ok(response.body);
	const stream = createEventReader(response.body);
	const block = await readEventBlock(stream);
	await stream.reader.cancel();
	assert.match(block, /^event: snapshot$/mu);
	const data = block.split("\n").find((line) => line.startsWith("data: "));
	assert.ok(data);
	return JSON.parse(data.slice("data: ".length)) as ResearchTask[];
}

function readEventData(block: string): string {
	const data = block.split("\n").find((line) => line.startsWith("data: "));
	assert.ok(data);
	return data.slice("data: ".length);
}

function createEventReader(body: ReadableStream<Uint8Array>): { readonly reader: ReadableStreamDefaultReader<Uint8Array>; readonly decoder: TextDecoder; buffer: string } {
	return { reader: body.getReader(), decoder: new TextDecoder(), buffer: "" };
}

async function readEventBlock(stream: { readonly reader: ReadableStreamDefaultReader<Uint8Array>; readonly decoder: TextDecoder; buffer: string }): Promise<string> {
	while (!stream.buffer.includes("\n\n")) {
		const result = await stream.reader.read();
		if (result.done) throw new Error("The coordinator event stream closed before the expected update.");
		stream.buffer += stream.decoder.decode(result.value, { stream: true });
	}
	const separator = stream.buffer.indexOf("\n\n");
	const block = stream.buffer.slice(0, separator);
	stream.buffer = stream.buffer.slice(separator + 2);
	return block;
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolveListen, rejectListen) => {
		server.once("error", rejectListen);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", rejectListen);
			resolveListen();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolveClose, rejectClose) => {
		server.close((error) => error ? rejectClose(error) : resolveClose());
		server.closeAllConnections();
	});
}
