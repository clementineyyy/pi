// Exercises classifier clarification through the Harness tool boundary and a separate reply event.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { TaskId } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { createActionClarificationGate } from "../src/server/action-clarification.ts";
import { openClarificationStore } from "../src/server/clarification-store.ts";
import { clarificationReplySignal } from "../src/server/clarification-tool.ts";
import { createSecurityPolicyExtension } from "../src/server/security-policy.ts";

// GitHub issue #42: a classifier question parks the exact call while independent work can finish.
test("classifier clarification saves a call, accepts a reply, and reviews a regenerated call", { timeout: 10_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-action-clarification-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const store = await openClarificationStore(join(directory, "clarifications.jsonl"));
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
	const reviewedUserMessages: string[][] = [];
	const gate = createActionClarificationGate({ store, requestId: async () => "request-1", reportWaiting: async () => {} });
	const policy = createSecurityPolicyExtension({
		permissionMode: () => "auto",
		requestClarification: gate,
		clarificationReplies: (conversationId) => store.resolvedActionReplies(conversationId),
		classifier: {
			timeoutMs: 100,
			async screen() { return "review"; },
			async review(input) {
				if (input.toolCalls.at(-1)?.name !== "fixture_write") return { decision: "allow" };
				reviews++;
				reviewedUserMessages.push([...input.userMessages]);
				return reviews === 1
					? { decision: "clarification", question: "Which value should I write?" }
					: { decision: "allow" };
			},
		},
	});
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("fixture_write", { value: "guessed" }, { id: "before" }), { stopReason: "toolUse" }),
		fauxAssistantMessage("Independent work finished."),
		(context) => {
			assert.ok(context.messages.some((message) => message.role === "toolResult" && JSON.stringify(message).includes("The user answered the clarification")));
			return fauxAssistantMessage(fauxToolCall("fixture_write", { value: "confirmed" }, { id: "after" }), { stopReason: "toolUse" });
		},
		fauxAssistantMessage("The confirmed value was written."),
	]);
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(write);
	registry.install(policy);
	const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
	t.after(async () => harness.close(BACKGROUND_CONTEXT));
	const first = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [write, policy] } });
	const submission = await first.submit({ type: "input", content: "Write a value, but ask me which one." }, BACKGROUND_CONTEXT);
	await waitFor(() => store.pending(String(first.id)).length === 1);
	const pending = store.pending(String(first.id))[0];
	assert.ok(pending);
	assert.equal(pending.question, "Which value should I write?");
	assert.equal(pending.actionName, "fixture_write");
	assert.deepEqual(executions, []);
	await waitFor(() => !harness.wake().active);
	const second = await harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
	await second.configure({ model: { provider: "faux", modelId: "faux-1" } }, BACKGROUND_CONTEXT);
	assert.equal((await (await second.submit({ type: "input", content: "Finish independent work." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)).status, "done");
	assert.deepEqual(executions, []);
	assert.equal(await harness.signal(pending.taskId as TaskId, clarificationReplySignal, "reply", { reply: "Use confirmed" }, BACKGROUND_CONTEXT), "delivered");
	await store.resolve(String(first.id), pending.requestId, pending.callId, "Use confirmed", new Date().toISOString());
	assert.equal((await submission.wait(BACKGROUND_CONTEXT)).status, "done");
	assert.deepEqual(executions, ["confirmed"]);
	assert.equal(reviews, 2, "the regenerated call receives a fresh classifier review");
	assert.ok(reviewedUserMessages[1]?.some((message) => message.includes("User clarification reply: Use confirmed")));
});

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("Timed out waiting for the classifier clarification.");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
