// Exercises deferred clarification through the public Harness tool-execution seam.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { TaskId } from "@earendil-works/pi-durable";
import { openClarificationStore } from "../src/server/clarification-store.ts";
import { createClarificationExtension, clarificationReplySignal } from "../src/server/clarification-tool.ts";
import { createSecurityPolicyExtension } from "../src/server/security-policy.ts";

// GitHub issue #41: ambiguous tasks park durably and resume with the user's answer.
test("ask_user parks the call and resumes with the durable user reply", { timeout: 10_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-clarification-tool-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const store = await openClarificationStore(join(directory, "clarifications.jsonl"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("ask_user", { question: "Which folder should contain the report?" }), { stopReason: "toolUse" }),
		(context) => {
			assert.ok(context.messages.some((message) => message.role === "toolResult" && JSON.stringify(message).includes("Use reports/")));
			return fauxAssistantMessage("I will save the report in reports/.");
		},
	]);
	const extension = createClarificationExtension({ store, requestId: async () => "request-1" });
	let classifierCalled = false;
	const policy = createSecurityPolicyExtension({
		permissionMode: () => "auto",
		classifier: {
			timeoutMs: 100,
			async screen() { classifierCalled = true; throw new Error("clarification is not a classifier decision"); },
			async review() { return { decision: "block", reason: "Unexpected classifier review." }; },
		},
	});
	const registry = createRegistry();
	registry.install(extension);
	registry.install(policy);
	const timestamp = Date.parse("2026-12-13T00:00:00.000Z");
	const harness = await Harness.open(new MemoryStorage(), { models, registry, now: () => timestamp }, BACKGROUND_CONTEXT);
	t.after(async () => harness.close(BACKGROUND_CONTEXT));
	const conversation = await harness.root(BACKGROUND_CONTEXT, {
		agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [extension, policy] },
	});
	const submission = await conversation.submit({ type: "input", content: "Prepare a report; ask me if the output folder is unclear." }, BACKGROUND_CONTEXT);
	await waitFor(() => store.pending(String(conversation.id)).length === 1);
	const pending = store.pending(String(conversation.id))[0];
	assert.ok(pending);
	assert.equal(pending.question, "Which folder should contain the report?");
	assert.equal(pending.requestId, "request-1");
	// Durable task IDs are runtime-branded numbers; the store persists their underlying numeric identity.
	assert.equal(await harness.signal(pending.taskId as TaskId, clarificationReplySignal, "reply", { reply: "Use reports/" }, BACKGROUND_CONTEXT), "delivered");
	const result = await submission.wait(BACKGROUND_CONTEXT);
	assert.equal(result.status, "done");
	assert.equal(classifierCalled, false);
	assert.deepEqual(store.get(String(conversation.id), "request-1", pending.callId), {
		...pending,
		state: "resolved",
		reply: "Use reports/",
		resolvedAt: new Date(pending.createdAt).toISOString(),
	});
});

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() > deadline) throw new Error("Timed out waiting for the clarification request.");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}
