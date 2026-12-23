// Regression coverage for routing a main conversation message to a new worker task.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
	const pool = {
		domains: () => ["general"],
		list: async () => [],
		create: async (input: { readonly conversationId?: string }) => {
			createdConversationId = input.conversationId;
			if (input.conversationId) throw new Error("The worker conversation no longer exists. Start a new conversation.");
			return { id: "worker-task-1", conversationId: "worker-conversation-1", request: "Organize this week's priorities.", state: "queued" } as CoordinatedTask;
		},
	} as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => ({
				result: async () => ({
					stopReason: "stop",
					content: [{ type: "text", text: JSON.stringify({ kind: "new_task", response: "已安排 worker 执行。", domain: "general" }) }],
				}),
			}),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding);
	const result = await coordinator.submit({
		requestId: "main-request-1",
		conversationId: PersonalAgentCoordinator.conversationId,
		request: "Organize this week's priorities.",
	});

	assert.equal(createdConversationId, undefined);
	assert.equal(result.conversationId, PersonalAgentCoordinator.conversationId);
	assert.equal(result.coordinatedTaskId, "worker-task-1");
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
			streamSimple: () => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ kind: "conversation", response: "收到。", title: "新的对话主题" }) }] }) }),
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
	const pool = { domains: () => ["general"], list: async () => [] } as unknown as PersonalAgentWorkerPool;
	const modelRuntime = {
		model: {},
		models: {
			streamSimple: () => ({ result: async () => ({ stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ kind: "conversation", response: "收到。" }) }] }) }),
		},
	} as unknown as ModelRuntime;
	const coordinator = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, "main-conversation-delete-id");
	await coordinator.submit({ requestId: "delete-request", conversationId: coordinator.conversationId, request: "This should be removed." });
	assert.equal(await coordinator.delete(), true);
	const restored = await PersonalAgentCoordinator.open(directory, pool, modelRuntime, async () => [], onboarding, Date.now, coordinator.conversationId);
	assert.equal((await restored.overview()).messages.length, 0);
});
