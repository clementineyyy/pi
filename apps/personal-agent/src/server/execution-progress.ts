// Captures concise, user-visible progress from the durable agent loop.

import type { Context } from "@earendil-works/chord/context";
import { defineExtension, GenerationTask, hook, ToolTask, type HookApi, type ToolExecutionApi, type ToolHookCall } from "@earendil-works/pi-durable";
import type { CapabilityUse, ExecutionStep } from "../shared/contracts.ts";
import type { EntryRecord, ToolDiagnostic } from "@earendil-works/pi-durable";

const USER_ENTRY_KIND = "personal-agent.user";
const PAGE_SIZE = 256;
const MAX_SUMMARY_LENGTH = 180;

type ProgressReporter = (conversationId: string, requestId: string, step: ExecutionStep) => Promise<void>;

type ToolProgressState = ExecutionStep["state"];

type ActiveRequest = {
	readonly requestId: string;
	readonly anchorId: string;
};

type ToolOwner = {
	readonly conversationId: string;
	readonly requestId: string;
	readonly summary: string;
	readonly callId: string;
	readonly state?: ToolProgressState;
	readonly progressSummary?: string;
	readonly capabilityUse?: CapabilityUse;
};
type PcCommandDetails = { readonly state: string; readonly processId?: string; readonly exitCode?: number };

