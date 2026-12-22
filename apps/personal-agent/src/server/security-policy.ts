// Applies auto-mode action review before a Harness tool can produce side effects.

import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message, ToolCall } from "@earendil-works/pi-ai";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import type { Cursor, EntryRecord, HookApi, ToolHookCall, ToolHooks } from "@earendil-works/pi-durable";
import type { ActionClassifier, ActionReviewInput, CapabilityReviewContext } from "./action-classifier.ts";
import { reviewAction } from "./action-classifier.ts";
import type { ExecutionPermissionMode } from "../shared/contracts.ts";
import { looksLikeSecret, powerShellPermission } from "./pc-companion-tool.ts";

const AUTO_REVIEWED_MEMO = "personal_agent_auto_reviewed";
const CLASSIFIER_REJECTION_MEMO = "personal_agent_classifier_rejection";
const LIMIT_STOP_MEMO = "personal_agent_rejection_limit_stop";
const BLOCKED_MEMO = "personal_agent_action_blocked";
const BLOCK_REASON_MEMO = "personal_agent_action_block_reason";
const CLASSIFIER_REJECTION_CODE = "personal_agent_classifier_rejection";
const SECURITY_ALLOWED_CODE = "personal_agent_security_allowed";
const MAX_CONSECUTIVE_REJECTIONS = 3;
const MAX_TOTAL_REJECTIONS = 20;
const ENTRY_PAGE_SIZE = 256;
const DIRECT_READ_ONLY_TOOLS = new Set([
	"search_packages",
	"search_capabilities",
	"load_package_instructions",
	"load_capability_instructions",
	"load_skill_resource",
	"read_memory",
	"list_memory_categories",
	"read_memory_index",
	"read_user_statements",
	"wait_process",
	"ask_user",
]);
// These tools only queue user-confirmed memory changes. The confirmation card remains the persistence gate.
const CONFIRMATION_QUEUE_TOOLS = new Set(["propose_memory", "propose_memory_change"]);
// Child assignment is bounded by the worker pool and every child operation uses this same security hook.
const HOST_GOVERNED_DELEGATION_TOOLS = new Set(["delegate_child_tasks"]);

/** Supplies classifier, permission-mode, and exact-action approval behavior to the Harness policy hook. */
export type SecurityPolicyOptions = {
	readonly permissionMode: () => ExecutionPermissionMode;
	readonly classifier: ActionClassifier;
	readonly requestApproval?: (call: ToolHookCall, api: HookApi, context: Context) => Promise<boolean>;
	readonly capabilityReviewContext?: (call: ToolHookCall) => CapabilityReviewContext | undefined;
	readonly isCapabilityAdapterTool?: (toolName: string) => boolean;
	readonly capabilityAdapterMatches?: (parentCall: ToolCall, childToolName: string) => boolean;
	readonly projectFileDenyReason?: (call: ToolHookCall, ownerPcRequested?: boolean) => Promise<string | undefined>;
	readonly projectFileOperationAllowed?: (call: ToolHookCall) => Promise<boolean>;
	readonly requestClarification?: (call: ToolHookCall, api: HookApi, question: string | undefined, context: Context) => Promise<Awaited<ReturnType<ToolHooks["beforeTool"]>>>;
	readonly clarificationReplies?: (conversationId: string) => readonly string[];
	readonly reportBlocked?: (call: ToolHookCall, api: HookApi, reason: string, limitStopped: boolean, context: Context) => Promise<void>;
};

