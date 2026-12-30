// Checks the task complexity levels used by Personal Agent's response budget.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	classifyTaskBudget,
	evaluateTaskBudget,
	formatTaskBudgetReminder,
	type TaskBudgetProgress,
} from "../src/server/task-budget.ts";

const noReminders: TaskBudgetProgress = {
	retrieval: { thresholdIndex: 0, deliveries: 0 },
	turns: { thresholdIndex: 0, deliveries: 0 },
	elapsed: { thresholdIndex: 0, deliveries: 0 },
};

test("classifies direct lookups and verification tasks separately", () => {
	assert.equal(classifyTaskBudget("What is the capital of Japan?"), "L1");
	assert.equal(classifyTaskBudget("Compare the two plans and verify the current price."), "L2");
	assert.equal(classifyTaskBudget("请对比两个方案并核实当前价格。"), "L2");
});

test("gives causal and deep research requests larger budgets", () => {
	assert.equal(classifyTaskBudget("Why did the service fail, and how can I diagnose the cause?"), "L3");
	assert.equal(classifyTaskBudget("Research this topic in depth and provide a comprehensive report."), "L4");
	assert.equal(classifyTaskBudget("请深入调研并写一份详尽报告。"), "L4");
});

test("keeps budget progress separate and merges simultaneous triggers", () => {
	const decision = evaluateTaskBudget("L3", { retrievals: 7, turns: 6, elapsedMs: 65_000 }, noReminders);
	assert.deepEqual(decision.reminders.map((reminder) => reminder.dimension), ["retrieval", "turns", "elapsed"]);
	assert.deepEqual(decision.progress, {
		retrieval: { thresholdIndex: 2, deliveries: 1 },
		turns: { thresholdIndex: 2, deliveries: 1 },
		elapsed: { thresholdIndex: 2, deliveries: 1 },
	});
	const reminder = formatTaskBudgetReminder(decision.reminders, 65_000);
	assert.equal(reminder.role, "system");
	assert.match(reminder.content, /This is the \*\*first\*\* reminder/u);
	assert.match(reminder.content, /web_search: 7\/12 calls \| 58%/u);
	assert.match(reminder.content, /Turns: 6\/8 turns \| 75%/u);
	assert.match(reminder.content, /Elapsed time: 65\/90 s \| 72%/u);
	assert.match(reminder.content, /Action: Wrap up\./u);
});

test("a reminder in one dimension does not advance another dimension's delivery count", () => {
	const elapsed = evaluateTaskBudget("L3", { retrievals: 0, turns: 0, elapsedMs: 30_000 }, noReminders);
	assert.deepEqual(elapsed.reminders.map((reminder) => reminder.dimension), ["elapsed"]);
	const retrieval = evaluateTaskBudget("L3", { retrievals: 4, turns: 0, elapsedMs: 30_000 }, elapsed.progress);
	assert.deepEqual(retrieval.reminders.map((reminder) => reminder.dimension), ["retrieval"]);
	assert.deepEqual(retrieval.progress.retrieval, { thresholdIndex: 1, deliveries: 1 });
	assert.deepEqual(retrieval.progress.elapsed, { thresholdIndex: 1, deliveries: 1 });
});

// Regression test for issue #44: simultaneous dimensions share one reminder while keeping separate progress.
test("combines second retrieval and elapsed reminders into one second reminder", () => {
	const previous: TaskBudgetProgress = {
		retrieval: { thresholdIndex: 1, deliveries: 1 },
		turns: { thresholdIndex: 0, deliveries: 0 },
		elapsed: { thresholdIndex: 1, deliveries: 1 },
	};
	const decision = evaluateTaskBudget("L3", { retrievals: 7, turns: 0, elapsedMs: 65_000 }, previous);
	assert.deepEqual(decision.reminders.map((reminder) => reminder.dimension), ["retrieval", "elapsed"]);
	const reminder = formatTaskBudgetReminder(decision.reminders, 65_000);
	assert.equal(reminder.content, [
		"This is the **second** reminder",
		"web_search: 7/12 calls | 58%",
		"Elapsed time: 65/90 s | 72%",
		"Action: Wrap up. Retrieve more evidence only if a missing fact could change the answer.",
		"Scope: originating ReAct loop only",
	].join("\n"));
});

test("does not redeliver unchanged thresholds and gives Last Call highest urgency", () => {
	const first = evaluateTaskBudget("L3", { retrievals: 10, turns: 0, elapsedMs: 0 }, noReminders);
	assert.equal(first.reminders.length, 1);
	assert.equal(first.reminders[0]?.thresholdIndex, 3);
	assert.equal(first.reminders[0]?.deliveries, 1, "a jump over thresholds sends one reminder");
	const repeated = evaluateTaskBudget("L3", { retrievals: 10, turns: 0, elapsedMs: 0 }, first.progress);
	assert.equal(repeated.reminders.length, 0);
	const lastCall = evaluateTaskBudget("L3", { retrievals: 12, turns: 0, elapsedMs: 90_000 }, first.progress);
	assert.deepEqual(lastCall.reminders.map((reminder) => reminder.dimension), ["retrieval", "elapsed"]);
	const reminder = formatTaskBudgetReminder(lastCall.reminders, 90_000);
	assert.match(reminder.content, /This is \*\*your LAST reminder\*\*/u);
	assert.match(reminder.content, /web_search: 12\/12 calls \| 100%/u);
	assert.match(reminder.content, /Elapsed time: 90\/90 s \| 100%/u);
	assert.match(reminder.content, /Action: Deliver the final answer now\./u);
});
