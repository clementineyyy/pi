// Regression coverage for routing a main conversation message to a new worker task.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PersonalAgentCoordinator } from "../src/server/coordinator.ts";
import { CoordinatorOnboardingStore } from "../src/server/coordinator-onboarding.ts";
import type { ModelRuntime } from "../src/server/model.ts";
import type { CoordinatedTask, PersonalAgentWorkerPool } from "../src/server/worker-pool.ts";

test("main conversation messages create new worker tasks without reusing the main conversation id", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-main-routing-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	let createdConversationId: string | undefined;
	let createdWorkerName: string | undefined;
	const pool = {
		domains: () => ["general"],
		list: async () => [],
		create: async (input: { readonly conversationId?: string }, options: { readonly workerName?: string }) => {
			createdConversationId = input.conversationId;
			createdWorkerName = options.workerName;
			if (input.conversationId) throw new Error("The worker conversation no longer exists. Start a new conversation.");
			return { id: "worker-task-1", conversationId: "worker-conversation-1", request: "Organize this week's priorities.", state: "queued" } as CoordinatedTask;
		},
	} as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "new_task", response: "已安排 worker 执行。", workerName: "每周优先级整理", domain: "general" })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	const result = await coordinator.submit({
		requestId: "main-request-1",
		conversationId: PersonalAgentCoordinator.conversationId,
		request: "Organize this week's priorities.",
	});

	assert.equal(createdConversationId, undefined);
	assert.equal(createdWorkerName, "每周优先级整理");
	assert.equal(result.conversationId, PersonalAgentCoordinator.conversationId);
	assert.equal(result.coordinatedTaskId, "worker-task-1");
});

test("the coordinator prompt ends with the authoritative runtime date and time", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-date-prompt-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const now = Date.parse("2026-12-23T16:43:00.000Z");
	let systemPrompt: string | undefined;
	const pool = { domains: () => ["general"], list: async () => [] } as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: (_model: unknown, context: { readonly systemPrompt?: string }) => {
				systemPrompt = context.systemPrompt;
				return textStream(JSON.stringify({ kind: "conversation", response: "今天是当前日期。" }));
			},
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, () => now);
	await coordinator.submit({ requestId: "coordinator-date-prompt", request: "今天日期？" });

	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const currentDate = new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date(now));
	const currentTime = new Intl.DateTimeFormat("en-US", {
		timeZone,
		dateStyle: "full",
		timeStyle: "long",
	}).format(new Date(now));
	assert.ok(systemPrompt?.endsWith(`Current date: ${currentDate}. Current date and time: ${currentTime} (${timeZone}). This runtime-provided date and time is authoritative.`));
});

test("the coordinator names each worker in a decomposed assignment", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-worker-names-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const names: Array<string | undefined> = [];
	let createCount = 0;
	const pool = {
		domains: () => ["general"],
		list: async () => [],
		create: async (_input: unknown, options: { readonly workerName?: string }) => {
			names.push(options.workerName);
			createCount++;
			return { id: `worker-task-${createCount}`, conversationId: `worker-conversation-${createCount}`, request: `Task ${createCount}`, state: "queued" } as CoordinatedTask;
		},
	} as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "decompose", response: "已分派两项并行工作。", workerName: "报告统筹", subtasks: ["检查产品案例。", "整理行业趋势。"], subtaskNames: ["产品案例整理", "行业趋势分析"] })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	await coordinator.submit({ requestId: "named-decomposition", request: "Prepare the report." });

	assert.deepEqual(names, ["报告统筹", "产品案例整理", "行业趋势分析"]);
});

test("new main conversations persist independently from the original transcript", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-main-history-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const pool = {
		domains: () => ["general"],
		list: async () => [],
	} as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "conversation", response: "收到。", title: "新的对话主题" })),
		},
	} as unknown as ModelRuntime;
	const original = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	const fresh = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, "main-conversation-test-id");
	await fresh.submit({ requestId: "fresh-request", conversationId: fresh.conversationId, request: "A new context." });

	assert.equal((await original.overview()).messages.length, 0);
	assert.equal((await fresh.overview()).messages.length, 1);
	assert.equal((await fresh.overview()).title, "新的对话主题");
	assert.equal((await (await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, fresh.conversationId)).overview()).messages.length, 1);
});

