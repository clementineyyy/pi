// Tracks retrieval, turn, and elapsed-time budgets independently and merges due reminders.

import { createHash } from "node:crypto";
import type { Message, SystemMessage } from "@earendil-works/pi-ai";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { HookApi } from "@earendil-works/pi-durable";

export type TaskBudgetLevel = "L1" | "L2" | "L3" | "L4";

export type TaskBudgetDimension = "retrieval" | "turns" | "elapsed";

export type TaskBudgetProgress = Record<TaskBudgetDimension, {
	readonly thresholdIndex: number;
	readonly deliveries: number;
}>;

export type TaskBudgetMeasurement = {
	readonly retrievals: number;
	readonly turns: number;
	readonly elapsedMs: number;
};

export type TaskBudgetReminder = {
	readonly dimension: TaskBudgetDimension;
	readonly used: number;
	readonly budget: number;
	readonly unit: "calls" | "turns" | "s";
	readonly thresholdIndex: number;
	readonly deliveries: number;
	readonly urgency: number;
};

type DimensionRule = {
	readonly budget: number;
	readonly thresholds: readonly number[];
	readonly unit: TaskBudgetReminder["unit"];
};

type LevelBudget = Record<TaskBudgetDimension, DimensionRule>;

type TaskBudgetReminderMessage = Omit<SystemMessage, "content"> & { readonly content: string };

type PendingBudgetCommit = {
	readonly key: string;
	readonly updates: {
		readonly dimension: TaskBudgetDimension;
		readonly progress: TaskBudgetProgress[TaskBudgetDimension];
	}[];
};

const pendingBudgetCommitKey = "task_budget_pending_commit";

// L3 retrieval/time stages follow the blog; other thresholds are defaults ending at each budget cap.
const budgets: Record<TaskBudgetLevel, LevelBudget> = {
	L1: {
		retrieval: { budget: 2, thresholds: [1, 2], unit: "calls" },
		turns: { budget: 3, thresholds: [1, 2, 3], unit: "turns" },
		elapsed: { budget: 25, thresholds: [8, 16, 25], unit: "s" },
	},
	L2: {
		retrieval: { budget: 6, thresholds: [2, 4, 6], unit: "calls" },
		turns: { budget: 5, thresholds: [2, 4, 5], unit: "turns" },
		elapsed: { budget: 60, thresholds: [20, 40, 60], unit: "s" },
	},
	L3: {
		retrieval: { budget: 12, thresholds: [4, 7, 10, 12], unit: "calls" },
		turns: { budget: 8, thresholds: [3, 6, 8], unit: "turns" },
		elapsed: { budget: 90, thresholds: [30, 60, 90], unit: "s" },
	},
	L4: {
		retrieval: { budget: 20, thresholds: [5, 10, 15, 20], unit: "calls" },
		turns: { budget: 12, thresholds: [4, 8, 12], unit: "turns" },
		elapsed: { budget: 180, thresholds: [60, 120, 180], unit: "s" },
	},
};

const dimensions: readonly TaskBudgetDimension[] = ["retrieval", "turns", "elapsed"];

/** Classifies a request into one of four effort levels from its requested work. */
export function classifyTaskBudget(request: string): TaskBudgetLevel {
	const text = request.toLocaleLowerCase();
	if (/\b(in[- ]depth|deep research|comprehensive|exhaustive|thorough report)\b|全面|深入|详尽|深度调研|系统性/iu.test(text)) return "L4";
	if (/\b(why|cause|causal|root cause|diagnos(?:e|is)|explain how)\b|原因|根因|诊断|为什么|因果/iu.test(text)) return "L3";
	if (/\b(compare|comparison|verify|verification|cross[- ]check|versus| vs\.?)\b|对比|比较|核实|验证|交叉验证/iu.test(text)) return "L2";
	return "L1";
}

/** Finds newly crossed per-dimension thresholds and advances only those dimensions. */
export function evaluateTaskBudget(
	level: TaskBudgetLevel,
	measurement: TaskBudgetMeasurement,
	previous: TaskBudgetProgress,
): { readonly progress: TaskBudgetProgress; readonly reminders: readonly TaskBudgetReminder[] } {
	const progress = { ...previous };
	const reminders: TaskBudgetReminder[] = [];
	for (const dimension of dimensions) {
		const rule = budgets[level][dimension];
		const used = dimension === "retrieval"
			? measurement.retrievals
			: dimension === "turns"
				? measurement.turns
				: measurement.elapsedMs / 1_000;
		const thresholdIndex = rule.thresholds.findLastIndex((threshold) => used >= threshold) + 1;
		const prior = previous[dimension];
		if (thresholdIndex <= prior.thresholdIndex) continue;
		const deliveries = prior.deliveries + 1;
		progress[dimension] = { thresholdIndex, deliveries };
		reminders.push({
			dimension,
			used,
			budget: rule.budget,
			unit: rule.unit,
			thresholdIndex,
			deliveries,
			urgency: thresholdIndex === rule.thresholds.length ? 4 : thresholdIndex,
		});
	}
	return { progress, reminders };
}

