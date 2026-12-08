// Captures concise, user-visible progress from the durable agent loop.

import type { Context } from "@earendil-works/chord/context";
import { defineExtension, GenerationTask, hook, ToolTask, type HookApi, type ToolExecutionApi, type ToolHookCall } from "@earendil-works/pi-durable";
import type { ExecutionStep } from "../shared/contracts.ts";
import type { EntryRecord } from "@earendil-works/pi-durable";

const USER_ENTRY_KIND = "personal-agent.user";
const PAGE_SIZE = 256;
const MAX_SUMMARY_LENGTH = 180;

type ProgressReporter = (conversationId: string, requestId: string, step: ExecutionStep) => Promise<void>;

type ToolProgressState = ExecutionStep["state"];

type ActiveRequest = {
	readonly requestId: string;
	readonly anchorId: string;
};

/** Installs hooks that persist model and tool activity as conversation progress steps. */
export function createExecutionProgressExtension(report: ProgressReporter) {
	const requestByCall = new Map<string, { readonly conversationId: string; readonly requestId: string; readonly summary: string }>();
	const progress = (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">, summary: string, state: ToolProgressState): Promise<void> => {
		const key = toolProgressKey(String(api.conversationId), api.callId);
		const owner = requestByCall.get(key);
		if (!owner) return Promise.resolve();
		return report(owner.conversationId, owner.requestId, {
			id: `tool:${api.callId}`,
			summary: boundedSummary(owner.summary || summary),
			state,
			updatedAt: new Date(api.now()).toISOString(),
		});
	};
	return {
		extension: defineExtension({
			name: "personal-agent-progress",
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (_request, api, context) => {
						const active = await activeRequest(api, context);
						if (!active) return;
						await report(String(api.conversationId), active.requestId, {
							id: thinkingStepId(api, active.anchorId),
							summary: "正在思考…",
							state: "running",
							updatedAt: new Date(api.now()).toISOString(),
						});
					},
					afterResponse: async (message, api, context) => {
						const active = await activeRequest(api, context);
						if (!active) return;
						const hasToolCall = message.content.some((item) => item.type === "toolCall");
					if (hasToolCall) return;
					await report(String(api.conversationId), active.requestId, {
						id: thinkingStepId(api, active.anchorId),
						summary: "生成最终回复",
						state: "completed",
						updatedAt: new Date(api.now()).toISOString(),
					});
					},
				}),
				hook(ToolTask, {
					beforeTool: async (call, api, context) => {
						const active = await activeRequest(api, context);
						if (!active) return;
						requestByCall.set(toolProgressKey(String(api.conversationId), call.id), {
							conversationId: String(api.conversationId),
							requestId: active.requestId,
							summary: toolSummary(call),
						});
						await report(String(api.conversationId), active.requestId, {
							id: `tool:${call.id}`,
							summary: boundedSummary(toolSummary(call)),
							state: "running",
							updatedAt: new Date(api.now()).toISOString(),
						});
					},
					afterTool: async (call, result, api) => {
						const state = result.isError ? "failed" : "completed";
						await progress({ callId: call.id, conversationId: api.conversationId, now: api.now }, toolSummary(call), state);
						requestByCall.delete(toolProgressKey(String(api.conversationId), call.id));
					},
				}),
			],
		}),
			reportToolState: (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">, state: ToolProgressState) => progress(api, "", state),
	};
}

async function activeRequest(api: HookApi, context: Context): Promise<ActiveRequest | undefined> {
	const page = await api.entries({ order: "descending" }, PAGE_SIZE, undefined, context);
	const input = page.items.find(isPersonalAgentInput);
	const latest = page.items[0];
	const requestId = input ? requestIdFrom(input) : undefined;
	return requestId && latest ? { requestId, anchorId: String(latest.id) } : undefined;
}

function isPersonalAgentInput(entry: EntryRecord): boolean {
	return entry.kind === USER_ENTRY_KIND && requestIdFrom(entry) !== undefined;
}

function requestIdFrom(entry: EntryRecord): string | undefined {
	const data = entry.data;
	// Persisted conversation entries are the trust boundary for the app-authored request ID.
	if (data === undefined || data === null || Array.isArray(data) || typeof data !== "object") return undefined;
	return typeof data.requestId === "string" ? data.requestId : undefined;
}

function thinkingStepId(api: HookApi, anchorId: string): string {
	return `thinking:${api.taskId}:${anchorId}`;
}

function toolSummary(call: ToolHookCall): string {
	if (call.name === "powershell") {
		const command = call.arguments.command;
		return typeof command === "string" ? `运行 PowerShell：${redactCommand(command)}` : "运行 PowerShell 命令";
	}
	if (call.name === "public_web_search") return "搜索网页";
	return `调用 ${call.name}`;
}

function redactCommand(command: string): string {
	const assignment = /((?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passwd|credential|secret|token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s;,]+)/giu;
	const namedArgument = /((?:--?)(?:api[-_]?key|access[-_]?token|client[-_]?secret|password|passwd|credential|secret|token)\s+)(?:"[^"]*"|'[^']*'|[^\s;,]+)/giu;
	return boundedSummary(command.replace(assignment, "$1[已隐藏]").replace(namedArgument, "$1[已隐藏]").replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu, "Bearer [已隐藏]"));
}

function boundedSummary(summary: string): string {
	const compact = summary.replace(/\s+/gu, " ").trim();
	return compact.length <= MAX_SUMMARY_LENGTH ? compact : `${compact.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
}

function toolProgressKey(conversationId: string, callId: string): string {
	return JSON.stringify([conversationId, callId]);
}