test("deleting a main conversation removes its persisted transcript", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-main-delete-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const pool = { domains: () => ["general"], list: async () => [], deleteConversationsForTasks: async () => {} } as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "conversation", response: "收到。" })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, "main-conversation-delete-id");
	await coordinator.submit({ requestId: "delete-request", conversationId: coordinator.conversationId, request: "This should be removed." });
	assert.equal(await coordinator.delete(), true);
	const restored = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, coordinator.conversationId);
	assert.equal((await restored.overview()).messages.length, 0);
});

test("the main transcript omits active worker execution records", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-main-worker-view-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const activeWorker = { id: "worker-task-active", conversationId: "worker-conversation-1", mode: "chat", request: "Research personal agents.", workerName: "行业调研", workerId: "worker-1", depth: 0, urgency: "normal", state: "running", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:23:00.000Z", summary: "Searching the web.", sources: [], steps: [{ id: "search", summary: "搜索网页", state: "running", updatedAt: "2026-12-23T13:23:00.000Z" }] } as CoordinatedTask;
	let workerTasks: CoordinatedTask[] = [activeWorker];
	const pool = { domains: () => ["research"], list: async () => workerTasks, create: async () => activeWorker } as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "new_task", title: "国内 personal agent 发展调研", response: "好的，我来帮你调研国内 personal agent 发展现状，并整理成一份报告。", domain: "research" })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	await coordinator.submit({ requestId: "main-research-1", request: "帮我调研国内 personal agent 发展现状。" });
	const mainTranscript = await coordinator.listConversation(PersonalAgentCoordinator.conversationId);

	assert.equal(mainTranscript.length, 1);
	assert.equal(mainTranscript[0]?.summary, "好的，我来帮你调研国内 personal agent 发展现状，并整理成一份报告。");
	assert.equal(mainTranscript.some((task) => task.steps?.some((step) => step.summary === "搜索网页")), false);

	workerTasks = [{ ...activeWorker, state: "succeeded", updatedAt: new Date(Date.now() + 1_000).toISOString(), summary: "已整理国内个人 AI 助手发展报告。", steps: [] } as CoordinatedTask];
	const completedTranscript = await coordinator.listConversation(PersonalAgentCoordinator.conversationId);
	assert.deepEqual(completedTranscript.map((task) => task.summary), [
		"好的，我来帮你调研国内 personal agent 发展现状，并整理成一份报告。",
		"已整理国内个人 AI 助手发展报告。",
	]);
	assert.equal(completedTranscript[1]?.request, "", "the completion notice should not render a duplicate user message");
	assert.deepEqual(completedTranscript[1]?.completionNotice, { workerName: "行业调研", state: "succeeded", taskId: "worker-task-active" });
	assert.equal((await coordinator.listConversation(PersonalAgentCoordinator.conversationId)).length, 2, "refreshing the transcript should not duplicate the completion notice");
	const restored = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	assert.equal((await restored.listConversation(PersonalAgentCoordinator.conversationId)).length, 2, "the completion notice should persist across coordinator reloads");
});

test("the main transcript removes title metadata from saved worker completion replies", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-main-title-marker-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const conversationId = "main-conversation-title-marker";
	await writeFile(join(directory, `${conversationId}.json`), JSON.stringify({
		version: 1,
		title: "国内 Personal Agent 调研",
		messages: [{
			id: "completion-worker-task-title-marker",
			request: "",
			response: "基于搜索到的信息：\n<conversation_title>国内Personal Agent发展现状调研</conversation_title>\n## 发展现状\n报告内容。",
			createdAt: "2026-12-23T13:24:00.000Z",
			kind: "task_completion",
			taskId: "worker-task-title-marker",
			completionNotice: { workerName: "行业调研员", state: "succeeded", taskId: "worker-task-title-marker" },
		}],
	}), "utf8");
	const pool = { domains: () => ["research"], list: async () => [] } as unknown as PersonalAgentWorkerPool;
	const modelRuntime = { model: {}, models: {} } as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, conversationId);
	const transcript = await coordinator.listConversation(coordinator.conversationId);
	const overview = await coordinator.overview();

	assert.equal(transcript[0]?.summary, "基于搜索到的信息：\n\n## 发展现状\n报告内容。");
	assert.doesNotMatch(transcript[0]?.summary ?? "", /conversation_title/u);
	assert.doesNotMatch(overview.messages[0]?.response ?? "", /conversation_title/u, "the main conversation overview also returns sanitized saved messages");
});