/** Installs budget guidance in the request before each model call. */
export function createTaskBudgetExtension() {
	return defineExtension({
		name: "personal-agent-task-budget",
		hooks: [hook(GenerationTask, {
			beforeRequest: async (request, api, context) => {
				const latestUserIndex = request.messages.findLastIndex((message) => message.role === "user");
				const latestUser = request.messages[latestUserIndex];
				if (!latestUser) return;
				const requestText = typeof latestUser.content === "string"
					? latestUser.content
					: latestUser.content.flatMap((item) => item.type === "text" ? [item.text] : []).join(" ");
				const level = classifyTaskBudget(requestText);
				const elapsedMs = Math.max(0, api.now() - latestUser.timestamp);
				const taskMessages = request.messages.slice(latestUserIndex);
				const measurement: TaskBudgetMeasurement = {
					retrievals: taskMessages.filter(isRetrievalResult).length,
					turns: taskMessages.filter((message) => message.role === "assistant" && message.stopReason === "toolUse").length,
					elapsedMs,
				};
				const key = budgetMemoKey(api, latestUser.timestamp, requestText);
				const previous = await readBudgetProgress(key, (name) =>
					api.memo<TaskBudgetProgress[TaskBudgetDimension]>(name, context),
				);
				const decision = evaluateTaskBudget(level, measurement, previous);
				if (decision.reminders.length === 0) return;
				await api.memo<PendingBudgetCommit>(pendingBudgetCommitKey, {
					key,
					updates: decision.reminders.map(({ dimension }) => ({ dimension, progress: decision.progress[dimension] })),
				}, context);
				return { messages: [...request.messages, formatTaskBudgetReminder(decision.reminders, api.now())] };
			},
			afterResponse: async (message, api, context) => {
				if (message.stopReason === "error" || message.stopReason === "aborted") return;
				const pending = await api.memo<PendingBudgetCommit>(pendingBudgetCommitKey, context);
				if (!pending) return;
				for (const update of pending.updates)
					await api.memo(`${pending.key}:${update.dimension}`, update.progress, context);
				await api.memo<PendingBudgetCommit>(pendingBudgetCommitKey, { key: "", updates: [] }, context);
			},
		})],
	});
}

function isRetrievalResult(message: Message): boolean {
	return message.role === "toolResult" && ["public_web_search", "web_search", "web_fetch"].includes(message.toolName);
}

async function readBudgetProgress(
	key: string,
	readMemo: (name: string) => Promise<TaskBudgetProgress[TaskBudgetDimension] | undefined>,
): Promise<TaskBudgetProgress> {
	const [retrieval, turns, elapsed] = await Promise.all(dimensions.map((dimension) =>
		readMemo(`${key}:${dimension}`),
	));
	return {
		retrieval: retrieval ?? { thresholdIndex: 0, deliveries: 0 },
		turns: turns ?? { thresholdIndex: 0, deliveries: 0 },
		elapsed: elapsed ?? { thresholdIndex: 0, deliveries: 0 },
	};
}
/** Renders simultaneous budget triggers as one reminder with independent usage lines. */
export function formatTaskBudgetReminder(reminders: readonly TaskBudgetReminder[], timestamp: number): TaskBudgetReminderMessage {
	const urgent = reminders.reduce((highest, reminder) => reminder.urgency > highest.urgency ? reminder : highest);
	const lastCall = urgent.urgency === 4;
	const ordinal = Math.max(...reminders.map((reminder) => reminder.deliveries));
	const title = lastCall ? "This is **your LAST reminder**" : `This is the **${ordinalName(ordinal)}** reminder`;
	const action = lastCall
		? "Deliver the final answer now. State any material uncertainty."
		: urgent.urgency === 1
			? "Answer now if the evidence is sufficient. Otherwise, identify the remaining gap."
			: "Wrap up. Retrieve more evidence only if a missing fact could change the answer.";
	const lines = reminders.map(formatBudgetUsage);
	return {
		role: "system",
		content: [title, ...lines, `Action: ${action}`, "Scope: originating ReAct loop only"].join("\n"),
		timestamp,
	};
}

function formatBudgetUsage(reminder: TaskBudgetReminder): string {
	const percentage = Math.round(reminder.used / reminder.budget * 100);
	const label = reminder.dimension === "retrieval" ? "web_search" : reminder.dimension === "turns" ? "Turns" : "Elapsed time";
	const used = reminder.dimension === "elapsed" ? formatSeconds(reminder.used) : reminder.used;
	return `${label}: ${used}/${reminder.budget} ${reminder.unit} | ${percentage}%`;
}

function formatSeconds(value: number): string {
	return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function ordinalName(deliveries: number): string {
	if (deliveries === 1) return "first";
	if (deliveries === 2) return "second";
	return "third";
}

function budgetMemoKey(api: HookApi, submittedAt: number, request: string): string {
	const requestId = createHash("sha256").update(request).digest("hex");
	return `task_budget_reminder:${api.conversationId}:${submittedAt}:${requestId}`;
}
