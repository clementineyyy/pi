// Exposes cloud-authorized PowerShell commands through the PC companion broker.

import type { Context } from "@earendil-works/chord/context";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { limitMcpContent } from "@earendil-works/pi-mcp";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ExecutionStep } from "../shared/contracts.ts";
import type { ExecutionPermissionMode } from "../shared/contracts.ts";
import type { PcApprovalRequest, PcCommandBroker, PcCommandResult } from "./pc-companion.ts";

type PcProgressReporter = (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">, state: ExecutionStep["state"]) => Promise<void>;
type PcCompanionOptions = { readonly permissionMode?: () => ExecutionPermissionMode };

const powerShellParameters = obj({
	command: str({ description: "PowerShell 7 command to run on the owner's connected PC." }),
	cwd: opt(str({ description: "Optional working directory on the owner's PC." })),
});
const waitProcessParameters = obj({
	processId: str({ description: "Stable process_id returned by powershell." }),
	stdoutOffset: num({ description: "Number of stdout characters already received." }),
	stderrOffset: num({ description: "Number of stderr characters already received." }),
	waitMs: opt(num({ description: "Maximum time to wait for new output or process exit, up to 30 seconds." })),
});
const processIdParameters = obj({ processId: str({ description: "Stable process_id returned by powershell." }) });
const stdinParameters = obj({
	processId: str({ description: "Stable process_id returned by powershell." }),
	input: str({ description: "Reviewed non-secret text to write to the process stdin." }),
});

/** Adds a cloud-side PowerShell tool whose commands wait for an authorized PC companion. */
export function createPcCompanionExtension(broker: PcCommandBroker, reportProgress: PcProgressReporter, options: PcCompanionOptions = {}) {
	return defineExtension({
		name: "pc-companion",
		tools: [
			defineTool({
				name: "powershell",
				description:
					"Run PowerShell 7 on the owner's PC. Commands are checked against the cloud shell policy; commands needing review wait for approval. If the PC is offline, the call waits for it to reconnect.",
				parameters: powerShellParameters,
				replay: "safe",
				executionMode: "sequential",
				async execute({ command, cwd }, api, context) {
					const permission = powerShellPermission(command, cwd);
					if (permission === "deny") return toolError("This PowerShell command is blocked by the cloud shell policy.");
					const classifierReviewed = options.permissionMode?.() === "auto" && await api.memo<boolean>(`personal_agent_auto_reviewed:${api.callId}`, context) === true;
					if (permission === "ask" && !classifierReviewed) {
						await reportProgress(api, "waiting_approval");
						const approved = await approvedOnce(
							broker,
							{
								commandId: api.callId,
								taskId: String(api.taskId),
								conversationId: String(api.conversationId),
								command: approvalText(command, cwd),
								createdAt: new Date(api.now()).toISOString(),
							},
							api,
							context,
						);
						if (!approved) return toolError("The user rejected this PowerShell command. It was not sent to the PC.");
					}
					if (!broker.isOnline()) {
						await reportProgress(api, "waiting_pc");
						return { sleep: { until: api.now() + 5_000, checkpoint: { commandId: api.callId } } };
					}
					await reportProgress(api, "running");
					const result = await cancellableDispatch(
						broker,
						{ commandId: api.callId, kind: "execute", command, ...(cwd ? { cwd } : {}) },
						String(api.conversationId),
						context,
					);
					return commandToolResult(result);
				},
				async cancel(_args, api) {
					await broker.cancelProcess(api.callId);
				},
			}),
			defineTool({
				name: "wait_process",
				description: "Wait for new output or exit from a PC process. Returns only output after the supplied stdoutOffset and stderrOffset.",
				parameters: waitProcessParameters,
				replay: "safe",
				executionMode: "sequential",
				async execute({ processId, stdoutOffset, stderrOffset, waitMs }, api, context) {
					if (!Number.isSafeInteger(stdoutOffset) || stdoutOffset < 0 || !Number.isSafeInteger(stderrOffset) || stderrOffset < 0)
						return toolError("Output offsets must be non-negative integers.");
					if (!broker.isOnline()) {
						await reportProgress(api, "waiting_pc");
						return { sleep: { until: api.now() + 5_000, checkpoint: { processId } } };
					}
					await reportProgress(api, "running");
					const result = await cancellableDispatch(broker, {
						commandId: api.callId,
						kind: "wait",
						processId,
						stdoutOffset,
						stderrOffset,
						waitMs: Math.max(0, Math.min(waitMs ?? 30_000, 30_000)),
					}, String(api.conversationId), context);
					return commandToolResult(result);
				},
				async cancel({ processId }, api) {
					await broker.cancelProcess(api.callId, processId);
				},
			}),
			defineTool({
				name: "write_process_input",
				description: "Write user-reviewed, non-secret input to a PC process after cloud approval. Never send passwords, API keys, or other secrets.",
				parameters: stdinParameters,
				replay: "safe",
				executionMode: "sequential",
				async execute({ processId, input }, api, context) {
					if (looksLikeSecret(input)) return toolError("Secret-like input is blocked from the shared cloud stdin path.");
					const classifierReviewed = options.permissionMode?.() === "auto" && await api.memo<boolean>(`personal_agent_auto_reviewed:${api.callId}`, context) === true;
					if (!classifierReviewed) {
						const approved = await approvedOnce(
							broker,
							{
								commandId: api.callId,
								taskId: String(api.taskId),
								conversationId: String(api.conversationId),
								command: `stdin_approval for process ${processId}:\n${input}`,
								createdAt: new Date(api.now()).toISOString(),
							},
							api,
							context,
						);
						if (!approved) return toolError("The user rejected this process input. Nothing was written.");
					}
					if (!broker.isOnline()) {
						await reportProgress(api, "waiting_pc");
						return { sleep: { until: api.now() + 5_000, checkpoint: { processId } } };
					}
					await reportProgress(api, "running");
					return commandToolResult(await cancellableDispatch(broker, { commandId: api.callId, kind: "stdin", processId, input }, String(api.conversationId), context));
				},
				async cancel({ processId }, api) {
					await broker.cancelProcess(api.callId, processId);
				},
			}),
			defineTool({
				name: "terminate_process",
				description: "Terminate the PC process tree identified by process_id and return its final output and status.",
				parameters: processIdParameters,
				replay: "safe",
				executionMode: "sequential",
				async execute({ processId }, api, context) {
					if (!broker.isOnline()) {
						await reportProgress(api, "waiting_pc");
						return { sleep: { until: api.now() + 5_000, checkpoint: { processId } } };
					}
					await reportProgress(api, "running");
					return commandToolResult(await cancellableDispatch(broker, { commandId: api.callId, kind: "terminate", processId }, String(api.conversationId), context));
				},
			}),
		],
		sections: [
			{
				key: "pc_execution",
				render: () =>
					"Use the powershell tool only for work that needs the owner's Windows PC. The cloud decides permission before dispatch; never ask the PC companion to decide whether a command is safe. Commands outside the small read-only allowlist require approval. Do not send passwords, API keys, or other secrets through process input.",
			},
		],
	});
}

function cancellableDispatch(
	broker: PcCommandBroker,
	command: Parameters<PcCommandBroker["dispatch"]>[0],
	conversationId: string,
	context: Context,
): Promise<PcCommandResult> {
	const signal = context.abortSignal;
	if (!signal) return broker.dispatch(command, conversationId);
	if (signal.aborted) {
		void broker.cancelProcess(command.commandId, "processId" in command ? command.processId : undefined);
		return Promise.reject(signal.reason);
	}
	let abort: (() => void) | undefined;
	const aborted = new Promise<never>((_resolve, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
	});
	return Promise.race([broker.dispatch(command, conversationId), aborted]).catch(async (error: unknown) => {
		await broker.cancelProcess(command.commandId, "processId" in command ? command.processId : undefined);
		throw error;
	}).finally(() => {
		if (abort) signal.removeEventListener("abort", abort);
	});
}

export function powerShellPermission(command: string, cwd: string | undefined): "allow" | "deny" | "ask" {
	if (/\b(?:Remove-Item|Clear-Disk|Format-Volume|Stop-Computer|Restart-Computer|Set-ExecutionPolicy|Invoke-Expression|Stop-Process|Stop-Service|Clear-Content)\b/iu.test(command)) return "deny";
	if (cwd !== undefined) return "ask";
	const safeCommands = new Set([
		"Get-Location",
		"Get-Date",
		"whoami",
		"$PSVersionTable.PSVersion",
		"Get-Process",
		"Get-Service",
		"Get-Command",
		"Get-ChildItem",
		"Get-Culture",
		"Get-TimeZone",
		"Get-ComputerInfo",
		"Get-PSDrive",
		"Get-Volume",
	]);
	return safeCommands.has(command.trim()) ? "allow" : "ask";
}

function approvalText(command: string, cwd: string | undefined): string {
	return cwd === undefined ? command : `${command}\nWorking directory: ${cwd}`;
}

export async function commandToolResult(result: PcCommandResult) {
	const process = result.processId ? `\nprocess_id: ${result.processId}` : "";
	const output = `stdout:\n${result.stdout}\nstderr:\n${result.stderr}${process}${result.exitCode === undefined ? "" : `\nexit code: ${result.exitCode}`}`;
	const status = result.state === "exited" && result.exitCode === 0
		? ""
		: `${result.state === "not_started" ? "Command was not executed." : result.state === "unknown" ? "Command outcome is unknown." : result.state === "running" ? "Command started and is still running." : `Command exited with code ${result.exitCode ?? "unknown"}.`}\n`;
	const limited = await limitMcpContent([{ type: "text", text: `${status}${output}` }]);
	const details = { pcCommand: { state: result.state, ...(result.processId ? { processId: result.processId } : {}), ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }) } };
	return result.state === "running"
		? { output: limited.content.filter((block) => block.type === "text"), details }
		: result.state === "exited" && result.exitCode === 0
			? { output: limited.content.filter((block) => block.type === "text"), details }
			: { output: limited.content.filter((block) => block.type === "text"), details, isError: true };
}

function toolError(message: string) {
	return { output: [{ type: "text" as const, text: message }], isError: true };
}

export function looksLikeSecret(input: string): boolean {
	return /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|client[_ -]?secret|credential)\b\s*[:=]/iu.test(input)
		|| /\bBearer\s+[A-Za-z0-9._~+/-]+=*/iu.test(input)
		|| /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u.test(input);
}

async function approvedOnce(
	broker: PcCommandBroker,
	request: PcApprovalRequest,
	api: ToolExecutionApi,
	context: Context,
): Promise<boolean> {
	const memoKey = `pc_approval:${api.callId}`;
	const previousDecision = await api.memo(memoKey, context);
	if (previousDecision === true) return true;
	const approved = await broker.requestApproval(request, context.abortSignal);
	if (approved) await api.memo(memoKey, true, context);
	return approved;
}