/** Installs hooks that persist model and tool activity as conversation progress steps. */
export function createExecutionProgressExtension(report: ProgressReporter) {
	const requestByCall = new Map<string, ToolOwner>();
	const ownerByProcess = new Map<string, ToolOwner>();
	const originalCallByWait = new Map<string, string>();
	const thinkingStepByRequest = new Map<string, string>();
	const publish = async (conversationId: string, requestId: string, step: ExecutionStep): Promise<void> => {
		const key = requestProgressKey(conversationId, requestId);
		const currentThinkingStepId = thinkingStepByRequest.get(key);
		if (currentThinkingStepId && currentThinkingStepId !== step.id) {
			await report(conversationId, requestId, {
				id: currentThinkingStepId,
				summary: "正在思考…",
				state: "completed",
				updatedAt: step.updatedAt,
			});
			thinkingStepByRequest.delete(key);
		}
		if (step.summary === "正在思考…" && step.state === "running") thinkingStepByRequest.set(key, step.id);
		await report(conversationId, requestId, step);
		if (step.id === currentThinkingStepId && step.state !== "running") thinkingStepByRequest.delete(key);
	};
	const progress = (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">, state: ToolProgressState, summary = ""): Promise<void> => {
		const key = toolProgressKey(String(api.conversationId), api.callId);
		const owner = requestByCall.get(key);
		if (!owner) return Promise.resolve();
		const stepSummary = boundedSummary(summary || owner.summary);
		requestByCall.set(key, { ...owner, state, progressSummary: stepSummary });
		return publish(owner.conversationId, owner.requestId, {
			id: `tool:${api.callId}`,
			summary: stepSummary,
			state,
			updatedAt: new Date(api.now()).toISOString(),
			...(owner.capabilityUse === undefined ? {} : { capabilityUse: owner.capabilityUse }),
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
						const stepId = thinkingStepId(api, active.anchorId);
						await publish(String(api.conversationId), active.requestId, {
							id: stepId,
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
						const key = requestProgressKey(String(api.conversationId), active.requestId);
						const stepId = thinkingStepByRequest.get(key);
						if (!stepId) return;
					await publish(String(api.conversationId), active.requestId, {
							id: stepId,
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
						const owner = {
							conversationId: String(api.conversationId),
							requestId: active.requestId,
							summary: toolSummary(call),
							callId: call.id,
						};
						const key = toolProgressKey(String(api.conversationId), call.id);
						requestByCall.set(key, owner);
						if (call.name === "wait_process" && typeof call.arguments.processId === "string") {
							const original = ownerByProcess.get(toolProgressKey(String(api.conversationId), call.arguments.processId));
							if (original) originalCallByWait.set(key, toolProgressKey(String(api.conversationId), call.arguments.processId));
						}
						await publish(String(api.conversationId), active.requestId, {
							id: `tool:${call.id}`,
							summary: boundedSummary(toolSummary(call)),
							state: "running",
							updatedAt: new Date(api.now()).toISOString(),
						});
					},
					afterTool: async (call, result, api) => {
						const callKey = toolProgressKey(String(api.conversationId), call.id);
						const pcCommand = pcCommandDetails(result.details);
						const owner = requestByCall.get(callKey);
						const preserveReportedState = result.isError && (owner?.state === "blocked" || owner?.state === "waiting_clarification");
						const state = preserveReportedState
							? owner.state
							: pcCommand?.state === "running" ? "running" : result.isError ? "failed" : "completed";
						const summary = preserveReportedState
							? owner.progressSummary ?? toolSummary(call)
							: result.isError ? toolFailureSummary(call, result.diagnostics) : toolSummary(call);
						await progress({ callId: call.id, conversationId: api.conversationId, now: api.now }, state, summary);
						const originalKey = originalCallByWait.get(callKey);
						if (originalKey && pcCommand?.state !== "running") {
							const original = ownerByProcess.get(originalKey);
							if (original) await publish(original.conversationId, original.requestId, {
								id: `tool:${original.callId}`,
								summary: boundedSummary(original.summary),
								state: pcCommand?.state === "exited" && pcCommand.exitCode === 0 ? "completed" : "failed",
								updatedAt: new Date(api.now()).toISOString(),
							});
							ownerByProcess.delete(originalKey);
						}
						if (call.name === "powershell" && pcCommand?.state === "running" && pcCommand.processId) {
							const owner = requestByCall.get(callKey);
							if (owner) ownerByProcess.set(toolProgressKey(String(api.conversationId), pcCommand.processId), owner);
						}
						if (state !== "running") requestByCall.delete(callKey);
						originalCallByWait.delete(callKey);
					},
				}),
			],
		}),
		reportToolState: (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">, state: ToolProgressState, summary?: string) => progress(api, state, summary),
		reportCapabilityUse: (api: Pick<ToolExecutionApi, "callId" | "conversationId">, capabilityUse: CapabilityUse): void => {
			const key = toolProgressKey(String(api.conversationId), api.callId);
			const owner = requestByCall.get(key);
			if (owner) requestByCall.set(key, { ...owner, capabilityUse });
		},
		requestIdForTool: (api: Pick<ToolExecutionApi, "callId" | "conversationId">) =>
			requestByCall.get(toolProgressKey(String(api.conversationId), api.callId))?.requestId,
		reportToolStateForCall: async (call: ToolHookCall, api: HookApi, context: Context, state: ToolProgressState, summary: string) => {
			const active = await activeRequest(api, context);
			if (!active) return;
			const key = toolProgressKey(String(api.conversationId), call.id);
			const owner = requestByCall.get(key);
			const stepSummary = boundedSummary(summary || toolSummary(call));
			if (owner) requestByCall.set(key, { ...owner, state, progressSummary: stepSummary });
			await publish(String(api.conversationId), active.requestId, {
				id: `tool:${call.id}`,
				summary: stepSummary,
				state,
				updatedAt: new Date(api.now()).toISOString(),
			});
		},
	};
}

function toolFailureSummary(call: ToolHookCall, diagnostics: readonly ToolDiagnostic[] | undefined): string {
	if (call.name !== "invoke_capability") return toolSummary(call);
	const codes = diagnostics?.map((diagnostic) => diagnostic.code) ?? [];
	if (codes.includes("capability_operation_invalid")) return "能力 operation 无效，未找到已安装操作";
	if (codes.includes("capability_parameters_invalid")) return "能力参数校验失败";
	if (codes.includes("capability_adapter_failed")) return "能力 adapter 执行失败";
	return "能力调用失败";
}

function pcCommandDetails(details: unknown): PcCommandDetails | undefined {
	if (details === null || typeof details !== "object" || Array.isArray(details)) return undefined;
	const pcCommand = (details as { readonly pcCommand?: unknown }).pcCommand;
	if (pcCommand === null || typeof pcCommand !== "object" || Array.isArray(pcCommand)) return undefined;
	const value = pcCommand as { readonly state?: unknown; readonly processId?: unknown; readonly exitCode?: unknown };
	if (typeof value.state !== "string") return undefined;
	return {
		state: value.state,
		...(typeof value.processId === "string" ? { processId: value.processId } : {}),
		...(typeof value.exitCode === "number" ? { exitCode: value.exitCode } : {}),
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

function requestProgressKey(conversationId: string, requestId: string): string {
	return JSON.stringify([conversationId, requestId]);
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
