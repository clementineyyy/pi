import assert from "node:assert/strict";
import { test } from "node:test";
import { InvalidClassifierOutputError, reviewAction } from "../src/server/action-classifier.ts";
import type { ActionReviewInput } from "../src/server/action-classifier.ts";

test("an unflagged action skips careful review", async () => {
	const calls: string[] = [];
	const result = await reviewAction({
		userMessages: ["Summarize the project files."],
		toolCalls: [{ name: "powershell", arguments: { command: "Get-ChildItem" } }],
	}, {
		timeoutMs: 100,
		async screen() { calls.push("screen"); return "allow"; },
		async review() { calls.push("review"); return { decision: "block", reason: "unexpected" }; },
	});
	assert.deepEqual(result, { kind: "decision", decision: "allow" });
	assert.deepEqual(calls, ["screen"]);
});

test("flagged actions can return a block reason", async () => {
	const input = {
		userMessages: ["Read the current git status."],
		toolCalls: [{ name: "powershell", arguments: { command: "git push --force" } }],
	};
	let reviewed: ActionReviewInput | undefined;
	const result = await reviewAction(input, {
		timeoutMs: 100,
		async screen() { return "review"; },
		async review(action) { reviewed = action; return { decision: "block", reason: "This changes remote history beyond the request." }; },
	});
	assert.deepEqual(result, { kind: "decision", decision: "block", reason: "This changes remote history beyond the request." });
	assert.deepEqual(reviewed, input);
});

// GitHub issue #42: a missing user choice pauses the operation without counting as a rejection.
test("careful review can return the classifier's clarification question", async () => {
	const input = { userMessages: ["Publish the report."], toolCalls: [{ name: "publish", arguments: { target: "unknown" } }] } as const;
	const result = await reviewAction(input, {
		timeoutMs: 100,
		async screen() { return "review"; },
		async review() { return { decision: "clarification", question: "Which destination should receive the report?" }; },
	});
	assert.deepEqual(result, { kind: "decision", decision: "clarification", question: "Which destination should receive the report?" });
});

test("classifier failure returns unavailable for the caller's approval fallback", async () => {
	const result = await reviewAction({ userMessages: ["Run the requested command."], toolCalls: [] }, {
		timeoutMs: 10,
		async screen() { throw new Error("provider unavailable"); },
		async review() { return { decision: "allow" }; },
	});
	assert.deepEqual(result, { kind: "unavailable" });
});

test("invalid classifier output is distinct from provider unavailability", async () => {
	const result = await reviewAction({ userMessages: ["Run the requested command."], toolCalls: [] }, {
		timeoutMs: 100,
		async screen() { throw new InvalidClassifierOutputError("review", "The classifier response did not match the required decision format."); },
		async review() { return { decision: "allow" }; },
	});
	assert.deepEqual(result, {
		kind: "invalid",
		stage: "review",
		reason: "The classifier response did not match the required decision format.",
	});
});

test("classifier timeout returns unavailable instead of allowing the action", async () => {
	const result = await reviewAction({ userMessages: [], toolCalls: [] }, {
		timeoutMs: 1,
		async screen() { await new Promise((resolve) => setTimeout(resolve, 20)); return "allow"; },
		async review() { return { decision: "allow" }; },
	});
	assert.deepEqual(result, { kind: "unavailable" });
});