test("the main transcript does not announce a discarded worker response", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-discarded-result-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	const discardedWorker = { id: "worker-task-discarded", conversationId: "worker-conversation-1", mode: "chat", request: "Research personal agents.", workerName: "行业调研", workerId: "worker-1", depth: 0, urgency: "normal", state: "failed", responseDiscarded: true, failure: "aborted", createdAt: "2026-12-23T13:21:00.000Z", updatedAt: "2026-12-23T13:23:00.000Z", summary: "Incomplete output.", sources: [] } as CoordinatedTask;
	const pool = { domains: () => ["research"], list: async () => [discardedWorker], create: async () => discardedWorker } as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "new_task", response: "好的，我来处理。", workerName: "行业调研", domain: "research" })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	await coordinator.submit({ requestId: "discarded-main-request", request: "Research personal agents." });

	assert.equal((await coordinator.listConversation(PersonalAgentCoordinator.conversationId)).length, 1);
});

test("a worker canceled by the user gets an ordered cancellation notice with a follow-up question", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-cancelled-result-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	let now = Date.parse("2026-12-26T14:25:00.000Z");
	const cancelledWorker = { id: "worker-task-cancelled", conversationId: "worker-conversation-cancelled", mode: "chat", request: "Research personal agents.", workerName: "行业调研员", workerId: "worker-1", depth: 0, urgency: "normal", state: "cancelled", createdAt: "2026-12-26T14:24:00.000Z", updatedAt: "2026-12-26T14:25:01.000Z", sources: [] } as CoordinatedTask;
	let workerTasks: CoordinatedTask[] = [];
	const pool = {
		domains: () => ["research"],
		list: async () => workerTasks,
		create: async () => ({ ...cancelledWorker, state: "running" }) as CoordinatedTask,
	} as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify({ kind: "new_task", response: "好的，我来帮你调研近期国内 personal agent 的发展现状。", workerName: "行业调研员", domain: "research" })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, () => now);
	await coordinator.submit({ requestId: "cancelled-main-request", request: "帮我调研近期国内 personal agent 发展现状。" });
	workerTasks = [cancelledWorker];
	now += 2_000;
	const transcript = await coordinator.listConversation(PersonalAgentCoordinator.conversationId);

	assert.equal(transcript.length, 2);
	assert.equal(transcript[1]?.completionNotice?.state, "cancelled");
	assert.equal(transcript[1]?.createdAt > transcript[0]!.createdAt, true, "the completion reply must follow the user request and coordinator acknowledgement");
	assert.equal(transcript[1]?.summary, "任务已由你手动终止。还有什么需要我继续做的吗？");
});

test("a delayed completion sync keeps the worker result at its actual time in the main transcript", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-coordinator-completion-order-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const onboarding = await CoordinatorOnboardingStore.open(directory);
	let now = Date.parse("2026-12-26T14:25:00.000Z");
	const completedWorker = { id: "worker-task-chronology", conversationId: "worker-conversation-chronology", mode: "chat", request: "Research the first topic.", workerName: "行业调研员", workerId: "worker-1", depth: 0, urgency: "normal", state: "succeeded", createdAt: "2026-12-26T14:24:00.000Z", updatedAt: "2026-12-26T14:25:00.500Z", summary: "The first result.", sources: [] } as CoordinatedTask;
	let workerTasks: CoordinatedTask[] = [];
	let modelRequestCount = 0;
	const pool = {
		domains: () => ["research"],
		list: async () => workerTasks,
		create: async () => ({ ...completedWorker, state: "running" }) as CoordinatedTask,
	} as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => textStream(JSON.stringify(modelRequestCount++ === 0
				? { kind: "new_task", response: "我会开始第一项调研。", workerName: "行业调研员", domain: "research" }
				: { kind: "conversation", response: "我会继续处理第二个问题。" })),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, () => now);
	await coordinator.submit({ requestId: "chronology-first-request", request: "Research the first topic." });
	now += 1_000;
	await coordinator.submit({ requestId: "chronology-second-request", request: "Handle a separate second topic." });
	workerTasks = [completedWorker];
	const transcript = await coordinator.listConversation(PersonalAgentCoordinator.conversationId);

	assert.deepEqual(transcript.map((task) => task.request), ["Research the first topic.", "", "Handle a separate second topic."]);
	assert.equal(transcript[1]?.summary, "The first result.");
});

function textStream(text: string) {
	return {
		async *[Symbol.asyncIterator]() { yield { type: "text_delta" as const, delta: text }; },
		result: async () => ({ stopReason: "stop" as const, content: [{ type: "text" as const, text }] }),
	};
}