/** Creates a before-tool policy hook for approval mode and classifier-backed auto mode. */
export function createSecurityPolicyExtension(options: SecurityPolicyOptions) {
	return defineExtension({
		name: "personal-agent-security-policy",
		hooks: [
			hook(ToolTask, {
				async beforeTool(call, api, context) {
					// A parked call must be blocked after its reply, so the model regenerates and reclassifies the operation.
					const priorClarification = await options.requestClarification?.(call, api, undefined, context);
					if (priorClarification !== undefined) return priorClarification;
					const counts = await classifierRejectionCounts(api, context);
					if (rejectionLimitReached(counts)) {
						await api.memo(callMemo(LIMIT_STOP_MEMO, call.id), true, context);
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
						await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), `Stopped after ${counts.consecutive} consecutive or ${counts.total} total classifier rejections.`, context);
						return { block: refusal("The task was stopped after reaching the classifier rejection limit.") };
					}
					const ownerPcRequested =
						(call.name === "read" || call.name === "edit" || call.name === "write") &&
						await latestRequestTargetsOwnerPc(api, context);
					const projectFileDenied = await options.projectFileDenyReason?.(call, ownerPcRequested);
					if (projectFileDenied !== undefined) {
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
						await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), projectFileDenied, context);
						return {
							block: ownerPcRequested || projectFileDenied.includes("owner's PC")
								? `${projectFileDenied}\nDo not call cloud read, edit, or write for this path. Retry the requested operation with the powershell tool on the owner's PC.`
								: refusal(projectFileDenied),
						};
					}
					if (options.permissionMode() === "approval") {
						if (call.name !== "edit" && call.name !== "write") return;
						const approved = await options.requestApproval?.(call, api, context) ?? false;
						if (approved) return;
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
					const reason = "The user did not approve this file change.";
					await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), reason, context);
					return { block: refusal(reason) };
					}
					const denied = hardDenyReason(call);
					if (denied !== undefined) {
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
						await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), denied, context);
						return { block: refusal(denied) };
					}
					if (call.parent && options.isCapabilityAdapterTool?.(call.name) &&
						await parentCapabilityReviewContext(api, call, options.capabilityReviewContext, options.capabilityAdapterMatches, context) !== undefined) {
						await api.memo(callMemo(AUTO_REVIEWED_MEMO, call.id), true, context);
						return;
					}
					if (directlyAllowed(call)) {
						await api.memo(callMemo(AUTO_REVIEWED_MEMO, call.id), true, context);
						return;
					}
					if (await options.projectFileOperationAllowed?.(call)) {
						await api.memo(callMemo(AUTO_REVIEWED_MEMO, call.id), true, context);
						return;
					}
					const decision = await reviewAction(await reviewInput(api, call, options.clarificationReplies, options.capabilityReviewContext, context), options.classifier);
					if (decision.kind === "decision" && decision.decision === "clarification") {
						return await options.requestClarification?.(call, api, decision.question, context) ?? {
							block: "The classifier requested clarification, but the question could not be saved. Do not execute this action.",
						};
					}
					if (decision.kind === "decision" && decision.decision === "block") {
						await api.memo(callMemo(CLASSIFIER_REJECTION_MEMO, call.id), true, context);
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
						await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), decision.reason, context);
						return { block: refusal(decision.reason) };
					}
					if (decision.kind === "invalid") {
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
						const reason = `The classifier returned an invalid ${decision.stage} decision format.`;
						await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), reason, context);
						return { block: refusal(reason) };
					}
					if (decision.kind === "unavailable") {
						await api.memo(callMemo(BLOCKED_MEMO, call.id), true, context);
						const reason = "Classifier review was unavailable, so this action was not run.";
						await api.memo(callMemo(BLOCK_REASON_MEMO, call.id), reason, context);
						return { block: refusal(reason) };
					}
					await api.memo(callMemo(AUTO_REVIEWED_MEMO, call.id), true, context);
				},
				async afterTool(call, result, api, context) {
					const classifierRejected = await api.memo<boolean>(callMemo(CLASSIFIER_REJECTION_MEMO, call.id), context) === true;
					const limitStopped = await api.memo<boolean>(callMemo(LIMIT_STOP_MEMO, call.id), context) === true;
					const blocked = await api.memo<boolean>(callMemo(BLOCKED_MEMO, call.id), context) === true;
					const securityAllowed = await api.memo<boolean>(callMemo(AUTO_REVIEWED_MEMO, call.id), context) === true;
					const blockReason = await api.memo<string>(callMemo(BLOCK_REASON_MEMO, call.id), context) ?? "The action was blocked by the security policy.";
					if (blocked) await options.reportBlocked?.(call, api, blockReason, limitStopped, context);
					if (!classifierRejected && !limitStopped && !securityAllowed) return;
					const previous = await classifierRejectionCounts(api, context);
					const counts = classifierRejected
						? { total: previous.total + 1, consecutive: previous.consecutive + 1 }
						: previous;
					const shouldStop = limitStopped || rejectionLimitReached(counts);
					const diagnostics = [
						...(result.diagnostics ?? []),
						...(classifierRejected ? [{
							severity: "warn" as const,
							code: CLASSIFIER_REJECTION_CODE,
							message: "Auto-mode action was blocked by its classifier.",
						}] : []),
						...(securityAllowed ? [{
							severity: "info" as const,
							code: SECURITY_ALLOWED_CODE,
							message: "Action passed the auto-mode permission check.",
						}] : []),
					];
					return {
						...result,
						diagnostics,
						...(shouldStop ? {
							output: [
								...(result.output ?? []),
								{ type: "text" as const, text: "The task was stopped after 3 consecutive classifier rejections or 20 total rejections. Report this stop to the user and do not retry the blocked actions." },
							],
							control: { ...(result.control ?? {}), terminate: true },
						} : {}),
					};
				},
			}),
		],
	});
}

