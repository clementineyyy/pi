// Verifies a parked classifier decision survives a SQLite Harness restart.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import type { TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";
import { createActionClarificationGate } from "../src/server/action-clarification.ts";
import { openClarificationStore } from "../src/server/clarification-store.ts";
import { clarificationReplySignal } from "../src/server/clarification-tool.ts";
import { createSecurityPolicyExtension } from "../src/server/security-policy.ts";

// GitHub issue #42: a restart preserves the pending card and reclassifies a regenerated call after its answer.
test("classifier clarification resumes from saved context after restart", { timeout: 15_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-classifier-clarification-recovery-"));
	const databasePath = join(directory, "session.sqlite");
	const clarificationPath = join(directory, "clarifications.jsonl");
	const executions: string[] = [];
	const write = defineExtension({
		name: "fixture-write",
		tools: [defineTool({
			name: "fixture_write",
			description: "Writes a fixture value.",
			parameters: obj({ value: str() }),
			async execute({ value }) {
				executions.push(value);
				return { output: [{ type: "text", text: `Wrote ${value}` }] };
			},
		})],
	});
	let reviews = 0;
	const classifier = {
		timeoutMs: 100,
		async screen() { return "review" as const; },
		async review() {
			reviews++;
			return reviews === 1
				? { decision: "clarification" as const, question: "Which value should I write?" }
				: { decision: "allow" as const };
		},
	};
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("fixture_write", { value: "guessed" }, { id: "before-restart" }), { stopReason: "toolUse" }),
		(context) => {
			assert.ok(context.messages.some((message) => message.role === "toolResult" && JSON.stringify(message).includes("The user answered the clarification")));
			return fauxAssistantMessage(fauxToolCall("fixture_write", { value: "confirmed" }, { id: "after-restart" }), { stopReason: "toolUse" });
		},
		fauxAssistantMessage("The confirmed value was written."),
	]);
	const models = createModels();
	models.setProvider(faux.provider);
	async function open() {
		const store = await openClarificationStore(clarificationPath);
		const gate = createActionClarificationGate({ store, requestId: async () => "request-1", reportWaiting: async () => {} });
		const policy = createSecurityPolicyExtension({
			permissionMode: () => "auto",
			requestClarification: gate,
			clarificationReplies: (conversationId) => store.resolvedActionReplies(conversationId),
			classifier,
		});
		const registry = createRegistry();
		registry.install(write);
		registry.install(policy);
		const storage = await openNodeSqliteStorage(databasePath);
		const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
		return { harness, storage, store, policy };
	}
	const first = await open();
	const conversation = await first.harness.root(BACKGROUND_CONTEXT, {
		agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [write, first.policy] },
	});
	await conversation.submit({ type: "input", content: "Write a value after I choose it." }, BACKGROUND_CONTEXT);
	await waitFor(() => first.store.pending(String(conversation.id))[0]);
	const pending = first.store.pending(String(conversation.id))[0];
	assert.ok(pending);
	assert.deepEqual(executions, []);
	await waitFor(() => first.harness.wake().active ? undefined : true);
	await first.harness.close(BACKGROUND_CONTEXT);
	await first.storage.close(BACKGROUND_CONTEXT);

	const second = await open();
	t.after(async () => {
		await second.harness.close(BACKGROUND_CONTEXT);
		await second.storage.close(BACKGROUND_CONTEXT);
		await rm(directory, { recursive: true, force: true });
	});
	assert.equal(second.store.pending(String(conversation.id))[0]?.callId, pending.callId);
	assert.equal(await second.harness.signal(pending.taskId as TaskId, clarificationReplySignal, "reply", { reply: "Use confirmed" }, BACKGROUND_CONTEXT), "delivered");
	await second.store.resolve(String(conversation.id), pending.requestId, pending.callId, "Use confirmed", new Date().toISOString());
	await waitFor(() => executions.length === 1 ? true : undefined);
	assert.deepEqual(executions, ["confirmed"]);
	assert.equal(reviews, 2);
});

async function waitFor<T>(read: () => T | undefined, timeoutMs = 5_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error("Timed out waiting for clarification recovery.");
}
