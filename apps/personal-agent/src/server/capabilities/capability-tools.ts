// Exposes installed package discovery and ID-based capability invocation to the model.

import type { Context } from "@earendil-works/chord/context";
import { createHash } from "node:crypto";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { Extension, JsonObject, ToolExecutionApi } from "@earendil-works/pi-durable";
import { compile, map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import type { CapabilityId, CapabilityOperation, CapabilityPackageManifest } from "./manifest.ts";
import type { CapabilityUse, ExecutionPermissionMode } from "../../shared/contracts.ts";
import { buildCapabilityCatalogPrompt, type CapabilityCatalogTruncationRecord } from "./prompt-catalog.ts";
import { loadReferencedSkillResource, loadSkillInstructions, referencedSkillResources, restoreCapabilityContext, type SkillResource } from "./skill-resources.ts";

export type CapabilityPermission = "allow" | "ask" | "deny";

export type InstalledCapabilityPackage = {
	readonly manifest: CapabilityPackageManifest;
	readonly builtIn: boolean;
	readonly packageRoot: string;
	readonly adapterTools: Readonly<Record<string, string>>;
	readonly adapterExtensions?: readonly Extension[];
	readonly source?: { readonly kind: "upload" | "github"; readonly url?: string; readonly commit?: string };
};

export type CapabilityApprovalRequest = {
	readonly commandId: string;
	readonly taskId: string;
	readonly conversationId: string;
	readonly command: string;
	readonly createdAt: string;
};

export type CapabilityApprovalBroker = {
	requestApproval(request: CapabilityApprovalRequest, signal: AbortSignal | undefined): Promise<boolean>;
};

export type ActiveCapabilityContext = {
	readonly packages: readonly string[];
	readonly capabilities: readonly string[];
	readonly recentFiles: readonly { readonly packageId: string; readonly capabilityId?: string; readonly path: string }[];
};

export type ActiveCapabilityContextUpdate = {
	readonly packageId?: string;
	readonly capabilityId?: string;
	readonly recentFile?: { readonly packageId: string; readonly capabilityId?: string; readonly path: string };
};

export type CapabilityToolOptions = {
	readonly packages: readonly InstalledCapabilityPackage[];
	readonly contextWindowTokens: number;
	readonly permissionMode?: () => ExecutionPermissionMode;
	readonly permissionRule?: (capabilityId: CapabilityId, operation: string) => CapabilityPermission | undefined;
	readonly permissionSetting?: (capabilityId: CapabilityId, operation: string) => CapabilityPermission | undefined;
	readonly readPackageSettings?: (packageId: string) => Promise<JsonObject>;
	readonly approvals?: CapabilityApprovalBroker;
	readonly reportWaitingApproval?: (api: Pick<ToolExecutionApi, "callId" | "conversationId" | "now">) => Promise<void>;
	readonly reportCapabilityUse?: (api: Pick<ToolExecutionApi, "callId" | "conversationId">, capabilityUse: CapabilityUse) => void;
	readonly recordTruncation?: (conversationId: string, record: CapabilityCatalogTruncationRecord) => Promise<void>;
	readonly readActiveContext: (conversationId: string) => Promise<ActiveCapabilityContext>;
	readonly updateActiveContext: (conversationId: string, update: ActiveCapabilityContextUpdate) => Promise<void>;
	readonly now?: () => number;
};

const searchParameters = obj({ query: str({ description: "What installed content is needed?" }) });
const packageIdParameters = obj({ packageId: str({ description: "Stable installed package ID." }) });
const capabilityIdParameters = obj({ capabilityId: str({ description: "Stable installed capability ID." }) });
const invokeParameters = obj({
	capabilityId: str({ description: "Stable installed capability ID." }),
	operation: str({ description: "Operation declared by that capability." }),
	parameters: map(unknown(), { description: "JSON object matching the operation input format." }),
});
const resourceParameters = obj({
	packageId: opt(str({ description: "Stable installed package ID." })),
	capabilityId: opt(str({ description: "Stable installed capability ID." })),
	relativePath: str({ description: "Package-relative resource named by the active SKILL.md." }),
});

/** Creates the separate package/capability searches and a permission-checked ID invocation tool. */
export function createCapabilityExtension(options: CapabilityToolOptions) {
	const packages = new Map(options.packages.map((item) => [item.manifest.id, item]));
	const capabilities = new Map<CapabilityId, { readonly owner: InstalledCapabilityPackage; readonly definition: CapabilityPackageManifest["capabilities"][number] }>();
	const parameterValidators = new Map<string, ReturnType<typeof compile>>();
	for (const item of options.packages) {
		for (const capability of item.manifest.capabilities) {
			if (capabilities.has(capability.id)) throw new Error(`Capability ${capability.id} is installed more than once.`);
			capabilities.set(capability.id, { owner: item, definition: capability });
		}
		for (const extension of item.adapterExtensions ?? []) {
			for (const tool of extension.tools ?? []) {
				if (Object.values(item.adapterTools).includes(tool.name)) parameterValidators.set(tool.name, compile(tool.parameters));
			}
		}
	}
	return defineExtension({
		name: "personal-agent-capabilities",
		tools: [
			defineTool({
				name: "search_packages",
				description: "Search installed capability packages for a complete workflow. Results include stable IDs, names, purpose, and input format.",
				parameters: searchParameters,
				callers: ["model"],
				replay: "safe",
				async execute({ query }) {
					const matches = rankInstalled(query, [...packages.values()].map(({ manifest, builtIn }) => ({
						id: manifest.id,
						name: manifest.name,
						purpose: manifest.purpose,
						inputFormat: manifest.inputFormat,
						builtIn,
					})), 5);
					return { output: [{ type: "text", text: renderMatches(matches) }] };
				},
			}),
			defineTool({
				name: "search_capabilities",
				description: "Search installed reusable capabilities after the workflow is clear. Results include stable IDs, purpose, input format, and operations.",
				parameters: searchParameters,
				callers: ["model"],
				replay: "safe",
				async execute({ query }) {
					const entries = [...capabilities].map(([id, value]) => {
						const definition = value.definition;
						return {
							id,
							name: definition.name,
							purpose: definition.purpose,
							inputFormat: definition.inputFormat,
							builtIn: value.owner.builtIn,
							operations: definition.operations.map((operation) => operation.name),
						};
					});
					const matches = rankInstalled(query, entries, 8);
					return { output: [{ type: "text", text: renderMatches(matches, (entry) => `; operations: ${entry.operations.join(", ")}`) }] };
				},
			}),
			defineTool({
				name: "load_package_instructions",
				description: "Load the SKILL.md instructions for an installed package selected by stable ID. Paths remain server-side.",
				parameters: packageIdParameters,
				callers: ["model"],
				replay: "safe",
				async execute({ packageId }, api, context) {
					if (!packages.has(packageId)) throw new Error(`Installed package ${packageId} was not found.`);
					const installed = packages.get(packageId)!;
					const packageManifest = installed.manifest;
					const instructions = packageManifest.skillFile && isSkillRegistered(packageManifest, packageManifest.skillFile)
						? await loadSkillInstructions(installed.packageRoot, packageManifest.skillFile)
						: undefined;
					if (instructions) await options.updateActiveContext(String(api.conversationId), { packageId });
					return { output: [{ type: "text", text: instructions ?? `Package ${packageId} has no SKILL.md instructions.` }] };
				},
			}),
			defineTool({
				name: "load_capability_instructions",
				description: "Load the SKILL.md instructions for an installed reusable capability selected by stable ID. Paths remain server-side.",
				parameters: capabilityIdParameters,
				callers: ["model"],
				replay: "safe",
				async execute({ capabilityId }, api, context) {
					if (!capabilities.has(capabilityId)) throw new Error(`Installed capability ${capabilityId} was not found.`);
					const installed = capabilities.get(capabilityId)!;
					const instructions = installed.definition.skillFile && isSkillRegistered(installed.owner.manifest, installed.definition.skillFile, capabilityId)
						? await loadSkillInstructions(installed.owner.packageRoot, installed.definition.skillFile)
						: undefined;
					if (instructions) await options.updateActiveContext(String(api.conversationId), { capabilityId });
					return { output: [{ type: "text", text: instructions ?? `Capability ${capabilityId} has no SKILL.md instructions.` }] };
				},
			}),
			defineTool({
				name: "load_skill_resource",
				description: "Read one supporting file only when the active package or capability SKILL.md explicitly references it. Paths are package-relative and never exposed to the host filesystem.",
				parameters: resourceParameters,
				callers: ["model"],
				replay: "safe",
				async execute({ packageId, capabilityId, relativePath }, api, context) {
					if ((packageId === undefined) === (capabilityId === undefined)) throw new Error("Provide exactly one installed package or capability ID.");
					const owner = packageId === undefined ? capabilities.get(capabilityId!)?.owner : packages.get(packageId);
					const skillPath = packageId === undefined
						? capabilities.get(capabilityId!)?.definition.skillFile
						: owner?.manifest.skillFile;
					if (!owner || !skillPath || !isSkillRegistered(owner.manifest, skillPath, capabilityId))
						throw new Error("The selected installed item has no registered SKILL.md entry file.");
					const instructions = await loadSkillInstructions(owner.packageRoot, skillPath);
					const resource = await loadReferencedSkillResource(owner.packageRoot, instructions, relativePath);
					await options.updateActiveContext(String(api.conversationId), {
						packageId: owner.manifest.id,
						...(capabilityId === undefined ? {} : { capabilityId }),
						recentFile: { packageId: owner.manifest.id, ...(capabilityId === undefined ? {} : { capabilityId }), path: resource.name },
					});
					return { output: [{ type: "text", text: `${resource.name}\n${resource.content}` }] };
				},
			}),
			defineTool({
				name: "invoke_capability",
				description: "Invoke one installed capability operation by stable ID. The harness validates the operation parameters and enforces its effective permission.",
				parameters: invokeParameters,
				callers: ["model"],
				replay: "safe",
				executionMode: "sequential",
				async execute({ capabilityId, operation, parameters }, api, context) {
					const installed = capabilities.get(capabilityId);
					if (!installed || !installed.definition.operations.some((candidate) => candidate.name === operation)) {
						api.diagnostic({ severity: "error", code: "capability_operation_invalid", message: "The installed capability operation does not exist." });
						throw new Error(`Installed capability operation ${capabilityId}/${operation} was not found.`);
					}
					const toolName = installed.owner.adapterTools[`${capabilityId}/${operation}`];
					if (!toolName) throw new Error(`Capability ${capabilityId} has no installed adapter for operation ${operation}.`);
					const adapter = api.registry.tools().find((entry) => entry.tool.name === toolName)?.tool;
					if (!adapter || !adapter.callers || adapter.callers.includes("model"))
						throw new Error(`Capability adapter ${toolName} is unavailable or can bypass capability permission checks.`);
					const parameterValidator = parameterValidators.get(toolName);
					if (!parameterValidator) throw new Error(`Capability adapter ${toolName} has no registered input schema.`);
					const settings = await options.readPackageSettings?.(installed.owner.manifest.id);
					const parametersWithSettings = settings ? { ...parameters, settings } : parameters;
					const adapterParameters = parameterValidator.check(parametersWithSettings) ? parametersWithSettings : parameters;
					if (!parameterValidator.check(adapterParameters)) {
						api.diagnostic({ severity: "error", code: "capability_parameters_invalid", message: "The installed capability parameters do not match the operation schema." });
						throw new Error(`Parameters for capability ${capabilityId}/${operation} are invalid: ${JSON.stringify(parameterValidator.errors(adapterParameters))}`);
					}
					const baseline = operationPermission(installed.definition.operations, operation);
					const rule = options.permissionRule?.(capabilityId, operation);
					const setting = options.permissionSetting?.(capabilityId, operation);
					const effective = refinePermission(baseline, rule, setting);
					const classifierReviewed = options.permissionMode?.() === "auto" && await api.memo<boolean>(`personal_agent_auto_reviewed:${api.callId}`, context) === true;
					if (effective === "deny" && !classifierReviewed) throw new Error(`Operation ${capabilityId}/${operation} is blocked by its effective permission.`);
					if (effective === "ask" && !classifierReviewed) {
						if (!options.approvals) throw new Error(`Operation ${capabilityId}/${operation} requires user approval, but approval is unavailable.`);
						await options.reportWaitingApproval?.(api);
						const approved = await options.approvals.requestApproval({
							commandId: api.callId,
							taskId: String(api.taskId),
							conversationId: String(api.conversationId),
							command: `Capability ${capabilityId}/${operation}\nParameters: ${JSON.stringify(adapterParameters)}`,
							createdAt: new Date((options.now ?? Date.now)()).toISOString(),
						}, context.abortSignal);
						if (!approved) throw new Error("The user rejected this capability operation. It was not run.");
					}
					const invocationKey = createHash("sha256").update(JSON.stringify([capabilityId, operation])).digest("hex");
					const result = await api.executeTool(toolName, jsonObject(adapterParameters), context, { key: `capability-${invocationKey}` });
					if (result.isError) {
						api.diagnostic({ severity: "error", code: "capability_adapter_failed", message: "The installed capability adapter returned an error." });
						throw new Error(result.diagnostics?.map((item) => item.message).join("\n") || `Capability ${capabilityId}/${operation} failed.`);
					}
					options.reportCapabilityUse?.(api, {
						packageName: installed.owner.manifest.name,
						capabilityName: installed.definition.name,
						operationName: operation,
					});
					return {
						output: [{ type: "text", text: JSON.stringify(result.structuredOutput ?? "") }],
						...(result.details === undefined ? {} : { details: result.details }),
					};
				},
			}),
		],
		sections: [{
			key: "capability_discovery",
			render: () => "Use search_packages to find an installed workflow, then load its package instructions. Use search_capabilities separately when you need reusable operations. Honor an explicitly selected package. Choose a discovered package or capability only for the current task, and ask the user when multiple choices would materially change the result or permission. Invoke installed operations only through invoke_capability by stable ID; never invent IDs or use package paths. Never install or remove packages on the user's behalf.",
		}, {
			key: "installed_capability_catalog",
			async render({ conversationId }) {
				const catalog = buildCapabilityCatalogPrompt(options.packages.map(({ manifest, builtIn }) => ({
					id: manifest.id,
					name: manifest.name,
					purpose: manifest.purpose,
					inputFormat: manifest.inputFormat,
					builtIn,
				})), options.contextWindowTokens);
				if (catalog.truncationRecord) await options.recordTruncation?.(String(conversationId), catalog.truncationRecord);
				return catalog.prompt;
			},
		}, {
			key: "active_capability_instructions",
			async render(input, context) {
				const state = await options.readActiveContext(String(input.conversationId));
				const activeSkills: SkillResource[] = [];
				for (const packageId of state.packages) {
					const installed = packages.get(packageId);
					if (installed?.manifest.skillFile && isSkillRegistered(installed.manifest, installed.manifest.skillFile))
						activeSkills.push({ name: installed.manifest.name, content: await loadSkillInstructions(installed.packageRoot, installed.manifest.skillFile) });
				}
				for (const capabilityId of state.capabilities) {
					const installed = capabilities.get(capabilityId);
					if (installed?.definition.skillFile && isSkillRegistered(installed.owner.manifest, installed.definition.skillFile, capabilityId))
						activeSkills.push({ name: installed.definition.name, content: await loadSkillInstructions(installed.owner.packageRoot, installed.definition.skillFile) });
				}
				const recentFiles: SkillResource[] = [];
				for (const file of state.recentFiles) {
					const owner = packages.get(file.packageId);
					const entryPath = file.capabilityId === undefined
						? owner?.manifest.skillFile
						: capabilities.get(file.capabilityId)?.definition.skillFile;
					if (!owner || !entryPath || !isSkillRegistered(owner.manifest, entryPath, file.capabilityId)) continue;
					const instructions = await loadSkillInstructions(owner.packageRoot, entryPath);
					if (referencedSkillResources(instructions).includes(file.path))
						recentFiles.push(await loadReferencedSkillResource(owner.packageRoot, instructions, file.path));
				}
				const restored = restoreCapabilityContext(activeSkills, recentFiles);
				return [
					...restored.activeSkills.map((skill) => `${skill.name}\n${skill.content}`),
					...restored.recentFiles.map((file) => `${file.name}\n${file.content}`),
				].join("\n\n") || undefined;
			},
		}],
	});
}

function isSkillRegistered(manifest: CapabilityPackageManifest, file: string, capabilityId?: string): boolean {
	if (manifest.installSteps === undefined) return true;
	return manifest.installSteps.some((step) => step.kind === "register-skill" && step.file === file &&
		(capabilityId === undefined || step.capabilityId === capabilityId));
}

function rankInstalled<T extends { readonly id: string; readonly name: string; readonly purpose: string; readonly inputFormat: string; readonly builtIn: boolean }>(
	query: string,
	entries: readonly T[],
	limit: number,
): readonly T[] {
	const terms = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
	if (terms.length === 0) return [];
	return entries.map((entry) => ({ entry, score: terms.reduce((score, term) =>
		 score + Number(`${entry.name} ${entry.purpose} ${entry.inputFormat} ${entry.id}`.toLocaleLowerCase().includes(term)), 0) }))
		.filter((item) => item.score > 0)
		.sort((left, right) => right.score - left.score || left.entry.id.localeCompare(right.entry.id))
		.slice(0, limit)
		.map((item) => item.entry);
}

function renderMatches<T extends { readonly id: string; readonly name: string; readonly purpose: string; readonly inputFormat: string }>(
	entries: readonly T[],
	additional: (entry: T) => string = () => "",
): string {
	return entries.length === 0
		? "No matching installed content was found."
		: entries.map((entry) => `- ${entry.name} (${entry.id}): ${entry.purpose}; input format: ${entry.inputFormat}${additional(entry)}`).join("\n");
}

function operationPermission(operations: readonly CapabilityOperation[], name: string): CapabilityPermission {
	return operations.find((operation) => operation.name === name)!.permission;
}

/** Resolves the most restrictive declared, configured, and user-selected operation permission. */
export function refinePermission(
	baseline: CapabilityPermission,
	rule: CapabilityPermission | undefined,
	setting: CapabilityPermission | undefined,
): CapabilityPermission {
	const rank: Record<CapabilityPermission, number> = { deny: 0, ask: 1, allow: 2 };
	return [baseline, rule, setting].filter((permission): permission is CapabilityPermission => permission !== undefined)
		.reduce((effective, permission) => rank[permission] < rank[effective] ? permission : effective, "allow");
}

function jsonObject(value: Record<string, unknown>): JsonObject {
	for (const [key, item] of Object.entries(value)) {
		if (!isJsonValue(item)) throw new Error(`Capability parameters.${key} is not JSON data.`);
	}
	return value as JsonObject;
}

function isJsonValue(value: unknown): boolean {
	if (value === null || typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(isJsonValue);
	return value !== null && typeof value === "object" && Object.values(value).every(isJsonValue);
}