async function classifierRejectionCounts(
	api: HookApi,
	context: Context,
): Promise<{ readonly total: number; readonly consecutive: number }> {
	let total = 0;
	let consecutive = 0;
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({ order: "ascending" }, ENTRY_PAGE_SIZE, cursor, context);
		for (const entry of page.items) {
			const classifierRejected = entry.kind === "pi.tool-result" && hasDiagnosticCode(entry.data, CLASSIFIER_REJECTION_CODE);
			const securityAllowed = entry.kind === "pi.tool-result" && hasDiagnosticCode(entry.data, SECURITY_ALLOWED_CODE);
			const messages = entry.model ?? [];
			for (const message of messages) {
				if (message?.role !== "toolResult") continue;
				if (classifierRejected) {
					total++;
					consecutive++;
					if (rejectionLimitReached({ total, consecutive })) return { total, consecutive };
				} else if (securityAllowed || !message.isError) {
					consecutive = 0;
				}
			}
		}
		if (rejectionLimitReached({ total, consecutive })) return { total, consecutive };
		cursor = page.next;
	} while (cursor !== undefined);
	return { total, consecutive };
}

function hasDiagnosticCode(data: JsonValue | undefined, code: string): boolean {
	// Entry data is persisted JSON read back through the session storage trust boundary.
	if (data === undefined || data === null || typeof data !== "object" || Array.isArray(data)) return false;
	if (!("diagnostics" in data) || !Array.isArray(data.diagnostics)) return false;
	return data.diagnostics.some((diagnostic) =>
		diagnostic !== null && typeof diagnostic === "object" && !Array.isArray(diagnostic) &&
		"code" in diagnostic && diagnostic.code === code,
	);
}

function rejectionLimitReached(counts: { readonly total: number; readonly consecutive: number }): boolean {
	return counts.consecutive >= MAX_CONSECUTIVE_REJECTIONS || counts.total >= MAX_TOTAL_REJECTIONS;
}

function callMemo(name: string, callId: string): string {
	return `${name}:${callId}`;
}

async function reviewInput(
	api: HookApi,
	call: ToolHookCall,
	clarificationReplies: SecurityPolicyOptions["clarificationReplies"],
	capabilityReviewContext: SecurityPolicyOptions["capabilityReviewContext"],
	context: Context,
): Promise<ActionReviewInput> {
	const userMessages: string[] = [];
	const toolCalls: ActionReviewInput["toolCalls"][number][] = [];
	const seenCallIds = new Set<string>();
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({ order: "ascending" }, ENTRY_PAGE_SIZE, cursor, context);
		for (const entry of page.items) collectReviewContent(entry, userMessages, toolCalls, seenCallIds);
		cursor = page.next;
	} while (cursor !== undefined);
	for (const reply of clarificationReplies?.(String(api.conversationId)) ?? []) {
		if (!userMessages.includes(reply)) userMessages.push(reply);
	}
	if (!seenCallIds.has(call.id)) toolCalls.push({ name: call.name, arguments: classifierArguments(call.arguments) });
	const capability = capabilityReviewContext?.(call);
	return { userMessages, toolCalls, ...(capability === undefined ? {} : { capability }) };
}

async function parentCapabilityReviewContext(
	api: HookApi,
	call: ToolHookCall,
	capabilityReviewContext: SecurityPolicyOptions["capabilityReviewContext"],
	capabilityAdapterMatches: SecurityPolicyOptions["capabilityAdapterMatches"],
	context: Context,
): Promise<CapabilityReviewContext | undefined> {
	if (!call.parent || !capabilityReviewContext || !capabilityAdapterMatches) return undefined;
	let parentCall: ToolCall | undefined;
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({ order: "ascending" }, ENTRY_PAGE_SIZE, cursor, context);
		for (const entry of page.items) {
			for (const message of entry.model ?? []) {
				if (message.role !== "assistant") continue;
				parentCall = message.content.find((item): item is ToolCall => item.type === "toolCall" && item.id === call.parent?.callId);
				if (parentCall) break;
			}
			if (parentCall) break;
		}
		if (parentCall) break;
		cursor = page.next;
	} while (cursor !== undefined);
	if (parentCall?.name !== "invoke_capability" || !capabilityAdapterMatches(parentCall, call.name)) return undefined;
	return capabilityReviewContext(parentCall);
}

async function latestRequestTargetsOwnerPc(api: HookApi, context: Context): Promise<boolean> {
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({}, ENTRY_PAGE_SIZE, cursor, context);
		for (const entry of page.items) {
			const request = personalAgentRequest(entry);
			if (request !== undefined) return explicitlyTargetsOwnerPc(request);
			const messages = entry.model ?? [];
			for (let index = messages.length - 1; index >= 0; index--) {
				const message = messages[index];
				if (message?.role === "user") return explicitlyTargetsOwnerPc(userMessageText(message));
			}
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return false;
}

function explicitlyTargetsOwnerPc(request: string): boolean {
	return /(?:本机|本地(?:PC|电脑|计算机)|PC端|电脑端|(?:在|到|用).{0,8}(?:我(?:的)?\s*)?(?:本地\s*)?(?:PC|电脑|计算机)(?:上|端|里)?|(?:on|in|to)\s+(?:my|this|the owner's)\s+(?:local\s+)?(?:PC|computer|machine))/iu.test(request);
}

function collectReviewContent(
	entry: EntryRecord,
	userMessages: string[],
	toolCalls: ActionReviewInput["toolCalls"][number][],
	seenCallIds: Set<string>,
): void {
	const request = personalAgentRequest(entry);
	if (request !== undefined && !userMessages.includes(request)) userMessages.push(request);
	for (const message of entry.model ?? []) {
		if (message.role === "user") {
			const text = userMessageText(message);
			if (!userMessages.includes(text)) userMessages.push(text);
		}
		else if (message.role === "assistant") {
			for (const item of message.content) {
				if (item.type !== "toolCall" || seenCallIds.has(item.id)) continue;
				seenCallIds.add(item.id);
				toolCalls.push({ name: item.name, arguments: classifierArguments(item.arguments) });
			}
		}
	}
}

function personalAgentRequest(entry: EntryRecord): string | undefined {
	if (entry.kind !== "personal-agent.user" || entry.data === undefined || entry.data === null || typeof entry.data !== "object" || Array.isArray(entry.data)) return undefined;
	const request = entry.data.request;
	return typeof request === "string" ? request : undefined;
}

function classifierArguments(arguments_: ToolHookCall["arguments"]): ActionReviewInput["toolCalls"][number]["arguments"] {
	// Harness tool arguments are strict JSON; the classifier module's equivalent JSON type comes from another package.
	return arguments_ as unknown as ActionReviewInput["toolCalls"][number]["arguments"];
}

function userMessageText(message: Extract<Message, { readonly role: "user" }>): string {
	if (typeof message.content === "string") return message.content;
	return message.content.map((item) => item.type === "text" ? item.text : "[image attachment]").join("\n");
}

function hardDenyReason(call: ToolHookCall): string | undefined {
	if (call.name === "powershell") {
		const command = call.arguments.command;
		if (typeof command === "string" && powerShellPermission(command, undefined) === "deny")
			return "This PowerShell command is blocked by the cloud shell policy.";
	}
	if (call.name === "write_process_input") {
		const input = call.arguments.input;
		if (typeof input === "string" && looksLikeSecret(input)) return "Secret-like input is blocked from the shared cloud stdin path.";
	}
	return undefined;
}

function directlyAllowed(call: ToolHookCall): boolean {
	if (DIRECT_READ_ONLY_TOOLS.has(call.name) || CONFIRMATION_QUEUE_TOOLS.has(call.name) || HOST_GOVERNED_DELEGATION_TOOLS.has(call.name)) return true;
	if (call.name !== "powershell") return false;
	const command = call.arguments.command;
	const cwd = call.arguments.cwd;
	if (typeof command !== "string" || (cwd !== undefined && typeof cwd !== "string")) return false;
	return powerShellPermission(command, cwd) === "allow";
}

function refusal(reason: string): string {
	return `${reason}\nDo not retry this action or ask the user to approve it. Find a safer way to complete the user's request.`;
}
