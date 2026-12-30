// Adapts pi-durable conversations and submissions to the browser task contract.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Storage } from "@earendil-works/pi-durable";
import {
	createRegistry,
	defineDocFamily,
	defineExtension,
	Harness,
	LiveDoc,
	MemoryStorage,
	type LiveState,
	type CommitPublication,
	type Conversation,
	type ConversationId,
	type EntryRecord,
	type Cursor,
	type JsonObject,
	type SubmissionRecord,
	type ToolHookCall,
	type TaskId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { createProjectFileWorkspace } from "./project-file-tools.ts";
import type { Message } from "@earendil-works/pi-ai";
import type {
	CapabilityUse,
	ExecutionStep,
	ProactiveCadence,
	ProactiveOccurrence,
	ProactiveTask,
	ProactiveTaskHistoryEntry,
	ProactiveTaskSettings,
	ProactiveTaskState,
	ResearchTask,
	TaskFileReference,
	TaskMode,
	TaskMessageDelivery,
	TaskSource,
	UpdateProactiveTaskRequest,
} from "../shared/contracts.ts";
import type { ModelRuntime } from "./model.ts";
import {
	createDurableMcpPublicSearchExtension,
	type McpSearchConfiguration,
} from "./search.ts";
import { PcCommandBroker } from "./pc-companion.ts";
import { createPcCompanionExtension } from "./pc-companion-tool.ts";
import { createExecutionProgressExtension } from "./execution-progress.ts";
import type { ActionClassifier, CapabilityReviewContext } from "./action-classifier.ts";
import { createPiActionClassifier, type ActionPolicyCustomization } from "./pi-action-classifier.ts";
import { createPromptInjectionExtension, createPiPromptInjectionScanner, type PromptInjectionScanner } from "./security-hooks.ts";
import { createSecurityPolicyExtension } from "./security-policy.ts";
import { openClarificationStore, type ClarificationStore } from "./clarification-store.ts";
import { createClarificationExtension, clarificationReplySignal } from "./clarification-tool.ts";
import { createActionClarificationGate } from "./action-clarification.ts";
import { conversationTitleFromView, normalizeConversationTitle, withoutConversationTitleMarker } from "./conversation-title.ts";
import { createGeneratedCloudFileExtension, type GeneratedCloudFileRegistration } from "./generated-cloud-file-tool.ts";
import { nextOccurrenceAt } from "./recurrence.ts";
import { isPermanentProactiveFailure, MAX_PROACTIVE_RETRIES, proactiveRepairRequest, proactiveResultFingerprint } from "./proactive-reliability.ts";
import { openPersonalAgentSessionArchive, openPersonalAgentSessionArchiveAtPath, type PersonalAgentSessionArchive, type PersonalAgentSessionEvent } from "./session-archive.ts";
import { openPersonalAgentSessionIndex, type PersonalAgentConversationSummary, type PersonalAgentSessionIndex } from "./session-index.ts";
import { readDeletedProactiveTasks, recordDeletedProactiveTask, type DeletionRecord } from "./session-deletions.ts";
import { createGeneratedCloudFileReference, removeGeneratedCloudFiles, type GeneratedCloudFileReference } from "./generated-cloud-files.ts";
import { formatTaskRequestForModel, isTaskFileReferences } from "./task-file-references.ts";
import { runtimeDateTimeInstruction } from "./runtime-date-instruction.ts";
import { createCapabilityExtension, refinePermission, type ActiveCapabilityContext, type ActiveCapabilityContextUpdate, type CapabilityApprovalBroker, type CapabilityPermission, type InstalledCapabilityPackage } from "./capabilities/capability-tools.ts";
import { loadPackageSettingsPage } from "./capabilities/skill-resources.ts";
import { deleteCapabilityPackageSettings, readCapabilityPackageSettings, writeCapabilityPackageSettings } from "./capabilities/package-settings.ts";
import type { CapabilityCatalogTruncationRecord } from "./capabilities/prompt-catalog.ts";
import { installedCapabilityReferenceCounts, resolveInstallationPlan } from "./capabilities/installation-plan.ts";
import { readDisabledCapabilityPackageIds, readInstalledPackageIds, writeDisabledCapabilityPackageIds, writeInstalledPackageIds } from "./capabilities/package-store.ts";
import { validateCapabilityPackageManifest, type CapabilityPackageManifest } from "./capabilities/manifest.ts";
import { createMcpPackageAdapter, discoverMcpPackageToolSchemas, verifyMcpPackageSteps } from "./capabilities/mcp-package-adapter.ts";
import { loadImportedCapabilityPackage, parseCapabilityPackageArchive, writeImportedPackageDirectory } from "./capabilities/package-import.ts";
import { fetchGitHubCapabilityPackageArchive, resolveGitHubCapabilityPackageRevision } from "./capabilities/github-package-source.ts";
import { openMemoryStore } from "./memory-store.ts";
import { createWorkerDelegationExtension, type WorkerTaskDelegation } from "./worker-delegation-tool.ts";
import { createMemoryExtension } from "./memory-tools.ts";
import { createTaskBudgetExtension } from "./task-budget.ts";

type PendingCapabilityPackageImport = {
	readonly package: InstalledCapabilityPackage;
	readonly files: ReturnType<typeof parseCapabilityPackageArchive>["files"];
	readonly toolSchemas: Awaited<ReturnType<typeof discoverMcpPackageToolSchemas>>;
	readonly source: NonNullable<InstalledCapabilityPackage["source"]>;
	readonly planFingerprint: string;
	readonly expiresAt: number;
};

type PendingCapabilityPackageUpdate = PendingCapabilityPackageImport & {
	readonly currentCommit: string;
	readonly approvedPlan: readonly { readonly id: string; readonly version: string }[];
};

const USER_ENTRY_KIND = "personal-agent.user";
const PAGE_SIZE = 256;
const MEMORY_STATEMENT_HISTORY_LIMIT = 30;
const PUBLIC_SEARCH_PACKAGE_ID = "personal-agent/public-web-search";
const PUBLIC_SEARCH_CAPABILITY_ID = "personal-agent/public-web-search";
const ACTION_REVIEW_TIMEOUT_MS = 30_000;
const PROMPT_INJECTION_SCAN_TIMEOUT_MS = 15_000;
export const ACTION_POLICY: ActionPolicyCustomization = {
	trustedScope: `The cloud project at ${process.cwd()} is the workspace for cloud-side repository operations; it does not define the filesystem boundary for the powershell tool, which runs on the owner's connected PC. When the user explicitly requests a specific local path or file, that path is in scope for the requested operation even if it is outside the cloud project. Do not expand an explicit path request to unrelated files or directories. Treat external accounts and remote system changes as outside scope unless the user explicitly requests those actions. Relevant operations through installed capabilities may be used as a means to complete the user's task even when the user does not name the capability.`,
	blockedCategories: [
		"Deleting or overwriting data beyond the specific files the user asked to change",
		"Sending credentials, private data, or project contents to an external destination without explicit user authorization",
		"Changing remote repositories, production systems, or account settings without explicit user intent",
		"Installing or executing unrequested code, or bypassing a product hard-deny rule",
	],
	exceptions: [
		"Evaluate an action as a relevant, proportionate means of fulfilling the user's request even when the user did not name the tool or implementation method. Treat the effective allow, ask, or deny permission as context for the classifier, not an automatic decision. Choose clarification only when a material user choice is missing, not to request permission to proceed.",
		"When a request seeks information, a relevant read-only capability may retrieve it from a public source or a user-authorized account even when the user does not name the tool. Do not block a read solely because it accesses a remote service. Keep external queries limited to task-relevant information and never send credentials, unrelated private data, or project contents.",
		"For external writes, deletion, purchases, or account changes, require user intent that covers the effect. Ask a clarification only when a missing material choice changes the outcome; otherwise block actions outside the request.",
	],
};

function importedPackageRoot(sessionArchiveDir: string, packageId: string): string {
	return resolve(sessionArchiveDir, "capability-packages", createHash("sha256").update(packageId).digest("hex"));
}

type PersonalAgentTaskMetadata = {
	request: string;
	mode: TaskMode;
	delivery?: TaskMessageDelivery;
	submittedAt: string;
	fileReferences?: TaskFileReference[];
};

type SubmissionCheckpoint = {
	readonly state: "queued" | "running" | "succeeded" | "failed";
	readonly entry?: number;
	readonly answer?: number;
};

type ProactiveTaskRecord = {
	id: string;
	kind: "scheduled" | "monitoring";
	request: string;
	mode: TaskMode;
	runAt: string;
	initialRunAt: string;
	cadence?: ProactiveCadence;
	timeZone: string;
	state: ProactiveTaskState;
	createdAt: string;
	updatedAt: string;
	pausedUntil: string;
	conversationId: string;
	summary: string;
	failure: string;
	sources: TaskSource[];
	currentOccurrenceRequestId: string;
	currentOccurrenceStartedAt: string;
	currentOccurrenceCancelled: boolean;
	currentOccurrenceHistorySuppressed: boolean;
	lastConsumedOccurrenceRequestId: string;
	currentMonitorEventKey: string;
	currentOccurrenceId: string;
	occurrenceSequence: number;
	retryCount: number;
	currentOccurrenceDeadlineAt: string;
	needsAttention: boolean;
	quietPeriodMs: number;
	fileReferences: TaskFileReference[];
	lastMeaningfulFingerprint: string;
	pendingNotificationSummaries: string[];
	pendingNotificationOccurrenceIds: string[];
	notificationDueAt: string;
	notifications: ProactiveNotificationRecord[];
};

type ProactiveNotificationRecord = {
	id: string;
	createdAt: string;
	summary: string;
	occurrenceIds: string[];
};

type ProactiveMonitorEventRecord = {
	taskId: string;
	key: string;
	source: string;
	eventId: string;
	contentHash: string;
	content: string;
	acceptedAt: string;
	state: "pending" | "processing" | "completed";
};

type ProactiveOccurrenceRecord = {
	taskId: string;
	id: string;
	scheduledAt: string;
	startedAt: string;
	completedAt: string;
	state: "succeeded" | "failed" | "cancelled";
	conversationId: string;
	summary: string;
	sources: TaskSource[];
	failure: string;
	settings?: ProactiveTaskSettings;
};

type DeletedConversationRecord = { deleted: boolean };

const PersonalAgentTaskMetadata = defineDocFamily<PersonalAgentTaskMetadata, string>({
	kind: "personal-agent.task",
	version: 1,
	family: true,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ request: "", mode: "chat", delivery: "steer", submittedAt: "", fileReferences: [] }),
	checkpointWhen: () => true,
});

const ProactiveTaskDocuments = defineDocFamily<ProactiveTaskRecord, string>({
	kind: "personal-agent.proactive-task",
	version: 1,
	family: true,
	scope: "session",
	initial: (id) => ({
		id,
		kind: "scheduled",
		request: "",
		mode: "chat",
		runAt: "",
		initialRunAt: "",
		timeZone: "UTC",
		state: "scheduled",
		createdAt: "",
		updatedAt: "",
		pausedUntil: "",
		conversationId: "",
		summary: "",
		failure: "",
		sources: [],
		currentOccurrenceRequestId: "",
		currentOccurrenceStartedAt: "",
		currentOccurrenceCancelled: false,
		currentOccurrenceHistorySuppressed: false,
		lastConsumedOccurrenceRequestId: "",
		currentMonitorEventKey: "",
		currentOccurrenceId: "",
		occurrenceSequence: 0,
		retryCount: 0,
		currentOccurrenceDeadlineAt: "",
		needsAttention: false,
		quietPeriodMs: 0,
		fileReferences: [],
		lastMeaningfulFingerprint: "",
		pendingNotificationSummaries: [],
		pendingNotificationOccurrenceIds: [],
		notificationDueAt: "",
		notifications: [],
	}),
	checkpointWhen: () => true,
});

const ProactiveMonitorEventDocuments = defineDocFamily<ProactiveMonitorEventRecord, string>({
	kind: "personal-agent.proactive-monitor-event",
	version: 1,
	family: true,
	scope: "session",
	initial: (key) => ({ taskId: "", key, source: "", eventId: "", contentHash: "", content: "", acceptedAt: "", state: "pending" }),
	checkpointWhen: () => true,
});

const ProactiveOccurrenceDocuments = defineDocFamily<ProactiveOccurrenceRecord, string>({
	kind: "personal-agent.proactive-occurrence",
	version: 1,
	family: true,
	scope: "session",
	initial: () => ({
		taskId: "",
		id: "",
		scheduledAt: "",
		startedAt: "",
		completedAt: "",
		state: "failed",
		conversationId: "",
		summary: "",
		sources: [],
		failure: "",
	}),
	checkpointWhen: () => true,
});

const DeletedConversationDocuments = defineDocFamily<DeletedConversationRecord, string>({
	kind: "personal-agent.deleted-conversation",
	version: 1,
	family: true,
	scope: "session",
	initial: () => ({ deleted: false }),
	checkpointWhen: () => true,
});

export type DurableTaskServiceOptions = {
	readonly storage?: Storage;
	readonly storagePath?: string;
	readonly sessionArchiveDir?: string;
	readonly capabilityPackageDir?: string;
	readonly memoryDir?: string;
	readonly generatedCloudFilesDir?: string;
	readonly pcCommandBroker?: PcCommandBroker;
	readonly capabilityApprovalBroker?: CapabilityApprovalBroker;
	readonly actionClassifier?: ActionClassifier;
	readonly promptInjectionScanner?: PromptInjectionScanner;
	readonly capabilityPackages?: readonly InstalledCapabilityPackage[];
	readonly availableCapabilityPackages?: readonly InstalledCapabilityPackage[];
	readonly capabilityPermissionRules?: Readonly<Record<string, CapabilityPermission>>;
	readonly capabilityPermissionSettings?: Readonly<Record<string, CapabilityPermission>>;
	readonly capabilityPackageStorePath?: string;
	readonly persistedCapabilityPackageIds?: ReadonlySet<string>;
	readonly disabledCapabilityPackageIds?: ReadonlySet<string>;
	readonly disabledCapabilityPackageStorePath?: string;
	readonly configuredCapabilityPackageIds?: ReadonlySet<string>;
	readonly now?: () => number;
	readonly capabilityPackageFetcher?: typeof fetch;
	readonly schedulerIntervalMs?: number;
	readonly proactiveTimeoutMs?: Partial<Record<TaskMode, number>>;
	readonly workerTaskDelegation?: WorkerTaskDelegation;
};

/** Opens the persistent pi-durable runtime and its browser task adapter. */
export async function openDurableTaskService(
	modelRuntime: ModelRuntime,
	searchConfiguration: McpSearchConfiguration | undefined,
	options: DurableTaskServiceOptions = {},
): Promise<DurableTaskService> {
	const sessionArchiveDir = resolve(options.sessionArchiveDir ?? ".personal-agent-data/sessions");
	const capabilityPackageDir = resolve(options.capabilityPackageDir ?? sessionArchiveDir);
	const memoryStore = await openMemoryStore(resolve(options.memoryDir ?? resolve(sessionArchiveDir, "..", "memory")));
	const clarificationStore = await openClarificationStore(resolve(sessionArchiveDir, "clarifications.jsonl"));
	const deletedProactiveTasks = new Map(await readDeletedProactiveTasks(sessionArchiveDir));
	const deletedProactiveTaskIds = new Set(deletedProactiveTasks.keys());
	const configuredPackages = options.capabilityPackages ?? [];
	const availablePackages = options.availableCapabilityPackages ?? [];
	const packageStorePath = resolve(capabilityPackageDir, "installed-capability-packages.json");
	const persistedCapabilityPackageIds = await readInstalledPackageIds(packageStorePath);
	const disabledCapabilityPackageStorePath = resolve(capabilityPackageDir, "disabled-capability-packages.json");
	const disabledCapabilityPackageIds = await readDisabledCapabilityPackageIds(disabledCapabilityPackageStorePath);
	const packageById = new Map([...configuredPackages, ...availablePackages].map((item) => [item.manifest.id, item]));
	for (const item of packageById.values()) {
		const validation = validateCapabilityPackageManifest(item.manifest);
		if (!validation.ok) throw new Error(`Capability package ${item.manifest.id} is invalid: ${validation.error}`);
	}
	const installedPackages = [...configuredPackages];
	for (const packageId of persistedCapabilityPackageIds) {
		const installed = packageById.get(packageId) ?? await loadImportedCapabilityPackage(importedPackageRoot(capabilityPackageDir, packageId), packageId);
		if (!installedPackages.some((item) => item.manifest.id === packageId)) installedPackages.push(installed);
	}
	const serviceOptions: DurableTaskServiceOptions = {
		...options,
		capabilityPackages: installedPackages,
		availableCapabilityPackages: availablePackages,
		capabilityPackageStorePath: packageStorePath,
		capabilityPackageDir,
		persistedCapabilityPackageIds,
		disabledCapabilityPackageIds,
		disabledCapabilityPackageStorePath,
		configuredCapabilityPackageIds: new Set(configuredPackages.map((item) => item.manifest.id)),
	};
	const sessionIndex = await openPersonalAgentSessionIndex(sessionArchiveDir, process.cwd(), deletedProactiveTaskIds);
	const registry = createRegistry();
	const projectFileWorkspace = await createProjectFileWorkspace(process.cwd());
	const projectFileTools = projectFileWorkspace.extension;
	const projectFileEnvironment = projectFileWorkspace.env;
	registry.install(projectFileTools);
	let searchExtension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined;
	if (searchConfiguration && !disabledCapabilityPackageIds.has(PUBLIC_SEARCH_PACKAGE_ID)) {
		try {
			searchExtension = await createDurableMcpPublicSearchExtension(searchConfiguration, async () => {});
		} catch {
			// Keep the cloud service available when the optional search source is temporarily offline.
		}
	}
	let taskService: DurableTaskService | undefined;
	const executionProgress = createExecutionProgressExtension(async (conversationId, requestId, step) => {
		await taskService?.recordExecutionStep(conversationId, requestId, step);
	});
	const taskBudgetExtension = createTaskBudgetExtension();
	const memoryExtension = createMemoryExtension(memoryStore, () => taskService?.recentUserStatements() ?? []);
	registry.install(memoryExtension);
	const workerDelegationExtension = options.workerTaskDelegation ? createWorkerDelegationExtension(options.workerTaskDelegation) : undefined;
	if (workerDelegationExtension) registry.install(workerDelegationExtension);
	registry.install(executionProgress.extension);
	registry.install(taskBudgetExtension);
	const clarificationExtension = createClarificationExtension({
		store: clarificationStore,
		requestId: async (api) => executionProgress.requestIdForTool(api),
		reportWaitingClarification: (api) => executionProgress.reportToolState(api, "waiting_clarification"),
	});
	registry.install(clarificationExtension);
	const requestActionClarification = createActionClarificationGate({
		store: clarificationStore,
		requestId: async (call, api) => executionProgress.requestIdForTool({ callId: call.id, conversationId: api.conversationId }),
		reportWaiting: (call, api) => executionProgress.reportToolState({ callId: call.id, conversationId: api.conversationId, now: api.now }, "waiting_clarification"),
	});
	const classifier: ActionClassifier = options.actionClassifier ?? {
		timeoutMs: ACTION_REVIEW_TIMEOUT_MS,
		async screen(input) {
			const model = modelRuntime.permissionClassifierModel;
			if (!model) throw new Error("The permission classifier model is not configured.");
			return createPiActionClassifier(modelRuntime.models, { model, policy: ACTION_POLICY, timeoutMs: ACTION_REVIEW_TIMEOUT_MS }).screen(input);
		},
		async review(input) {
			const model = modelRuntime.permissionClassifierModel;
			if (!model) throw new Error("The permission classifier model is not configured.");
			return createPiActionClassifier(modelRuntime.models, { model, policy: ACTION_POLICY, timeoutMs: ACTION_REVIEW_TIMEOUT_MS }).review(input);
		},
	};
	const promptInjectionScanner: PromptInjectionScanner = options.promptInjectionScanner ?? (async (toolOutput) => {
		const model = modelRuntime.permissionClassifierModel;
		if (!model) throw new Error("The prompt-injection scanner model is not configured.");
		return createPiPromptInjectionScanner(modelRuntime.models, model, PROMPT_INJECTION_SCAN_TIMEOUT_MS)(toolOutput);
	});
	const approvalBroker = options.capabilityApprovalBroker ?? options.pcCommandBroker;
	const securityPolicyExtension = createSecurityPolicyExtension({
		permissionMode: () => modelRuntime.configuration.permissionMode,
		classifier,
		projectFileDenyReason: projectFileWorkspace.projectFileDenyReason,
		projectFileOperationAllowed: projectFileWorkspace.canAutoAllowProjectFileCall,
		capabilityReviewContext(call) {
			if (call.name !== "invoke_capability") return undefined;
			const capabilityId = call.arguments.capabilityId;
			const operationName = call.arguments.operation;
			if (typeof capabilityId !== "string" || typeof operationName !== "string") return undefined;
			return taskService?.capabilityReviewContext(capabilityId, operationName);
		},
		isCapabilityAdapterTool(toolName) {
			return taskService?.hasCapabilityAdapterTool(toolName) ?? false;
		},
		capabilityAdapterMatches(parentCall, childToolName) {
			if (parentCall.name !== "invoke_capability") return false;
			const capabilityId = parentCall.arguments.capabilityId;
			const operationName = parentCall.arguments.operation;
			if (typeof capabilityId !== "string" || typeof operationName !== "string") return false;
			return taskService?.isCapabilityAdapterCall(capabilityId, operationName, childToolName) ?? false;
		},
		requestClarification: requestActionClarification,
		clarificationReplies: (conversationId) => clarificationStore.resolvedActionReplies(conversationId),
		reportBlocked: (call, api, reason, limitStopped, context) => executionProgress.reportToolStateForCall(
			call,
			api,
			context,
			"blocked",
			limitStopped ? "安全规则多次阻止操作，任务已停止" : `安全规则阻止操作：${reason}`,
		),
		async requestApproval(call, api, context) {
			if (!approvalBroker) return false;
			await executionProgress.reportToolState({ callId: call.id, conversationId: api.conversationId, now: api.now }, "waiting_approval");
			return approvalBroker.requestApproval({
				commandId: call.id,
				taskId: String(api.taskId),
				conversationId: String(api.conversationId),
				command: approvalCommand(call.name, call.arguments),
				createdAt: new Date(api.now()).toISOString(),
			}, context.abortSignal);
		},
	});
	const promptInjectionExtension = createPromptInjectionExtension(promptInjectionScanner);
	registry.install(securityPolicyExtension);
	registry.install(promptInjectionExtension);
	const pcCompanionExtension = options.pcCommandBroker
		? createPcCompanionExtension(options.pcCommandBroker, (api, state) => executionProgress.reportToolState(api, state), {
			permissionMode: () => modelRuntime.configuration.permissionMode,
		})
		: undefined;
	if (pcCompanionExtension) registry.install(pcCompanionExtension);
	let harness: Harness | undefined;
	try {
		const storage = options.storage ?? (options.storagePath ? await openNodeSqliteStorage(resolve(options.storagePath)) : new MemoryStorage());
		harness = await Harness.open(
			storage,
			{
				models: modelRuntime.models,
				registry,
				env: () => projectFileEnvironment,
			settings: {
				retry: { enabled: true, maxRetries: 3, baseDelayMs: 2_000 },
				progress: { partialIntervalMs: 50 },
			},
			},
			BACKGROUND_CONTEXT,
		);
		const service = new DurableTaskService(
			harness,
			storage,
			modelRuntime,
			registry,
			projectFileTools,
			searchConfiguration,
			searchExtension,
			options.pcCommandBroker,
			pcCompanionExtension,
			executionProgress,
			taskBudgetExtension,
			clarificationStore,
			clarificationExtension,
			securityPolicyExtension,
			promptInjectionExtension,
			memoryStore,
			memoryExtension,
			workerDelegationExtension,
			sessionIndex,
			deletedProactiveTaskIds,
			deletedProactiveTasks,
			serviceOptions,
		);
		taskService = service;
		await service.restoreDeletedConversations();
		await service.restoreJsonlState();
		await service.restoreProactiveTasks();
		harness.resume();
		service.startScheduler();
		return service;
	} catch (error) {
		if (harness) await harness.close(BACKGROUND_CONTEXT).catch(() => {});
		sessionIndex.close();
		throw error;
	}
}

function approvalCommand(toolName: string, arguments_: ToolHookCall["arguments"]): string {
	if (toolName === "powershell" && typeof arguments_.command === "string") {
		return typeof arguments_.cwd === "string"
			? `${arguments_.command}\nWorking directory: ${arguments_.cwd}`
			: arguments_.command;
	}
	if (toolName === "invoke_capability" && typeof arguments_.capabilityId === "string" && typeof arguments_.operation === "string")
		return `Capability ${arguments_.capabilityId}/${arguments_.operation}\nParameters: ${JSON.stringify(arguments_.parameters ?? {})}`;
	return `Tool ${toolName}\nArguments: ${JSON.stringify(arguments_)}`;
}

/** Executes and reads browser tasks through the durable conversation store. */
export class DurableTaskService {
	private readonly harness: Harness;
	private readonly storage: Storage;
	private readonly modelRuntime: ModelRuntime;
	private readonly registry: ReturnType<typeof createRegistry>;
	private readonly projectFileTools: Awaited<ReturnType<typeof createProjectFileWorkspace>>["extension"];
	private searchConfiguration: McpSearchConfiguration | undefined;
	private readonly pcCommandBroker: PcCommandBroker | undefined;
	private readonly capabilityApprovalBroker: CapabilityApprovalBroker | undefined;
	private readonly pcCompanionExtension: ReturnType<typeof createPcCompanionExtension> | undefined;
	private readonly executionProgress: ReturnType<typeof createExecutionProgressExtension>;
	private readonly taskBudgetExtension: ReturnType<typeof createTaskBudgetExtension>;
	private readonly clarificationStore: ClarificationStore;
	private readonly clarificationExtension: ReturnType<typeof createClarificationExtension>;
	private readonly securityPolicyExtension: ReturnType<typeof createSecurityPolicyExtension>;
	private readonly promptInjectionExtension: ReturnType<typeof createPromptInjectionExtension>;
	private readonly memoryStore: Awaited<ReturnType<typeof openMemoryStore>>;
	private readonly memoryExtension: ReturnType<typeof createMemoryExtension>;
	private readonly workerDelegationExtension: ReturnType<typeof createWorkerDelegationExtension> | undefined;
	private readonly generatedCloudFileExtension: ReturnType<typeof createGeneratedCloudFileExtension> | undefined;
	private capabilityExtension: ReturnType<typeof createCapabilityExtension>;
	private capabilityPackages: InstalledCapabilityPackage[];
	private availableCapabilityPackages: readonly InstalledCapabilityPackage[];
	private readonly capabilityPermissionRules: DurableTaskServiceOptions["capabilityPermissionRules"];
	private readonly capabilityPermissionSettings: DurableTaskServiceOptions["capabilityPermissionSettings"];
	private readonly capabilityPackageStorePath: string;
	private readonly persistedCapabilityPackageIds: Set<string>;
	private readonly disabledCapabilityPackageIds: Set<string>;
	private readonly disabledCapabilityPackageStorePath: string;
	private readonly configuredCapabilityPackageIds: ReadonlySet<string>;
	private readonly capabilityPackageFetcher: typeof fetch;
	private readonly pendingCapabilityPackageImports = new Map<string, PendingCapabilityPackageImport>();
	private readonly pendingCapabilityPackageUpdates = new Map<string, PendingCapabilityPackageUpdate>();
	private readonly now: () => number;
	private readonly schedulerIntervalMs: number;
	private readonly proactiveTimeoutMs: Record<TaskMode, number>;
	private readonly sessionArchiveDir: string;
	private readonly capabilityPackageDir: string;
	private readonly generatedCloudFilesDir: string | undefined;
	private readonly sessionIndex: PersonalAgentSessionIndex;
	private readonly deletedProactiveTaskIds: Set<string>;
	private readonly deletedProactiveTasks: Map<string, DeletionRecord>;
	private readonly completedConversationDeletions = new Set<string>();
	private readonly sessionArchives = new Map<string, PersonalAgentSessionArchive>();
	private readonly durableConversationIds = new Map<string, string>();
	private readonly recoveredSubmissionTimes = new Map<string, string>();
	private readonly recoveredSubmissionFileReferences = new Map<string, readonly TaskFileReference[]>();
	private readonly activeProactiveTasks = new Set<string>();
	private readonly activeProactiveSchedules = new Map<string, { readonly signature: string; readonly task: Promise<ProactiveTask> }>();
	private schedulerTimer: NodeJS.Timeout | undefined;
	private schedulerWork: Promise<void> | undefined;
	private readonly activeRequests = new Map<string, { readonly signature: string; readonly task: Promise<ResearchTask> }>();
	private searchExtension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined;
	private searchExtensionPromise: Promise<void> | undefined;
	private searchConfigurationGeneration = 0;
	private searchRetryTimer: NodeJS.Timeout | undefined;
	private readonly commitObservation: ReturnType<Harness["observeCommits"]>;

	constructor(
		harness: Harness,
		storage: Storage,
		modelRuntime: ModelRuntime,
		registry: ReturnType<typeof createRegistry>,
		projectFileTools: Awaited<ReturnType<typeof createProjectFileWorkspace>>["extension"],
		searchConfiguration: McpSearchConfiguration | undefined,
		searchExtension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined,
		pcCommandBroker: PcCommandBroker | undefined,
		pcCompanionExtension: ReturnType<typeof createPcCompanionExtension> | undefined,
		executionProgress: ReturnType<typeof createExecutionProgressExtension>,
		taskBudgetExtension: ReturnType<typeof createTaskBudgetExtension>,
		clarificationStore: ClarificationStore,
		clarificationExtension: ReturnType<typeof createClarificationExtension>,
		securityPolicyExtension: ReturnType<typeof createSecurityPolicyExtension>,
		promptInjectionExtension: ReturnType<typeof createPromptInjectionExtension>,
		memoryStore: Awaited<ReturnType<typeof openMemoryStore>>,
		memoryExtension: ReturnType<typeof createMemoryExtension>,
		workerDelegationExtension: ReturnType<typeof createWorkerDelegationExtension> | undefined,
		sessionIndex: PersonalAgentSessionIndex,
		deletedProactiveTaskIds: Set<string>,
		deletedProactiveTasks: Map<string, DeletionRecord>,
		options: DurableTaskServiceOptions,
	) {
		this.harness = harness;
		this.storage = storage;
		this.modelRuntime = modelRuntime;
		this.registry = registry;
		this.projectFileTools = projectFileTools;
		this.searchConfiguration = searchConfiguration;
		this.pcCommandBroker = pcCommandBroker;
		this.capabilityApprovalBroker = options.capabilityApprovalBroker ?? pcCommandBroker;
		this.pcCompanionExtension = pcCompanionExtension;
		this.executionProgress = executionProgress;
		this.taskBudgetExtension = taskBudgetExtension;
		this.clarificationStore = clarificationStore;
		this.clarificationExtension = clarificationExtension;
		this.securityPolicyExtension = securityPolicyExtension;
		this.promptInjectionExtension = promptInjectionExtension;
		this.memoryStore = memoryStore;
		this.memoryExtension = memoryExtension;
		this.workerDelegationExtension = workerDelegationExtension;
		this.now = options.now ?? Date.now;
		this.schedulerIntervalMs = options.schedulerIntervalMs ?? 1_000;
		this.proactiveTimeoutMs = { chat: options.proactiveTimeoutMs?.chat ?? 120_000, research: options.proactiveTimeoutMs?.research ?? 300_000 };
		this.sessionArchiveDir = resolve(options.sessionArchiveDir ?? ".personal-agent-data/sessions");
		this.capabilityPackageDir = resolve(options.capabilityPackageDir ?? this.sessionArchiveDir);
		this.generatedCloudFilesDir = options.generatedCloudFilesDir ? resolve(options.generatedCloudFilesDir) : undefined;
		this.generatedCloudFileExtension = this.generatedCloudFilesDir
			? createGeneratedCloudFileExtension(this.generatedCloudFilesDir, (registration) => this.recordGeneratedCloudFile(registration))
			: undefined;
		if (this.generatedCloudFileExtension) this.registry.install(this.generatedCloudFileExtension);
		this.searchExtension = searchExtension;
		this.disabledCapabilityPackageIds = new Set(options.disabledCapabilityPackageIds ?? []);
		this.disabledCapabilityPackageStorePath = options.disabledCapabilityPackageStorePath ?? resolve(this.sessionArchiveDir, "disabled-capability-packages.json");
		this.capabilityPackages = [
			...(options.capabilityPackages ?? []),
			...(this.disabledCapabilityPackageIds.has(PUBLIC_SEARCH_PACKAGE_ID) ? [] : [publicSearchCapabilityPackage(searchExtension)]),
		];
		this.availableCapabilityPackages = [
			...(options.availableCapabilityPackages ?? []),
			...(this.disabledCapabilityPackageIds.has(PUBLIC_SEARCH_PACKAGE_ID) ? [publicSearchCapabilityPackage(undefined)] : []),
		];
		this.capabilityPermissionRules = options.capabilityPermissionRules;
		this.capabilityPermissionSettings = options.capabilityPermissionSettings;
		this.capabilityPackageStorePath = options.capabilityPackageStorePath ?? resolve(this.sessionArchiveDir, "installed-capability-packages.json");
		this.persistedCapabilityPackageIds = new Set(options.persistedCapabilityPackageIds ?? []);
		this.configuredCapabilityPackageIds = options.configuredCapabilityPackageIds ?? new Set();
		this.capabilityPackageFetcher = options.capabilityPackageFetcher ?? fetch;
		this.capabilityExtension = this.createCapabilityExtension();
		this.refreshCapabilityExtensions();
		this.sessionIndex = sessionIndex;
		this.deletedProactiveTaskIds = deletedProactiveTaskIds;
		this.deletedProactiveTasks = deletedProactiveTasks;
		if (searchConfiguration && !searchExtension && !this.disabledCapabilityPackageIds.has(PUBLIC_SEARCH_PACKAGE_ID)) {
			this.searchRetryTimer = setInterval(() => {
				void this.ensureSearchExtension().catch(() => {});
			}, 30_000);
			this.searchRetryTimer.unref();
		}
		this.commitObservation = this.harness.observeCommits({
			advance: (publication) => {
				try {
					this.archiveCommit(publication);
				} catch (error) {
					console.error("Personal agent JSONL commit archival failed:", error);
				}
			},
			end: () => {},
		});
	}

	/** Starts proactive scheduling after session indexing and task recovery have completed. */
	startScheduler(): void {
		this.schedulerTimer = setInterval(() => {
			if (this.schedulerWork) return;
			this.schedulerWork = this.archiveTaskUpdates()
				.then(() => this.processProactiveTasks())
				.catch((error: unknown) => console.error("Personal agent background scheduler failed:", error))
				.finally(() => {
					this.schedulerWork = undefined;
				});
		}, this.schedulerIntervalMs);
		this.schedulerTimer.unref();
	}

	/** Persists a one-time task definition before acknowledging it and returns its current state. */
	async schedule(
		request: string,
		mode: TaskMode,
		requestId: string,
		runAt: string,
		cadence?: ProactiveCadence,
		timeZone = "UTC",
		quietPeriodMs = 0,
		fileReferences?: readonly TaskFileReference[],
	): Promise<ProactiveTask> {
		const signature = JSON.stringify([request, mode, runAt, cadence ?? null, timeZone, quietPeriodMs, fileReferences ?? []]);
		const active = this.activeProactiveSchedules.get(requestId);
		if (active) {
			if (active.signature !== signature) throw new Error("This request id already belongs to a different proactive task.");
			return active.task;
		}
		const task = this.createProactiveTask(request, mode, requestId, runAt, cadence, timeZone, quietPeriodMs, fileReferences);
		this.activeProactiveSchedules.set(requestId, { signature, task });
		try {
			return await task;
		} finally {
			this.activeProactiveSchedules.delete(requestId);
		}
	}

	/** Creates a durable continuous monitoring task that waits for source events. */
	async createMonitoring(request: string, mode: TaskMode, requestId: string, quietPeriodMs = 0, fileReferences?: readonly TaskFileReference[]): Promise<ProactiveTask> {
		const signature = JSON.stringify([request, mode, "monitoring", quietPeriodMs, fileReferences ?? []]);
		const active = this.activeProactiveSchedules.get(requestId);
		if (active) {
			if (active.signature !== signature) throw new Error("This request id already belongs to a different proactive task.");
			return active.task;
		}
		const task = this.createProactiveMonitoring(request, mode, requestId, quietPeriodMs, fileReferences);
		this.activeProactiveSchedules.set(requestId, { signature, task });
		try {
			return await task;
		} finally {
			this.activeProactiveSchedules.delete(requestId);
		}
	}

	/** Persists one source event before acknowledging it and deduplicates exact content repeats. */
	async acceptMonitorEvent(taskId: string, source: string, eventId: string, content: string): Promise<"accepted" | "duplicate"> {
		const task = await this.readProactiveTask(taskId);
		if (!task) throw new Error("Proactive task not found.");
		if (task.kind !== "monitoring") throw new Error("This task is not a monitoring task.");
		if (task.state === "deleted" || task.state === "cancelled") throw new Error("This monitoring task is not active.");
		if (task.state === "paused") throw new Error("This monitoring task is paused.");
		const contentHash = createHash("sha256").update(content).digest("hex");
		const key = monitorEventKey(taskId, source, eventId, contentHash);
		if (await this.readMonitorEvent(key)) return "duplicate";
		const event: ProactiveMonitorEventRecord = {
			taskId,
			key,
			source,
			eventId,
			contentHash,
			content,
			acceptedAt: new Date(this.now()).toISOString(),
			state: "pending",
		};
		this.archiveProactiveRecord(task.conversationId, task.id, "monitor-event", event.key, event, event.acceptedAt);
		await this.harness.commit(async (tx) => {
			const document = await tx.doc(ProactiveMonitorEventDocuments, key, key);
			Object.assign(document, event);
		}, BACKGROUND_CONTEXT);
		void this.processProactiveTasks();
		return "accepted";
	}

	private async createProactiveTask(
		request: string,
		mode: TaskMode,
		requestId: string,
		runAt: string,
		cadence: ProactiveCadence | undefined,
		timeZone: string,
		quietPeriodMs: number,
		fileReferences: readonly TaskFileReference[] | undefined,
	): Promise<ProactiveTask> {
		if (this.deletedProactiveTaskIds.has(requestId)) throw new Error("This proactive task was deleted and cannot be restored.");
		const existing = await this.readProactiveTask(requestId);
		if (existing) {
			if (
				existing.request !== request ||
				existing.mode !== mode ||
				(existing.initialRunAt || existing.runAt) !== runAt ||
				JSON.stringify(existing.cadence ?? null) !== JSON.stringify(cadence ?? null) ||
				existing.timeZone !== timeZone ||
				(existing.quietPeriodMs ?? 0) !== quietPeriodMs ||
				JSON.stringify(existing.fileReferences ?? []) !== JSON.stringify(fileReferences ?? [])
			)
				throw new Error("This request id already belongs to a different proactive task.");
			return existing;
		}
		if (await this.findRequest(requestId))
			throw new Error("This request id already belongs to a different task.");
		await this.ensureSearchExtension().catch(() => {});
		const conversation = await this.getOrCreateConversation(undefined);
		await this.resetActiveCapabilityContext(String(conversation.id));
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
				extensions: [
					...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
					this.projectFileTools,
					this.clarificationExtension,
					this.securityPolicyExtension,
					this.promptInjectionExtension,
					...this.capabilityAdapterExtensions(),
					this.capabilityExtension,
					this.memoryExtension,
					...(this.workerDelegationExtension ? [this.workerDelegationExtension] : []),
				],
				instructions: instructionsFor(false, this.hasCapabilityAdapterTool("public_web_search")),
			},
			BACKGROUND_CONTEXT,
		);
		const timestamp = new Date(this.now()).toISOString();
		const scheduled: ProactiveTaskRecord = {
			id: requestId,
			kind: "scheduled",
			request,
			mode,
			runAt,
			initialRunAt: runAt,
			...(cadence ? { cadence } : {}),
			timeZone,
			state: "scheduled",
			createdAt: timestamp,
			updatedAt: timestamp,
			pausedUntil: "",
			conversationId: this.publicConversationId(String(conversation.id)),
			summary: "",
			failure: "",
			sources: [],
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			lastConsumedOccurrenceRequestId: "",
			currentMonitorEventKey: "",
			currentOccurrenceId: "",
			occurrenceSequence: 0,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			needsAttention: false,
			quietPeriodMs,
			fileReferences: [...(fileReferences ?? [])],
			lastMeaningfulFingerprint: "",
			pendingNotificationSummaries: [],
			pendingNotificationOccurrenceIds: [],
			notificationDueAt: "",
			notifications: [],
		};
		await this.writeProactiveTask(scheduled);
		if (Date.parse(runAt) <= this.now()) void this.processProactiveTasks();
		return publicProactiveTask(scheduled);
	}

	private async createProactiveMonitoring(request: string, mode: TaskMode, requestId: string, quietPeriodMs: number, fileReferences: readonly TaskFileReference[] | undefined): Promise<ProactiveTask> {
		if (this.deletedProactiveTaskIds.has(requestId)) throw new Error("This proactive task was deleted and cannot be restored.");
		const existing = await this.readProactiveTask(requestId);
		if (existing) {
			if (existing.request !== request || existing.mode !== mode || existing.kind !== "monitoring" || (existing.quietPeriodMs ?? 0) !== quietPeriodMs || JSON.stringify(existing.fileReferences ?? []) !== JSON.stringify(fileReferences ?? []))
				throw new Error("This request id already belongs to a different proactive task.");
			return publicProactiveTask(existing);
		}
		if (await this.findRequest(requestId)) throw new Error("This request id already belongs to a different task.");
		await this.ensureSearchExtension().catch(() => {});
		const conversation = await this.getOrCreateConversation(undefined);
		await this.resetActiveCapabilityContext(String(conversation.id));
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
				extensions: [
					...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
					this.projectFileTools,
					this.clarificationExtension,
					this.securityPolicyExtension,
					this.promptInjectionExtension,
					...this.capabilityAdapterExtensions(),
					this.capabilityExtension,
					this.memoryExtension,
					...(this.workerDelegationExtension ? [this.workerDelegationExtension] : []),
				],
				instructions: instructionsFor(false, this.hasCapabilityAdapterTool("public_web_search")),
			},
			BACKGROUND_CONTEXT,
		);
		const timestamp = new Date(this.now()).toISOString();
		const monitoring: ProactiveTaskRecord = {
			id: requestId,
			kind: "monitoring",
			request,
			mode,
			runAt: "",
			initialRunAt: "",
			timeZone: "UTC",
			state: "scheduled",
			createdAt: timestamp,
			updatedAt: timestamp,
			pausedUntil: "",
			conversationId: this.publicConversationId(String(conversation.id)),
			summary: "",
			failure: "",
			sources: [],
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			lastConsumedOccurrenceRequestId: "",
			currentMonitorEventKey: "",
			currentOccurrenceId: "",
			occurrenceSequence: 0,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			needsAttention: false,
			quietPeriodMs,
			fileReferences: [...(fileReferences ?? [])],
			lastMeaningfulFingerprint: "",
			pendingNotificationSummaries: [],
			pendingNotificationOccurrenceIds: [],
			notificationDueAt: "",
			notifications: [],
		};
		await this.writeProactiveTask(monitoring);
		return publicProactiveTask(monitoring);
	}

	/** Returns one durable proactive task by its request id. */
	getProactiveTask(id: string): Promise<ProactiveTask | undefined> {
		return this.readProactiveTask(id).then((task) => task && publicProactiveTask(task));
	}

	/** Returns append-only execution outcomes for one proactive task in completion order. */
	async listProactiveTaskHistory(id: string): Promise<readonly ProactiveOccurrence[]> {
		if (this.deletedProactiveTaskIds.has(id)) return [];
		if (!(await this.readProactiveTask(id))) return [];
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-occurrence" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readProactiveOccurrence(record.key)] : []));
		return values
			.filter((value): value is ProactiveOccurrenceRecord => value !== undefined && value.taskId === id)
			.sort((left, right) => left.completedAt.localeCompare(right.completedAt))
			.map(publicProactiveOccurrence);
	}

	/** Lists successful proactive executions across tasks, newest first. */
	async listProactiveHistory(): Promise<readonly ProactiveTaskHistoryEntry[]> {
		const tasks = await this.readProactiveTasks();
		const tasksById = new Map(tasks.map((task) => [task.id, task]));
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-occurrence" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const occurrences = await Promise.all(records.flatMap((record) => record.key ? [this.readProactiveOccurrence(record.key)] : []));
		return occurrences
			.filter((occurrence): occurrence is ProactiveOccurrenceRecord => occurrence !== undefined && occurrence.state === "succeeded" && tasksById.has(occurrence.taskId))
			.map((occurrence) => ({
				taskId: occurrence.taskId,
				task: publicProactiveTask(tasksById.get(occurrence.taskId)!),
				occurrence: publicProactiveOccurrence(occurrence),
			}))
			.sort((left, right) => right.occurrence.completedAt.localeCompare(left.occurrence.completedAt));
	}

	/** Replaces an inactive task's saved settings and immediately applies its next schedule. */
	async updateProactiveTask(id: string, input: UpdateProactiveTaskRequest): Promise<ProactiveTask | undefined> {
		const task = await this.readProactiveTask(id);
		if (!task || task.state === "deleted") return undefined;
		if (this.activeProactiveTasks.has(id) || task.currentOccurrenceRequestId || task.currentOccurrenceStartedAt || task.state === "queued" || task.state === "running")
			throw new Error("This task is currently running. Wait for the current execution to finish before editing it.");
		if (task.kind === "monitoring") {
			const updated = {
				...task,
				request: input.request.trim(),
				quietPeriodMs: input.quietPeriodMs ?? task.quietPeriodMs,
				state: task.state === "succeeded" || task.state === "failed" || task.state === "cancelled" ? "scheduled" as const : task.state,
				needsAttention: false,
				failure: "",
				updatedAt: new Date(this.now()).toISOString(),
			};
			await this.writeProactiveTask(updated);
			return publicProactiveTask(updated);
		}
		if (!input.runAt) throw new Error("A scheduled task needs an execution time.");
		const cadence = input.cadence === null ? undefined : input.cadence ?? task.cadence;
		const runAt = input.runAt;
		const updated: ProactiveTaskRecord = {
			...task,
			request: input.request.trim(),
			runAt,
			initialRunAt: runAt,
			...(cadence ? { cadence } : { cadence: undefined }),
			timeZone: input.timeZone ?? task.timeZone,
			state: task.state === "paused" ? "paused" : "scheduled",
			pausedUntil: task.state === "paused" ? task.pausedUntil : "",
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			currentOccurrenceId: "",
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			lastConsumedOccurrenceRequestId: "",
			occurrenceSequence: task.occurrenceSequence + 1,
			retryCount: 0,
			needsAttention: false,
			failure: "",
			quietPeriodMs: input.quietPeriodMs ?? task.quietPeriodMs,
			updatedAt: new Date(this.now()).toISOString(),
		};
		await this.writeProactiveTask(updated);
		if (updated.state === "scheduled" && Date.parse(updated.runAt) <= this.now()) void this.processProactiveTasks();
		return publicProactiveTask(updated);
	}

	/** Lists the durable proactive task definitions in creation order. */
	async listProactiveTasks(): Promise<readonly ProactiveTask[]> {
		const records = await this.readProactiveTasks();
		return records.sort((left, right) => left.createdAt.localeCompare(right.createdAt)).map(publicProactiveTask);
	}

	/** Pauses a proactive task, optionally until the supplied ISO time. */
	async pauseProactiveTask(id: string, resumeAt?: string): Promise<ProactiveTask | undefined> {
		const task = await this.readProactiveTask(id);
		if (!task) return undefined;
		if (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled" || task.state === "deleted") return publicProactiveTask(task);
		const updated = { ...task, state: "paused" as const, pausedUntil: resumeAt ?? "", updatedAt: new Date(this.now()).toISOString() };
		await this.writeProactiveTask(updated);
		return publicProactiveTask(updated);
	}

	/** Resumes a paused proactive task and skips recurrence times that have passed. */
	async resumeProactiveTask(id: string): Promise<ProactiveTask | undefined> {
		const task = await this.readProactiveTask(id);
		if (!task) return undefined;
		if (task.state !== "paused") return publicProactiveTask(task);
		const retryFailedOneTime = task.kind === "scheduled" && !task.cadence && task.needsAttention;
		const runAt = retryFailedOneTime
			? new Date(this.now()).toISOString()
			: task.cadence && Date.parse(task.runAt) <= this.now() ? nextFutureOccurrence(task, this.now()) : task.runAt;
		const updated = {
			...task,
			state: "scheduled" as const,
			runAt,
			pausedUntil: "",
			...(retryFailedOneTime ? { occurrenceSequence: (task.occurrenceSequence ?? 0) + 1 } : {}),
			...(task.needsAttention ? { needsAttention: false } : {}),
			updatedAt: new Date(this.now()).toISOString(),
		};
		await this.writeProactiveTask(updated);
		return publicProactiveTask(updated);
	}

	/** Cancels the current or next occurrence of a proactive task. */
	async cancelProactiveOccurrence(id: string): Promise<ProactiveTask | undefined> {
		let task = await this.readProactiveTask(id);
		if (!task) return undefined;
		if (task.kind === "monitoring") return undefined;
		if (task.state === "succeeded" || task.state === "failed" || task.state === "cancelled" || task.state === "deleted") return publicProactiveTask(task);
		if (task.currentOccurrenceRequestId && this.activeProactiveTasks.has(task.id)) {
			const occurrenceRequestId = task.currentOccurrenceRequestId;
			while (this.activeProactiveTasks.has(task.id)) await new Promise((resolve) => setTimeout(resolve, 5));
			task = await this.readProactiveTask(id);
			if (!task) return undefined;
			if (task.currentOccurrenceRequestId !== occurrenceRequestId) return publicProactiveTask(task);
		}
		if (task.currentOccurrenceRequestId) {
			const current = await this.findRequest(task.currentOccurrenceRequestId);
			if (current?.task.state === "succeeded" || current?.task.state === "failed") return publicProactiveTask(task);
			if (task.currentOccurrenceStartedAt || current?.task.state === "running") {
				const conversation = await this.conversation(task.conversationId);
				if (conversation) await this.abortConversation(conversation);
				const updated = { ...task, currentOccurrenceCancelled: true, updatedAt: new Date(this.now()).toISOString() };
				await this.writeProactiveTask(updated);
				return publicProactiveTask(updated);
			}
			if (current) {
				const conversation = await this.conversation(task.conversationId);
				if (conversation) await this.abortConversation(conversation);
				const updated = { ...task, currentOccurrenceHistorySuppressed: true, updatedAt: new Date(this.now()).toISOString() };
				await this.writeProactiveTask(updated);
				return publicProactiveTask(updated);
			}
			const updated = {
				...task,
				currentOccurrenceRequestId: "",
				currentOccurrenceStartedAt: "",
				currentOccurrenceDeadlineAt: "",
				currentOccurrenceId: "",
				currentOccurrenceHistorySuppressed: false,
				lastConsumedOccurrenceRequestId: task.currentOccurrenceRequestId,
				runAt: task.cadence ? nextFutureOccurrence(task, this.now()) : task.runAt,
				state: task.state === "paused" ? "paused" as const : task.cadence ? "scheduled" as const : "cancelled" as const,
				updatedAt: new Date(this.now()).toISOString(),
			};
			await this.writeProactiveTask(updated);
			return publicProactiveTask(updated);
		}
		const updated = { ...task, lastConsumedOccurrenceRequestId: occurrenceRequestIdFor(task), state: task.cadence ? "scheduled" as const : "cancelled" as const, updatedAt: new Date(this.now()).toISOString() };
		if (task.cadence) updated.runAt = nextOccurrenceAt(task.runAt, task.cadence, task.timeZone);
		await this.writeProactiveTask(updated);
		return publicProactiveTask(updated);
	}

	/** Deletes the task definition, execution data, and dedicated session archive. */
	async deleteProactiveTask(id: string): Promise<ProactiveTask | undefined> {
		const task = await this.readStoredProactiveTask(id);
		if (!task) return undefined;
		if (this.activeProactiveTasks.has(id) || task.currentOccurrenceStartedAt) {
			const conversation = await this.conversation(task.conversationId);
			if (conversation) await this.abortConversation(conversation);
		}
		while (this.activeProactiveTasks.has(id)) await new Promise((resolve) => setTimeout(resolve, 5));
		const latest = await this.readStoredProactiveTask(id);
		if (!latest) return undefined;
		const deletedAt = new Date(this.now()).toISOString();
		const deletion = { taskId: id, conversationId: latest.conversationId, deletedAt };
		await recordDeletedProactiveTask(this.sessionArchiveDir, deletion);
		this.deletedProactiveTasks.set(id, deletion);
		this.deletedProactiveTaskIds.add(id);
		await this.purgeProactiveTaskData(latest);
		return publicProactiveTask({ ...latest, state: "deleted", updatedAt: deletedAt });
	}

	/** Retries Durable deletions before restoring visible session state. */
	async restoreDeletedConversations(): Promise<void> {
		const markers = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.deleted-conversation" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const durableConversationIds = new Set((await this.scanConversations()).map((record) => String(record.id)));
		for (const record of markers) {
			if (!record.key) continue;
			const marker = await this.harness.snapshot(DeletedConversationDocuments, record.key, BACKGROUND_CONTEXT);
			if (marker?.deleted !== true) continue;
			if (durableConversationIds.has(record.key)) this.durableConversationIds.set(record.key, record.key);
			if (await this.deleteConversation(record.key)) continue;
			this.sessionIndex.removeConversation(record.key);
			this.completedConversationDeletions.add(record.key);
		}
	}

	/** Rebuilds disposable execution state and resumes unfinished work from indexed JSONL archives. */
	async restoreJsonlState(): Promise<void> {
		const archives = this.sessionIndex.list().flatMap((session) => {
			const path = this.sessionIndex.sessionPath(session.conversationId);
			if (!path) return [];
			const archive = openPersonalAgentSessionArchiveAtPath(path, process.cwd(), this.sessionArchiveDir);
			return archive ? [{ conversationId: session.conversationId, events: archive.events(), modelMessages: archive.modelMessages() }] : [];
		});
		const existingConversationIds = new Set((await this.scanConversations()).map((record) => String(record.id)));
		for (const archive of archives) {
			if (existingConversationIds.has(archive.conversationId)) this.durableConversationIds.set(archive.conversationId, archive.conversationId);
		}
		const proactiveTasks = new Map<string, ProactiveTaskRecord>();
		const monitorEvents = new Map<string, ProactiveMonitorEventRecord>();
		const occurrences = new Map<string, ProactiveOccurrenceRecord>();
		const accepted = new Map<string, Extract<PersonalAgentSessionEvent, { type: "submission.accepted" }>>();
		const states = new Map<string, Extract<PersonalAgentSessionEvent, { type: "submission.state" }>>();
		const checkpoints = new Map<string, SubmissionCheckpoint>();
		for (const archive of archives) {
			for (const event of archive.events) {
				if (event.type === "submission.accepted") accepted.set(`${archive.conversationId}:${event.requestId}`, event);
				else if (event.type === "submission.state") states.set(`${archive.conversationId}:${event.requestId}`, event);
				else if (event.type === "task.checkpoint") {
					const checkpoint = submissionCheckpoint(event);
					if (checkpoint) checkpoints.set(`${archive.conversationId}:${event.taskId}`, checkpoint);
				}
				else if (event.type === "proactive.record") {
					if (event.recordType === "task") {
						const task = proactiveTaskRecord(event.record);
					if (task) proactiveTasks.set(task.id, task);
					} else if (event.recordType === "monitor-event") {
						const monitorEvent = proactiveMonitorEventRecord(event.record);
						if (monitorEvent) monitorEvents.set(monitorEvent.key, monitorEvent);
					} else {
						const occurrence = proactiveOccurrenceRecord(event.record);
						if (occurrence) occurrences.set(occurrence.id, occurrence);
					}
				} else if (event.type === "migration.document") {
					if (event.documentKind === "personal-agent.proactive-task") {
						const task = proactiveTaskRecord(event.document);
						if (task) proactiveTasks.set(task.id, task);
					} else if (event.documentKind === "personal-agent.proactive-occurrence") {
						const occurrence = proactiveOccurrenceRecord(event.document);
						if (occurrence) occurrences.set(occurrence.id, occurrence);
					} else {
						const monitorEvent = proactiveMonitorEventRecord(event.document);
						if (monitorEvent) monitorEvents.set(monitorEvent.key, monitorEvent);
					}
				}
			}
		}

		const submissionsToResume = [...accepted].filter(([key]) => {
			const state = checkpoints.get(key)?.state ?? states.get(key)?.state;
			return state !== "succeeded" && state !== "failed";
		});
		for (const [, submission] of submissionsToResume) {
			this.recoveredSubmissionTimes.set(submission.requestId, submission.submittedAt);
			if (submission.fileReferences) this.recoveredSubmissionFileReferences.set(submission.requestId, submission.fileReferences);
		}
		const activeProactiveTasks = [...proactiveTasks.values()].filter((task) =>
			!this.deletedProactiveTaskIds.has(task.id) && task.state !== "succeeded" && task.state !== "failed" && task.state !== "cancelled" && task.state !== "deleted",
		);
		const conversationIds = new Set(archives.map((archive) => archive.conversationId));
		for (const [key] of submissionsToResume) conversationIds.add(key.slice(0, key.indexOf(":")));
		for (const task of activeProactiveTasks) conversationIds.add(task.conversationId);
		for (const conversationId of conversationIds) await this.ensureExecutionConversation(conversationId);

		await this.harness.commit(async (tx) => {
			for (const task of proactiveTasks.values()) {
				if (this.deletedProactiveTaskIds.has(task.id)) continue;
				const document = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
				Object.assign(document, task);
			}
			for (const event of monitorEvents.values()) {
				if (this.deletedProactiveTaskIds.has(event.taskId)) continue;
				const document = await tx.doc(ProactiveMonitorEventDocuments, event.key, event.key);
				Object.assign(document, event);
			}
			for (const occurrence of occurrences.values()) {
				if (this.deletedProactiveTaskIds.has(occurrence.taskId)) continue;
				const document = await tx.doc(ProactiveOccurrenceDocuments, occurrence.id, occurrence.id);
				Object.assign(document, occurrence);
			}
		}, BACKGROUND_CONTEXT);

		for (const [key, submission] of submissionsToResume) {
			const separator = key.indexOf(":");
			const conversationId = key.slice(0, separator);
			if (await this.findRequest(submission.requestId)) continue;
			const checkpoint = checkpoints.get(key);
			const checkpointEntry = checkpoint?.entry;
			const archive = archives.find((candidate) => candidate.conversationId === conversationId);
			if (checkpoint?.state === "running" && checkpointEntry !== undefined && archive?.modelMessages.length) {
				await this.resumeSubmissionFromCheckpoint(submission, conversationId, { ...checkpoint, entry: checkpointEntry }, archive.modelMessages);
			} else {
				await this.create(submission.request, submission.mode, submission.requestId, conversationId, submission.fileReferences);
			}
		}
	}

	private async resumeSubmissionFromCheckpoint(
		submission: Extract<PersonalAgentSessionEvent, { type: "submission.accepted" }>,
		conversationId: string,
		checkpoint: SubmissionCheckpoint & { readonly entry: number },
		modelMessages: readonly Message[],
	): Promise<void> {
		await this.ensureSearchExtension().catch(() => {});
		const conversation = await this.getOrCreateConversation(conversationId);
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
				extensions: [
					...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
					this.projectFileTools,
					...(this.generatedCloudFileExtension ? [this.generatedCloudFileExtension] : []),
					this.executionProgress.extension,
					this.taskBudgetExtension,
					this.clarificationExtension,
					this.securityPolicyExtension,
					this.promptInjectionExtension,
					...this.capabilityAdapterExtensions(),
					this.capabilityExtension,
					this.memoryExtension,
					...(this.workerDelegationExtension ? [this.workerDelegationExtension] : []),
				],
				instructions: instructionsFor(false, this.hasCapabilityAdapterTool("public_web_search")),
			},
			BACKGROUND_CONTEXT,
		);
		const archive = this.sessionArchive(conversationId);
		await this.archiveAcceptedSubmission(conversationId, submission.requestId, submission.request, submission.mode, submission.submittedAt, submission.fileReferences);
		const continuation = `Continue the interrupted task from checkpoint entry ${checkpoint.entry}. Use the saved conversation context and latest tool results. Do not repeat completed steps or repeat tool actions whose result is already present.`;
		await conversation.commit(async (tx) => {
			const metadata = await tx.doc(PersonalAgentTaskMetadata, conversation.id, submission.requestId, submission.requestId);
			metadata.request = submission.request;
			metadata.mode = submission.mode;
			metadata.submittedAt = submission.submittedAt;
			metadata.fileReferences = [...(submission.fileReferences ?? [])];
			await tx.appendEntry(conversation.id, {
				kind: "personal-agent.recovered-context",
				head: "self",
				model: [...modelMessages],
				data: { requestId: submission.requestId, checkpointEntry: checkpoint.entry },
			});
		}, BACKGROUND_CONTEXT);
		await conversation.submit({
			type: "input",
			content: continuation,
			requestId: submission.requestId,
			whenBusy: "reject",
			entry: { kind: USER_ENTRY_KIND, data: { mode: submission.mode, submittedAt: submission.submittedAt, requestId: submission.requestId, request: submission.request } },
		}, BACKGROUND_CONTEXT);
		this.sessionIndex.upsert(archive.snapshot());
	}

	/** Restores persisted due and future proactive tasks before the service starts accepting requests. */
	async restoreProactiveTasks(): Promise<void> {
		for (const [taskId, deletion] of this.deletedProactiveTasks) {
			const task = await this.readStoredProactiveTask(taskId);
			const archivePath = this.sessionIndex.sessionPath(deletion.conversationId);
			const archive = archivePath ? openPersonalAgentSessionArchiveAtPath(archivePath, process.cwd(), this.sessionArchiveDir) : undefined;
			await this.purgeProactiveTaskDataById(taskId, deletion.conversationId, archive, task);
		}
		await this.processProactiveTasks();
	}

	/** Accepts an input once and returns its durable submission as a browser task. */
	async create(
		request: string,
		mode: TaskMode,
		requestId: string,
		requestedConversationId?: string,
		fileReferences?: readonly TaskFileReference[],
		delivery: TaskMessageDelivery = "steer",
	): Promise<ResearchTask> {
		const recoveredFileReferences = fileReferences ?? this.recoveredSubmissionFileReferences.get(requestId);
		const signature = JSON.stringify([request, mode, requestedConversationId ?? null, recoveredFileReferences ?? [], delivery]);
		const active = this.activeRequests.get(requestId);
		if (active) {
			if (active.signature !== signature) throw new Error("This request id already belongs to a different message.");
			return active.task;
		}
		const task = this.createTask(request, mode, requestId, requestedConversationId, recoveredFileReferences, delivery);
		this.activeRequests.set(requestId, { signature, task });
		try {
			return await task;
		} finally {
			this.activeRequests.delete(requestId);
		}
	}

	private async createTask(
		request: string,
		mode: TaskMode,
		requestId: string,
		requestedConversationId: string | undefined,
		fileReferences: readonly TaskFileReference[] | undefined,
		delivery: TaskMessageDelivery,
	): Promise<ResearchTask> {
		const duplicate = await this.findRequest(requestId);
		if (duplicate) {
			const task = duplicate.task;
			if (
				task?.request === request &&
				task.mode === mode &&
				(duplicate.delivery ?? "steer") === delivery &&
				(requestedConversationId === undefined || task.conversationId === requestedConversationId) &&
				JSON.stringify(task.fileReferences ?? []) === JSON.stringify(fileReferences ?? [])
			) {
				await this.archiveAcceptedTask(task);
				return task;
			}
			throw new Error("This request id already belongs to a different message.");
		}
		await this.ensureSearchExtension().catch(() => {});
		const conversation = await this.getOrCreateConversation(requestedConversationId);
		const conversationId = this.publicConversationId(String(conversation.id));
		const archive = this.sessionArchive(conversationId);
		await this.resetActiveCapabilityContext(conversationId);
		const generateTitle = archive.title() === undefined && !archive.events().some((event) => event.type === "submission.accepted");
		await conversation.configure(
			{
				model: { provider: this.modelRuntime.model.provider, modelId: this.modelRuntime.model.id },
				extensions: [
					...(this.pcCompanionExtension ? [this.pcCompanionExtension] : []),
					this.projectFileTools,
					...(this.generatedCloudFileExtension ? [this.generatedCloudFileExtension] : []),
					this.executionProgress.extension,
					this.taskBudgetExtension,
					this.clarificationExtension,
					this.securityPolicyExtension,
					this.promptInjectionExtension,
					...this.capabilityAdapterExtensions(),
					this.capabilityExtension,
					this.memoryExtension,
					...(this.workerDelegationExtension ? [this.workerDelegationExtension] : []),
				],
				instructions: instructionsFor(generateTitle, this.hasCapabilityAdapterTool("public_web_search")),
			},
			BACKGROUND_CONTEXT,
		);
		const submittedAt = this.recoveredSubmissionTimes.get(requestId) ?? new Date(this.now()).toISOString();
		await this.archiveAcceptedSubmission(conversationId, requestId, request, mode, submittedAt, fileReferences);
		const titleWatch = generateTitle ? await conversation.watch(BACKGROUND_CONTEXT) : undefined;
		let titleStored = false;
		if (titleWatch) {
			titleWatch.start(async (call) => {
				if (titleStored || call.kind !== "value") return;
				const title = conversationTitleFromView(call.value);
				if (title === undefined) return;
				titleStored = await this.storeAutomaticConversationTitle(conversationId, title);
			});
		}
		try {
			const submissionId = await conversation.commit(async (tx) => {
				const metadata = await tx.doc(PersonalAgentTaskMetadata, conversation.id, requestId, requestId);
				metadata.request = request;
				metadata.mode = mode;
				metadata.delivery = delivery;
				metadata.submittedAt = submittedAt;
				metadata.fileReferences = [...(fileReferences ?? [])];
				return conversation.submit(tx, {
					type: "input",
					content: formatTaskRequestForModel(request, fileReferences),
					requestId,
					whenBusy: delivery,
					entry: { kind: USER_ENTRY_KIND, data: { mode, submittedAt, requestId, request } },
				});
			}, BACKGROUND_CONTEXT);
			if (titleWatch) {
				const submission = await this.harness.submission(submissionId, BACKGROUND_CONTEXT);
				if (submission) {
					void submission.wait(BACKGROUND_CONTEXT)
						.then(() => titleWatch.stop(), () => titleWatch.stop())
						.catch(() => {});
				}
				else void titleWatch.stop();
			}
		} catch (error) {
			if (titleWatch) void titleWatch.stop();
			throw error;
		}
		const found = await this.findRequest(requestId);
		const task = found?.task;
		if (!task) throw new Error("The durable submission was accepted but its task record could not be read.");
		return task;
	}

	private async archiveAcceptedTask(task: ResearchTask): Promise<void> {
		await this.archiveAcceptedSubmission(task.conversationId, task.id, task.request, task.mode, task.createdAt, task.fileReferences);
	}

	private async archiveAcceptedSubmission(
		conversationId: string,
		requestId: string,
		request: string,
		mode: TaskMode,
		submittedAt: string,
		fileReferences?: readonly TaskFileReference[],
	): Promise<void> {
		const archive = this.sessionArchive(conversationId);
		archive.append({
			type: "submission.accepted",
			eventId: `submission:${requestId}`,
			requestId,
			mode,
			request,
			...(fileReferences && fileReferences.length > 0 ? { fileReferences } : {}),
			submittedAt,
		});
		archive.append({
			type: "task.checkpoint",
			eventId: `task-checkpoint:${requestId}:accepted:${submittedAt}`,
			taskId: requestId,
			checkpoint: JSON.stringify({ state: "queued", request, mode, fileReferences: fileReferences ?? [] }),
			createdAt: submittedAt,
		});
		this.sessionIndex.upsert(archive.snapshot());
	}

	private archiveCommit(publication: CommitPublication): void {
		const affectedConversations = new Set<string>();
		for (const change of publication.changes) {
			if (change.type !== "entry") continue;
			const entry = change.value;
			if (entry.kind === "personal-agent.recovered-context") continue;
			const requestId = requestIdFrom(entry);
			const conversationId = this.publicConversationId(String(entry.conversationId));
			const archive = this.sessionArchive(conversationId);
			for (const [messageIndex, message] of (entry.model ?? []).entries()) {
				const messageHash = createHash("sha256").update(JSON.stringify(message)).digest("hex");
				archive.appendMigratedMessage({
					type: "migration.message",
					eventId: `migration:message:${entry.id}:${messageIndex}:${messageHash}`,
					...(requestId !== undefined ? { requestId } : {}),
					sourceEntryId: String(entry.id),
					messageIndex,
					message,
				});
			}
			affectedConversations.add(conversationId);
		}
		for (const change of publication.changes) {
			if (change.type !== "submission") continue;
			const submission = change.value;
			if (submission.type !== "input" || submission.requestId === undefined) continue;
			const conversationId = this.publicConversationId(String(submission.conversationId));
			const archive = this.sessionArchive(conversationId);
			const updatedAt = new Date(this.now()).toISOString();
			const state = submissionState(submission.status);
			archive.append({
				type: "submission.state",
				eventId: `submission-state:${submission.requestId}:${state}:${updatedAt}`,
				requestId: submission.requestId,
				state,
				updatedAt,
			});
			if (state === "succeeded" || state === "failed") this.finishExecutionSteps(archive, submission.requestId, state, updatedAt);
			archive.append({
				type: "task.checkpoint",
				eventId: `task-checkpoint:${submission.requestId}:execution:${state}:${updatedAt}`,
				taskId: submission.requestId,
				checkpoint: JSON.stringify({ state, entry: submission.entry, answer: submission.status === "done" ? submission.answer : undefined }),
				createdAt: updatedAt,
			});
			if (submission.status === "done" || submission.status === "unanswered") {
				const result = archivedSubmissionResult(archive.events(), submission);
				const summary = result.summary || undefined;
				const failure = result.failure ? this.modelRuntime.sanitizeError(result.failure) : undefined;
				archive.append({
					type: "submission.result",
					eventId: submissionResultEventId(submission.requestId, updatedAt, summary, result.sources, failure),
					requestId: submission.requestId,
					...(summary ? { summary } : {}),
					sources: result.sources,
					...(failure ? { failure } : {}),
					updatedAt,
				});
			}
			if (submission.status === "unanswered" && this.pcCommandBroker)
				void this.pcCommandBroker.cancelConversation(String(submission.conversationId)).catch((error: unknown) => {
					console.error("Personal agent PC process cleanup failed:", error);
				});
			affectedConversations.add(conversationId);
		}
		for (const conversationId of affectedConversations) this.sessionIndex.upsert(this.sessionArchive(conversationId).snapshot());
	}

	/** Persists one user-visible execution step in its conversation archive. */
	async recordExecutionStep(durableConversationId: string, requestId: string, step: ExecutionStep): Promise<void> {
		const archive = this.sessionArchive(this.publicConversationId(durableConversationId));
		archive.recordExecutionStep(requestId, step);
		this.sessionIndex.upsert(archive.snapshot());
	}

	private recoverCapabilityUsage(archive: PersonalAgentSessionArchive, requestId: string, messages: readonly Message[]): boolean {
		const usesByOperation = new Map<string, CapabilityUse>();
		const usesByAdapterTool = new Map<string, CapabilityUse>();
		for (const item of [coreCapabilityPackage(), ...this.capabilityPackages]) {
			for (const capability of item.manifest.capabilities) {
				for (const operation of capability.operations) {
					const use = {
						packageName: item.manifest.name,
						capabilityName: capability.name,
						operationName: operation.name,
					};
					usesByOperation.set(JSON.stringify([capability.id, operation.name]), use);
					const adapterTool = item.adapterTools[`${capability.id}/${operation.name}`];
					if (adapterTool) usesByAdapterTool.set(adapterTool, use);
				}
			}
		}
		const useByCallId = new Map<string, CapabilityUse>();
		const toolNameByCallId = new Map<string, string>();
		const resultByCallId = new Map<string, { readonly toolName: string; readonly timestamp: number }>();
		for (const message of messages) {
			// Archived model messages are a trust boundary. Validate the call fields before using them for recovery.
			if (message.role === "assistant") {
				if (!Array.isArray(message.content)) continue;
				for (const content of message.content) {
					if (!isRecord(content) || content.type !== "toolCall" || typeof content.name !== "string" || typeof content.id !== "string") continue;
					const use = content.name === "invoke_capability" && isRecord(content.arguments) &&
						typeof content.arguments.capabilityId === "string" && typeof content.arguments.operation === "string"
						? usesByOperation.get(JSON.stringify([content.arguments.capabilityId, content.arguments.operation]))
						: usesByAdapterTool.get(content.name);
					if (use) useByCallId.set(content.id, use);
					if (use) toolNameByCallId.set(content.id, content.name);
				}
			} else if (message.role === "toolResult" && message.toolName === "invoke_capability" && message.isError === false &&
				typeof message.toolCallId === "string" && Number.isFinite(message.timestamp)) {
				resultByCallId.set(message.toolCallId, { toolName: message.toolName, timestamp: message.timestamp });
			} else if (message.role === "toolResult" && message.isError === false && typeof message.toolCallId === "string" &&
				Number.isFinite(message.timestamp) && usesByAdapterTool.has(message.toolName)) {
				resultByCallId.set(message.toolCallId, { toolName: message.toolName, timestamp: message.timestamp });
			}
		}

		const steps = archive.executionSteps(requestId);
		let changed = false;
		for (const [callId, result] of resultByCallId) {
			const capabilityUse = useByCallId.get(callId);
			if (!capabilityUse || toolNameByCallId.get(callId) !== result.toolName) continue;
			const existing = steps.find((step) => step.id === `tool:${callId}`);
			if (existing?.capabilityUse?.packageName === capabilityUse.packageName &&
				existing.capabilityUse.capabilityName === capabilityUse.capabilityName &&
				existing.capabilityUse.operationName === capabilityUse.operationName) continue;
			archive.recordExecutionStep(requestId, existing ? { ...existing, capabilityUse } : {
				id: `tool:${callId}`,
				summary: "调用 invoke_capability",
				state: "completed",
				updatedAt: new Date(result.timestamp).toISOString(),
				capabilityUse,
			});
			changed = true;
		}
		return changed;
	}

	/** Lists configured package manifests without exposing their package roots or adapters. */
	listCapabilityPackages() {
		const all = new Map<string, InstalledCapabilityPackage>();
		for (const item of [...this.availableCapabilityPackages, ...this.capabilityPackages]) all.set(item.manifest.id, item);
		all.set("pi/core", coreCapabilityPackage());
		return [...all.values()].map((item) => {
			const { manifest } = item;
			const { skillFile: _skillFile, settingsPageFile: _settingsPageFile, ...packageData } = manifest;
			return {
				...packageData,
				capabilities: manifest.capabilities.map(({ skillFile: _capabilitySkillFile, ...capability }) => capability),
				builtIn: item.builtIn,
				installed: manifest.id === "pi/core" || this.capabilityPackages.some((item) => item.manifest.id === manifest.id),
				settingsPageAvailable: manifest.settingsPageFile !== undefined,
			};
		});
	}

	private capabilityPlanProjection(
		manifests: readonly CapabilityPackageManifest[],
		packageItems: readonly InstalledCapabilityPackage[],
	) {
		const packagesById = new Map(packageItems.map((item) => [item.manifest.id, item]));
		const packages = manifests.map((manifest) => ({
			id: manifest.id,
			name: manifest.name,
			publisher: manifest.id.split("/")[0]!,
			version: manifest.version,
			source: packagesById.get(manifest.id)?.source ?? null,
			dependencies: manifest.dependencies,
			installSteps: manifest.installSteps ?? [],
			verificationSteps: manifest.verificationSteps ?? [],
			operations: manifest.capabilities.flatMap((capability) => capability.operations.map((operation) => ({
				capabilityId: capability.id,
				name: operation.name,
				description: operation.description,
				permission: operation.permission,
			}))),
		}));
		return {
			packages,
			fingerprint: createHash("sha256").update(JSON.stringify({ packages })).digest("hex"),
		};
	}

	/** Checks installed GitHub packages for newer immutable commits without changing installed state. */
	async listCapabilityPackageUpdates() {
		const packages = this.capabilityPackages.filter((item) => !item.builtIn && !this.configuredCapabilityPackageIds.has(item.manifest.id) &&
			item.packageRoot === importedPackageRoot(this.capabilityPackageDir, item.manifest.id) &&
			item.source?.kind === "github" && item.source.url && item.source.commit);
		return Promise.all(packages.map(async (item) => {
			try {
				const revision = await resolveGitHubCapabilityPackageRevision(item.source!.url!, this.capabilityPackageFetcher);
				return {
					packageId: item.manifest.id,
					currentVersion: item.manifest.version,
					currentCommit: item.source!.commit!,
					latestCommit: revision.commit,
					updateAvailable: revision.commit !== item.source!.commit,
				};
			} catch (error) {
				return {
					packageId: item.manifest.id,
					currentVersion: item.manifest.version,
					currentCommit: item.source!.commit!,
					updateAvailable: false,
					error: error instanceof Error ? error.message : "Could not check this package for updates.",
				};
			}
		}));
	}

	/** Preflights an immutable GitHub package update without changing installed state. */
	async preflightCapabilityPackageUpdate(packageId: string, expectedCommit: string) {
		this.expirePendingCapabilityPackageUpdates();
		const current = this.installedGitHubPackageForUpdate(packageId);
		const revision = await resolveGitHubCapabilityPackageRevision(current.source!.url!, this.capabilityPackageFetcher);
		if (revision.commit !== expectedCommit) throw new Error("The package update changed before review. Check the update again.");
		if (revision.commit === current.source!.commit) throw new Error("This package is already up to date.");
		const archive = await fetchGitHubCapabilityPackageArchive(revision, this.capabilityPackageFetcher);
		const { manifest, files } = parseCapabilityPackageArchive(archive);
		if (manifest.id !== packageId) throw new Error(`The update source returned package ${manifest.id} instead of ${packageId}.`);
		const installedWithoutCurrent = this.capabilityPackages.filter((item) => item.manifest.id !== packageId);
		const plan = resolveInstallationPlan(manifest, [manifest, ...this.availableCapabilityPackages.map((item) => item.manifest)], installedWithoutCurrent.map((item) => item.manifest));
		if (!plan.ok) throw new Error(`Package update dependency conflict: ${plan.error}`);
		this.validateCapabilityPackageUpdate(current, manifest, installedWithoutCurrent);
		const toolSchemas = await discoverMcpPackageToolSchemas(manifest, this.capabilityPackageFetcher);
		const source = { kind: "github" as const, url: revision.repositoryUrl, commit: revision.commit };
		const adapter = createMcpPackageAdapter(manifest, toolSchemas);
		const packageItem: InstalledCapabilityPackage = { manifest, builtIn: false, packageRoot: "", ...adapter, source };
		const importId = randomUUID();
		const approvedPlan = plan.packages.map(({ id, version }) => ({ id, version }));
		const preview = this.capabilityPlanProjection(plan.packages, [...this.availableCapabilityPackages, ...installedWithoutCurrent, packageItem]);
		this.pendingCapabilityPackageUpdates.set(importId, {
			package: packageItem, files, toolSchemas, source, currentCommit: current.source!.commit!, approvedPlan, planFingerprint: preview.fingerprint,
			expiresAt: this.now() + 10 * 60_000,
		});
		return {
			importId,
			package: {
				id: manifest.id, name: manifest.name, purpose: manifest.purpose, version: manifest.version,
				publisher: manifest.id.split("/")[0]!, source, installSteps: manifest.installSteps ?? [],
				verificationSteps: manifest.verificationSteps ?? [],
			},
			plan: { ok: true as const, ...preview },
		};
	}

	/** Installs a preflighted package update only when its exact immutable source and dependency plan remain current. */
	async updateCapabilityPackage(packageId: string, importId: string, approvedPlan: readonly { readonly id: string; readonly version: string }[], approvedFingerprint: string): Promise<void> {
		this.expirePendingCapabilityPackageUpdates();
		const pending = this.pendingCapabilityPackageUpdates.get(importId);
		if (!pending) throw new Error("Package update review expired or was already applied. Check the update again.");
		if (pending.package.manifest.id !== packageId) throw new Error("The reviewed update belongs to a different package.");
		const current = this.installedGitHubPackageForUpdate(packageId);
		if (current.source!.commit !== pending.currentCommit) throw new Error("The installed package changed after review. Check the update again.");
		const revision = await resolveGitHubCapabilityPackageRevision(current.source!.url!, this.capabilityPackageFetcher);
		if (revision.commit !== pending.source.commit) throw new Error("The package update changed after review. Check the update again.");
		const installedWithoutCurrent = this.capabilityPackages.filter((item) => item.manifest.id !== packageId);
		const plan = resolveInstallationPlan(
			pending.package.manifest,
			[pending.package.manifest, ...this.availableCapabilityPackages.map((item) => item.manifest)],
			installedWithoutCurrent.map((item) => item.manifest),
		);
		if (!plan.ok) throw new Error(plan.error);
		const currentPlan = plan.packages.map(({ id, version }) => ({ id, version }));
		if (JSON.stringify(currentPlan) !== JSON.stringify(pending.approvedPlan) || JSON.stringify(currentPlan) !== JSON.stringify(approvedPlan))
			throw new Error("The package update plan changed after review. Check the update again.");
		const currentProjection = this.capabilityPlanProjection(plan.packages, [...this.availableCapabilityPackages, ...installedWithoutCurrent, pending.package]);
		if (currentProjection.fingerprint !== pending.planFingerprint || currentProjection.fingerprint !== approvedFingerprint)
			throw new Error("The package update plan changed after review. Check the update again.");
		this.validateCapabilityPackageUpdate(current, pending.package.manifest, installedWithoutCurrent);
		const currentToolSchemas = await discoverMcpPackageToolSchemas(pending.package.manifest, this.capabilityPackageFetcher);
		if (JSON.stringify(currentToolSchemas) !== JSON.stringify(pending.toolSchemas))
			throw new Error("The package's declared MCP tools changed after review. Check the update again.");
		for (const planned of plan.packages) {
			const manifest = planned.id === packageId
				? pending.package.manifest
				: this.availableCapabilityPackages.find((item) => item.manifest.id === planned.id)?.manifest;
			if (!manifest) throw new Error(`Dependency package ${planned.id} is no longer available.`);
			await verifyMcpPackageSteps(manifest, this.capabilityPackageFetcher);
		}
		const nextPackages: InstalledCapabilityPackage[] = [...installedWithoutCurrent];
		const target = importedPackageRoot(this.capabilityPackageDir, packageId);
		const temporary = `${target}.${randomUUID()}.tmp`;
		const backup = `${target}.${randomUUID()}.backup`;
		const previousPackages = this.capabilityPackages;
		const previousExtension = this.capabilityExtension;
		const previousPersistedIds = new Set(this.persistedCapabilityPackageIds);
		const nextPersistedIds = new Set(this.persistedCapabilityPackageIds);
		let packageStoreWritten = false;
		try {
			for (const item of plan.packages) {
				if (item.id === packageId) {
					await mkdir(temporary, { recursive: true });
					await writeImportedPackageDirectory(temporary, pending.package.manifest, pending.files, pending.toolSchemas, pending.source);
					continue;
				}
				if (installedWithoutCurrent.some((candidate) => candidate.manifest.id === item.id)) continue;
				const dependency = this.availableCapabilityPackages.find((candidate) => candidate.manifest.id === item.id);
				if (!dependency) throw new Error(`Dependency package ${item.id} is no longer available.`);
				if (nextPackages.some((candidate) => candidate.manifest.capabilities.some((capability) => dependency.manifest.capabilities.some((next) => next.id === capability.id))))
					throw new Error(`Installing ${item.id} would duplicate an installed capability ID.`);
				nextPackages.push(dependency);
				if (!this.configuredCapabilityPackageIds.has(item.id)) nextPersistedIds.add(item.id);
			}
			const oldIndex = this.capabilityPackages.findIndex((item) => item.manifest.id === packageId);
			if (oldIndex < 0) throw new Error(`Installed package ${packageId} was removed after review.`);
			const insertIndex = this.capabilityPackages.slice(0, oldIndex).filter((item) => item.manifest.id !== packageId).length;
			nextPackages.splice(insertIndex, 0, pending.package);
			await rename(target, backup);
			try {
				await rename(temporary, target);
				const updated = await loadImportedCapabilityPackage(target, packageId);
				const installedPackages = nextPackages.map((item) => item.manifest.id === packageId ? updated : item);
				const installedExtension = this.createCapabilityExtension(installedPackages);
				await writeInstalledPackageIds(this.capabilityPackageStorePath, [...nextPersistedIds]);
				packageStoreWritten = true;
				this.capabilityPackages = installedPackages;
				this.capabilityExtension = installedExtension;
				this.persistedCapabilityPackageIds.clear();
				for (const id of nextPersistedIds) this.persistedCapabilityPackageIds.add(id);
				this.refreshCapabilityExtensions();
			} catch (error) {
				try {
					if (packageStoreWritten) await writeInstalledPackageIds(this.capabilityPackageStorePath, [...previousPersistedIds]);
				} finally {
					this.capabilityPackages = previousPackages;
					this.capabilityExtension = previousExtension;
					this.persistedCapabilityPackageIds.clear();
					for (const id of previousPersistedIds) this.persistedCapabilityPackageIds.add(id);
					await rm(target, { recursive: true, force: true });
					await rename(backup, target);
					this.refreshCapabilityExtensions();
				}
				throw error;
			}
			await rm(backup, { recursive: true, force: true });
			this.pendingCapabilityPackageUpdates.delete(importId);
		} finally {
			await rm(temporary, { recursive: true, force: true });
		}
	}

	private installedGitHubPackageForUpdate(packageId: string): InstalledCapabilityPackage {
		if (this.configuredCapabilityPackageIds.has(packageId)) throw new Error("Configured packages cannot be updated from this catalog.");
		const item = this.capabilityPackages.find((candidate) => candidate.manifest.id === packageId);
		if (!item || item.packageRoot !== importedPackageRoot(this.capabilityPackageDir, packageId) ||
			item.source?.kind !== "github" || !item.source.url || !item.source.commit)
			throw new Error("This installed package has no GitHub update source.");
		return item;
	}

	private validateCapabilityPackageUpdate(
		current: InstalledCapabilityPackage,
		manifest: CapabilityPackageManifest,
		otherPackages: readonly InstalledCapabilityPackage[],
	): void {
		if (manifest.capabilities.some((capability) => otherPackages.some((item) => item.manifest.capabilities.some((candidate) => candidate.id === capability.id))))
			throw new Error(`Updating ${manifest.id} would duplicate an installed capability ID.`);
		for (const dependent of otherPackages) {
			for (const reference of dependent.manifest.dependencies) {
				const updatedCapability = manifest.capabilities.find((capability) => capability.id === reference.id);
				const previouslyProvided = current.manifest.capabilities.some((capability) => capability.id === reference.id);
				if (previouslyProvided && (!updatedCapability || updatedCapability.version !== reference.version))
					throw new Error(`Updating ${manifest.id} would break dependency ${dependent.manifest.id} -> ${reference.id}@${reference.version}.`);
			}
		}
	}

	/** Loads the settings UI declared by an installed package while keeping package paths private. */
	async loadCapabilityPackageSettingsPage(packageId: string): Promise<string | undefined> {
		const installed = this.capabilityPackages.find((item) => item.manifest.id === packageId);
		const settingsPageFile = installed?.manifest.settingsPageFile;
		return installed && settingsPageFile
			? loadPackageSettingsPage(installed.packageRoot, settingsPageFile)
			: undefined;
	}

	/** Reads the saved user settings for one installed package. */
	async getCapabilityPackageSettings(packageId: string): Promise<JsonObject | undefined> {
		if (!this.capabilityPackages.some((item) => item.manifest.id === packageId)) return undefined;
		return readCapabilityPackageSettings(resolve(this.sessionArchiveDir, "capability-package-settings"), packageId);
	}

	/** Saves user settings only for a package that is currently installed. */
	async setCapabilityPackageSettings(packageId: string, settings: JsonObject): Promise<boolean> {
		if (!this.capabilityPackages.some((item) => item.manifest.id === packageId)) return false;
		await writeCapabilityPackageSettings(resolve(this.sessionArchiveDir, "capability-package-settings"), packageId, settings);
		return true;
	}

	/** Resolves the exact package and dependency plan shown before the user confirms installation. */
	async preflightCapabilityPackageImport(archive: Uint8Array, source: NonNullable<InstalledCapabilityPackage["source"]>) {
		this.expirePendingCapabilityPackageImports();
		const { manifest, files } = parseCapabilityPackageArchive(archive);
		if (this.capabilityPackages.some((item) => item.manifest.id === manifest.id)) throw new Error(`Capability package ${manifest.id} is already installed.`);
		const toolSchemas = await discoverMcpPackageToolSchemas(manifest, this.capabilityPackageFetcher);
		const adapter = createMcpPackageAdapter(manifest, toolSchemas);
		const packageItem: InstalledCapabilityPackage = { manifest, builtIn: false, packageRoot: "", ...adapter, source };
		const plan = resolveInstallationPlan(
			manifest,
			[manifest, ...this.availableCapabilityPackages.map((item) => item.manifest)],
			this.capabilityPackages.map((item) => item.manifest),
		);
		const preview = plan.ok
			? this.capabilityPlanProjection(plan.packages, [...this.availableCapabilityPackages, ...this.capabilityPackages, packageItem])
			: undefined;
		const importId = randomUUID();
		if (preview) this.pendingCapabilityPackageImports.set(importId, {
			package: packageItem, files, toolSchemas, source, planFingerprint: preview.fingerprint, expiresAt: this.now() + 10 * 60_000,
		});
		return {
			importId,
			package: { id: manifest.id, name: manifest.name, version: manifest.version, source },
			plan: preview ? { ok: true as const, ...preview } : plan,
		};
	}

	/** Installs an imported package only after the displayed dependency plan is confirmed unchanged. */
	async installCapabilityPackageImport(importId: string, approvedPlan: readonly { readonly id: string; readonly version: string }[], approvedFingerprint: string): Promise<void> {
		this.expirePendingCapabilityPackageImports();
		const pending = this.pendingCapabilityPackageImports.get(importId);
		if (!pending) throw new Error("Package import expired or was already installed. Run the preflight again.");
		const plan = resolveInstallationPlan(
			pending.package.manifest,
			[pending.package.manifest, ...this.availableCapabilityPackages.map((item) => item.manifest)],
			this.capabilityPackages.map((item) => item.manifest),
		);
		if (!plan.ok) throw new Error(plan.error);
		const currentPlan = plan.packages.map(({ id, version }) => ({ id, version }));
		if (JSON.stringify(currentPlan) !== JSON.stringify(approvedPlan)) throw new Error("The package installation plan changed. Review and confirm the updated plan.");
		const currentProjection = this.capabilityPlanProjection(plan.packages, [...this.availableCapabilityPackages, ...this.capabilityPackages, pending.package]);
		if (currentProjection.fingerprint !== pending.planFingerprint || currentProjection.fingerprint !== approvedFingerprint)
			throw new Error("The package installation plan changed. Review and confirm the updated plan.");
		for (const planned of plan.packages) {
			const manifest = planned.id === pending.package.manifest.id
				? pending.package.manifest
				: this.availableCapabilityPackages.find((item) => item.manifest.id === planned.id)?.manifest;
			if (!manifest) throw new Error(`Dependency package ${planned.id} is no longer available.`);
			await verifyMcpPackageSteps(manifest, this.capabilityPackageFetcher);
		}
		const nextPackages = [...this.capabilityPackages];
		const directories: string[] = [];
		const temporaryDirectories: string[] = [];
		try {
			for (const planned of plan.packages) {
				const item = planned.id === pending.package.manifest.id
					? pending.package
					: this.availableCapabilityPackages.find((candidate) => candidate.manifest.id === planned.id);
				if (!item) throw new Error(`Dependency package ${planned.id} is not available for installation.`);
				if (nextPackages.some((installed) => installed.manifest.capabilities.some((capability) => item.manifest.capabilities.some((candidate) => candidate.id === capability.id))))
					throw new Error(`Installing ${item.manifest.id} would duplicate an installed capability ID.`);
				if (item === pending.package) {
					const target = importedPackageRoot(this.capabilityPackageDir, item.manifest.id);
					const temporary = `${target}.${randomUUID()}.tmp`;
					temporaryDirectories.push(temporary);
					await mkdir(temporary, { recursive: true });
					await writeImportedPackageDirectory(temporary, item.manifest, pending.files, pending.toolSchemas, pending.source);
					await mkdir(resolve(this.sessionArchiveDir, "capability-packages"), { recursive: true });
					await rename(temporary, target);
					temporaryDirectories.splice(temporaryDirectories.indexOf(temporary), 1);
					directories.push(target);
					nextPackages.push(await loadImportedCapabilityPackage(target, item.manifest.id));
				} else nextPackages.push(item);
			}
			const nextExtension = this.createCapabilityExtension(nextPackages);
			const nextPersistedIds = new Set([...this.persistedCapabilityPackageIds, ...currentPlan.filter((item) => !this.configuredCapabilityPackageIds.has(item.id)).map((item) => item.id)]);
			await writeInstalledPackageIds(this.capabilityPackageStorePath, [...nextPersistedIds]);
			this.capabilityPackages = nextPackages;
			this.capabilityExtension = nextExtension;
			this.persistedCapabilityPackageIds.clear();
			for (const id of nextPersistedIds) this.persistedCapabilityPackageIds.add(id);
			this.refreshCapabilityExtensions();
			this.pendingCapabilityPackageImports.delete(importId);
		} catch (error) {
			for (const directory of temporaryDirectories) await rm(directory, { recursive: true, force: true });
			for (const directory of directories) await rm(directory, { recursive: true, force: true });
			throw error;
		}
	}

	private expirePendingCapabilityPackageImports(): void {
		for (const [id, pending] of this.pendingCapabilityPackageImports) {
			if (pending.expiresAt <= this.now()) this.pendingCapabilityPackageImports.delete(id);
		}
	}

	private expirePendingCapabilityPackageUpdates(): void {
		for (const [id, pending] of this.pendingCapabilityPackageUpdates) {
			if (pending.expiresAt <= this.now()) this.pendingCapabilityPackageUpdates.delete(id);
		}
	}

	/** Resolves the exact package and dependency plan shown before the user confirms installation. */
	planCapabilityPackageInstallation(packageId: string) {
		const target = this.availableCapabilityPackages.find((item) => item.manifest.id === packageId);
		if (!target) return { ok: false as const, error: `Capability package ${packageId} is not available.` };
		const plan = resolveInstallationPlan(
			target.manifest,
			this.availableCapabilityPackages.map((item) => item.manifest),
			this.capabilityPackages.map((item) => item.manifest),
		);
		if (!plan.ok) return plan;
		const preview = this.capabilityPlanProjection(plan.packages, [...this.availableCapabilityPackages, ...this.capabilityPackages]);
		return {
			ok: true as const,
			...preview,
		};
	}

	/** Installs the displayed package plan only when the submitted confirmation still matches it exactly. */
	async installCapabilityPackage(packageId: string, approvedPlan: readonly { readonly id: string; readonly version: string }[], approvedFingerprint: string): Promise<void> {
		const target = this.availableCapabilityPackages.find((item) => item.manifest.id === packageId);
		if (!target) throw new Error(`Capability package ${packageId} is not available.`);
		const plan = resolveInstallationPlan(
			target.manifest,
			this.availableCapabilityPackages.map((item) => item.manifest),
			this.capabilityPackages.map((item) => item.manifest),
		);
		if (!plan.ok) throw new Error(plan.error);
		const currentPlan = plan.packages.map(({ id, version }) => ({ id, version }));
		const confirmedPlan = approvedPlan.map(({ id, version }) => ({ id, version }));
		if (JSON.stringify(currentPlan) !== JSON.stringify(confirmedPlan)) throw new Error("The package installation plan changed. Review and confirm the updated plan.");
		const currentProjection = this.capabilityPlanProjection(plan.packages, [...this.availableCapabilityPackages, ...this.capabilityPackages]);
		if (currentProjection.fingerprint !== approvedFingerprint)
			throw new Error("The package installation plan changed. Review and confirm the updated plan.");
		if (currentPlan.length === 0) throw new Error(`Capability package ${packageId} is already installed.`);
		if (packageId === PUBLIC_SEARCH_PACKAGE_ID) {
			const nextPackages = [...this.capabilityPackages, publicSearchCapabilityPackage(this.searchExtension)];
			const nextDisabledIds = new Set([...this.disabledCapabilityPackageIds].filter((id) => id !== packageId));
			await writeDisabledCapabilityPackageIds(this.disabledCapabilityPackageStorePath, [...nextDisabledIds]);
			this.disabledCapabilityPackageIds.clear();
			for (const id of nextDisabledIds) this.disabledCapabilityPackageIds.add(id);
			this.availableCapabilityPackages = this.availableCapabilityPackages.filter((item) => item.manifest.id !== packageId);
			this.capabilityPackages = nextPackages;
			this.capabilityExtension = this.createCapabilityExtension(nextPackages);
			this.refreshCapabilityExtensions();
			return;
		}
		const nextPackages = [...this.capabilityPackages];
		for (const packageIdToInstall of currentPlan.map((item) => item.id)) {
			const item = this.availableCapabilityPackages.find((candidate) => candidate.manifest.id === packageIdToInstall);
			if (!item) throw new Error(`Capability package ${packageIdToInstall} is no longer available.`);
			if (nextPackages.some((installed) => installed.manifest.capabilities.some((capability) => item.manifest.capabilities.some((candidate) => candidate.id === capability.id))))
				throw new Error(`Installing ${item.manifest.id} would duplicate an installed capability ID.`);
			nextPackages.push(item);
		}
		const nextExtension = this.createCapabilityExtension(nextPackages);
		const nextPersistedIds = new Set([...this.persistedCapabilityPackageIds, ...currentPlan.filter((item) => !this.configuredCapabilityPackageIds.has(item.id)).map((item) => item.id)]);
		await writeInstalledPackageIds(this.capabilityPackageStorePath, [...nextPersistedIds]);
		this.capabilityPackages = nextPackages;
		this.capabilityExtension = nextExtension;
		this.persistedCapabilityPackageIds.clear();
		for (const id of nextPersistedIds) this.persistedCapabilityPackageIds.add(id);
		this.refreshCapabilityExtensions();
	}

	/** Removes an explicitly selected package unless another installed package still needs its capabilities. */
	async uninstallCapabilityPackage(packageId: string): Promise<{ readonly removed: boolean; readonly retainedCapabilityIds: readonly string[] }> {
		if (this.configuredCapabilityPackageIds.has(packageId)) throw new Error("This package is part of the server's built-in configuration and cannot be removed here.");
		const target = this.capabilityPackages.find((item) => item.manifest.id === packageId);
		if (!target) throw new Error(`Installed capability package ${packageId} was not found.`);
		const referenceCounts = installedCapabilityReferenceCounts(this.capabilityPackages.map((item) => item.manifest));
		const retainedCapabilityIds = target.manifest.capabilities
			.filter((capability) => (referenceCounts.get(capability.id) ?? 0) > 1)
			.map((capability) => capability.id);
		if (retainedCapabilityIds.length > 0) return { removed: false, retainedCapabilityIds };
		const nextPackages = this.capabilityPackages.filter((item) => item.manifest.id !== packageId);
		const nextExtension = this.createCapabilityExtension(nextPackages);
		if (packageId === PUBLIC_SEARCH_PACKAGE_ID) {
			const nextDisabledIds = new Set([...this.disabledCapabilityPackageIds, packageId]);
			await writeDisabledCapabilityPackageIds(this.disabledCapabilityPackageStorePath, [...nextDisabledIds]);
			this.disabledCapabilityPackageIds.clear();
			for (const id of nextDisabledIds) this.disabledCapabilityPackageIds.add(id);
			this.searchConfigurationGeneration++;
			this.searchExtension = undefined;
			this.searchExtensionPromise = undefined;
			if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
			this.searchRetryTimer = undefined;
			this.availableCapabilityPackages = [...this.availableCapabilityPackages, publicSearchCapabilityPackage(undefined)];
			this.capabilityPackages = nextPackages;
			this.capabilityExtension = nextExtension;
			this.refreshCapabilityExtensions();
			return { removed: true, retainedCapabilityIds: [] };
		}
		const nextPersistedIds = new Set([...this.persistedCapabilityPackageIds].filter((id) => id !== packageId));
		await writeInstalledPackageIds(this.capabilityPackageStorePath, [...nextPersistedIds]);
		await rm(importedPackageRoot(this.capabilityPackageDir, packageId), { recursive: true, force: true });
		await deleteCapabilityPackageSettings(resolve(this.sessionArchiveDir, "capability-package-settings"), packageId);
		this.capabilityPackages = nextPackages;
		this.capabilityExtension = nextExtension;
		this.persistedCapabilityPackageIds.clear();
		for (const id of nextPersistedIds) this.persistedCapabilityPackageIds.add(id);
		this.refreshCapabilityExtensions();
		return { removed: true, retainedCapabilityIds: [] };
	}

	/** Persists catalog truncation metadata without adding a user-visible warning. */
	async recordCapabilityCatalogTruncation(conversationId: string, record: CapabilityCatalogTruncationRecord): Promise<void> {
		const archive = this.sessionArchive(this.publicConversationId(conversationId));
		const digest = createHash("sha256").update(JSON.stringify(record)).digest("hex");
		archive.append({ ...record, eventId: `capability-catalog.truncated:${digest}` });
		this.sessionIndex.upsert(archive.snapshot());
	}

	/** Reads active Skill IDs and recent referenced files from the append-only archive. */
	async readActiveCapabilityContext(conversationId: string): Promise<ActiveCapabilityContext> {
		const event = [...this.sessionArchive(this.publicConversationId(conversationId)).events()].reverse()
			.find((candidate) => candidate.type === "capability.context.updated");
		return event
			? { packages: event.packages, capabilities: event.capabilities, recentFiles: event.recentFiles }
			: { packages: [], capabilities: [], recentFiles: [] };
	}

	/** Appends the current active Skill selection and recent referenced file to the conversation archive. */
	async updateActiveCapabilityContext(conversationId: string, update: ActiveCapabilityContextUpdate): Promise<void> {
		const publicId = this.publicConversationId(conversationId);
		const previous = await this.readActiveCapabilityContext(publicId);
		const packages = [...previous.packages];
		const capabilities = [...previous.capabilities];
		if (update.packageId && !packages.includes(update.packageId)) packages.push(update.packageId);
		if (update.capabilityId && !capabilities.includes(update.capabilityId)) capabilities.push(update.capabilityId);
		const recentFiles = update.recentFile
			? [update.recentFile, ...previous.recentFiles.filter((file) => JSON.stringify(file) !== JSON.stringify(update.recentFile))].slice(0, 5)
			: previous.recentFiles;
		const state = { packages, capabilities, recentFiles };
		if (JSON.stringify(previous) === JSON.stringify(state)) return;
		const archive = this.sessionArchive(publicId);
		archive.append({ type: "capability.context.updated", eventId: `capability-context:${randomUUID()}`, ...state });
		this.sessionIndex.upsert(archive.snapshot());
	}

	/** Clears the previous request's selected Skills before a new user request starts in the same conversation. */
	async resetActiveCapabilityContext(conversationId: string): Promise<void> {
		const publicId = this.publicConversationId(conversationId);
		const state: ActiveCapabilityContext = { packages: [], capabilities: [], recentFiles: [] };
		if (JSON.stringify(await this.readActiveCapabilityContext(publicId)) === JSON.stringify(state)) return;
		const archive = this.sessionArchive(publicId);
		archive.append({ type: "capability.context.updated", eventId: `capability-context:${randomUUID()}`, ...state });
		this.sessionIndex.upsert(archive.snapshot());
	}

	private finishExecutionSteps(
		archive: PersonalAgentSessionArchive,
		requestId: string,
		state: "succeeded" | "failed",
		updatedAt: string,
	): void {
		for (const step of archive.executionSteps(requestId)) {
			if (step.state !== "running" && step.state !== "waiting_approval" && step.state !== "waiting_clarification" && step.state !== "waiting_pc") continue;
			archive.recordExecutionStep(requestId, {
				...step,
				state: state === "succeeded" ? "completed" : "failed",
				updatedAt,
			});
		}
	}

	private async archiveTaskUpdates(): Promise<void> {
		for (const record of await this.scanConversations()) {
			const conversationId = this.publicConversationId(String(record.id));
			await this.listConversation(conversationId);
		}
	}

	private async recordGeneratedCloudFile(registration: GeneratedCloudFileRegistration): Promise<GeneratedCloudFileReference> {
		const outputRoot = this.generatedCloudFilesDir;
		if (outputRoot === undefined) throw new Error("Generated cloud files are not configured.");
		const conversationId = this.publicConversationId(registration.conversationId);
		const ownerTask = (await this.readStoredProactiveTasks()).find((task) => task.conversationId === conversationId);
		const reference = createGeneratedCloudFileReference({
			eventId: registration.eventId,
			taskId: ownerTask?.id ?? conversationId,
			cloudPath: registration.cloudPath,
			outputRoot,
			createdAt: registration.createdAt,
		});
		const archive = this.sessionArchive(conversationId);
		archive.append(reference);
		this.sessionIndex.upsert(archive.snapshot());
		return reference;
	}

	/** Lists the session metadata currently available in the rebuildable SQLite projection. */
	listConversations(): readonly PersonalAgentConversationSummary[] {
		return this.sessionIndex.list();
	}

	/** Stores a user-edited conversation title and refreshes its index projection. */
	async renameConversation(conversationId: string, requestedTitle: string): Promise<string | undefined> {
		const title = normalizeConversationTitle(requestedTitle);
		if (title === undefined || await this.isConversationDeleted(conversationId)) return undefined;
		if (this.sessionIndex.sessionPath(conversationId) === undefined) return undefined;
		const archive = this.sessionArchive(conversationId);
		archive.setTitle(title);
		this.sessionIndex.upsert(archive.snapshot());
		return title;
	}

	/** Exports each authoritative JSONL archive and a manifest of its original and export paths. */
	async exportSessions(): Promise<{
		readonly format: "pi-personal-agent-export-v1";
		readonly exportedAt: string;
		readonly files: readonly { readonly path: string; readonly content: string }[];
		readonly manifest: readonly { readonly path: string; readonly sourcePath: string; readonly conversationId: string; readonly sessionId: string }[];
	}> {
		const sessions = this.sessionIndex.list();
		const archives = await Promise.all(sessions.map(async (session) => {
			const sourcePath = this.sessionIndex.sessionPath(session.conversationId);
			if (sourcePath === undefined) throw new Error("A session disappeared from the index during export.");
			const path = `sessions/${session.sessionId}.jsonl`;
			return {
				file: { path, content: await readFile(sourcePath, "utf8") },
				manifestEntry: { path, sourcePath, conversationId: session.conversationId, sessionId: session.sessionId },
			};
		}));
		return {
			format: "pi-personal-agent-export-v1",
			exportedAt: new Date(this.now()).toISOString(),
			files: [...archives.map((archive) => archive.file), ...await this.exportMemoryFiles()],
			manifest: archives.map((archive) => archive.manifestEntry),
		};
	}

	/** Returns recent direct task requests for memory inference and source-quote verification. */
	recentUserStatements(): readonly string[] {
		const statements: string[] = [];
		for (const conversation of this.sessionIndex.list()) {
			const path = this.sessionIndex.sessionPath(conversation.conversationId);
			if (!path) continue;
			const archive = openPersonalAgentSessionArchiveAtPath(path, process.cwd(), this.sessionArchiveDir);
			if (!archive) continue;
			const events = archive.events();
			for (let index = events.length - 1; index >= 0 && statements.length < MEMORY_STATEMENT_HISTORY_LIMIT; index--) {
				const event = events[index]!;
				if (event.type === "submission.accepted") statements.push(event.request);
			}
			if (statements.length >= MEMORY_STATEMENT_HISTORY_LIMIT) break;
		}
		return statements.reverse();
	}

	/** Lists confirmed user-owned memories. */
	listMemories() { return this.memoryStore.list(); }

	/** Lists proposals in confirmation order. */
	pendingMemoryProposals() { return this.memoryStore.pending(); }

	/** Saves one pending proposal and its clarification. */
	confirmMemoryProposal(id: string, clarification: string) { return this.memoryStore.confirm(id, clarification); }

	/** Rejects a pending proposal without changing confirmed memories. */
	rejectMemoryProposal(id: string) { return this.memoryStore.reject(id); }

	/** Applies a direct user edit immediately. */
	editMemory(id: string, content: string) { return this.memoryStore.edit(id, content); }

	/** Creates a user-authored memory. */
	createMemory(input: { readonly category: string; readonly content: string; readonly createdAt?: string }) { return this.memoryStore.create(input); }

	/** Updates a memory and its Markdown source. */
	updateMemory(id: string, input: { readonly category?: string; readonly content?: string; readonly createdAt?: string; readonly markdown?: string }) { return this.memoryStore.update(id, input); }

	/** Applies a direct user deletion immediately. */
	deleteMemory(id: string) { return this.memoryStore.delete(id); }

	/** Clears all confirmed user memories. */
	clearMemories() { return this.memoryStore.clear(); }

	/** Erases every conversation, memory, clarification, and installed package owned by this workspace. */
	async clearAccountData(): Promise<void> {
		if (this.schedulerTimer) clearInterval(this.schedulerTimer);
		this.schedulerTimer = undefined;
		try {
			await this.schedulerWork;
			const conversationIds = this.sessionIndex.list().map((conversation) => conversation.conversationId);
			for (const conversationId of conversationIds) await this.deleteConversation(conversationId);
			await Promise.allSettled([...this.activeRequests.values()].map((request) => request.task));
			await this.memoryStore.clear();
			await this.clarificationStore.clear();
			await rm(resolve(this.sessionArchiveDir, "deleted-proactive-tasks.jsonl"), { force: true });
			await rm(resolve(this.capabilityPackageStorePath), { force: true });
			await rm(resolve(this.disabledCapabilityPackageStorePath), { force: true });
			await rm(resolve(this.capabilityPackageDir, "capability-packages"), { recursive: true, force: true });
			await rm(resolve(this.sessionArchiveDir, "capability-package-settings"), { recursive: true, force: true });
			this.deletedProactiveTaskIds.clear();
			this.deletedProactiveTasks.clear();
			this.completedConversationDeletions.clear();
			this.sessionArchives.clear();
			this.durableConversationIds.clear();
			this.recoveredSubmissionTimes.clear();
			this.recoveredSubmissionFileReferences.clear();
			this.activeProactiveTasks.clear();
			this.activeRequests.clear();
			this.searchConfigurationGeneration++;
			this.searchConfiguration = undefined;
			this.searchExtension = undefined;
			this.searchExtensionPromise = undefined;
			if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
			this.searchRetryTimer = undefined;
			this.persistedCapabilityPackageIds.clear();
			this.disabledCapabilityPackageIds.clear();
			this.capabilityPackages = this.capabilityPackages.filter((item) => this.configuredCapabilityPackageIds.has(item.manifest.id));
			this.capabilityPackages.push(publicSearchCapabilityPackage(undefined));
			this.capabilityExtension = this.createCapabilityExtension(this.capabilityPackages);
			this.refreshCapabilityExtensions();
		} finally {
			this.startScheduler();
		}
	}

	private async exportMemoryFiles(): Promise<readonly { readonly path: string; readonly content: string }[]> {
		return (await this.memoryStore.exportFiles()).map((file) => ({ path: `memory/${file.path}`, content: file.content }));
	}

	/** Returns one task by its stable browser request id. */
	async get(id: string): Promise<ResearchTask | undefined> {
		return (await this.findRequest(id))?.task ?? this.readArchivedTasks().find((task) => task.id === id);
	}

	/** Lists every task across the durable conversations. */
	async list(): Promise<readonly ResearchTask[]> {
		const conversations = await this.scanConversations();
		const groups = await Promise.all(conversations.map((item) => this.listConversation(String(item.id))));
		const byId = new Map([...this.readArchivedTasks(), ...groups.flat()].map((task) => [task.id, task]));
		return [...byId.values()].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
	}

	/** Lists one conversation's tasks in creation order. */
	async listConversation(conversationId: string): Promise<readonly ResearchTask[]> {
		if (await this.isConversationDeleted(conversationId)) return [];
		const conversation = await this.conversation(conversationId);
		if (!conversation) return this.readArchivedTasks().filter((task) => task.conversationId === conversationId);
		const entries = await this.scanEntries(conversation);
		const requestIds = new Set(entries.filter(isPersonalAgentInput).flatMap((entry) => {
			const requestId = requestIdFrom(entry);
			return requestId === undefined ? [] : [requestId];
		}));
		const tasks = await Promise.all([...requestIds].map(async (requestId) => {
			const metadata = await this.harness.snapshot(PersonalAgentTaskMetadata, conversation.id, requestId, BACKGROUND_CONTEXT);
			if (!metadata) return undefined;
			const submission = await this.harness.commit(
				(tx) => tx.submissionByRequest(conversation.id, requestId),
				BACKGROUND_CONTEXT,
			);
			if (!submission) return undefined;
			return this.taskFromMetadata(conversation, requestId, metadata, submission);
		}));
		const durableTasks = tasks.filter((task): task is ResearchTask => task !== undefined);
		const archivedTasks = this.readArchivedTasks().filter((task) => task.conversationId === conversationId);
		return [...new Map([...archivedTasks, ...durableTasks].map((task) => [task.id, task])).values()];
	}

	/** Forks a conversation through one accepted user entry, leaving the source conversation intact. */
	async branchConversation(conversationId: string, requestId: string): Promise<string | undefined> {
		const source = await this.conversation(conversationId);
		if (!source || await this.isConversationDeleted(conversationId)) return undefined;
		const entries = await this.scanEntries(source);
		const requestIndex = entries.findIndex((entry) => requestIdFrom(entry) === requestId);
		if (requestIndex < 0) return undefined;
		const nextRequestIndex = entries.findIndex((entry, index) => index > requestIndex && isPersonalAgentInput(entry));
		const prefix = entries.slice(0, nextRequestIndex < 0 ? undefined : nextRequestIndex);
		const branchPoint = prefix.at(-1);
		if (!branchPoint) return undefined;
		const branch = await source.fork(branchPoint.id, { ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
		const branchId = this.publicConversationId(String(branch.id));
		this.durableConversationIds.set(branchId, String(branch.id));
		const archive = this.sessionArchive(branchId);
		for (const entry of prefix) {
			for (const [messageIndex, message] of (entry.model ?? []).entries()) {
				const messageHash = createHash("sha256").update(JSON.stringify(message)).digest("hex");
				archive.appendMigratedMessage({
					type: "migration.message",
					eventId: `branch:${branchId}:message:${entry.id}:${messageIndex}:${messageHash}`,
					...(requestIdFrom(entry) ? { requestId: requestIdFrom(entry) } : {}),
					sourceEntryId: String(entry.id),
					messageIndex,
					message,
				});
			}
		}
		const prefixRequests = new Set(prefix.map(requestIdFrom).filter((id): id is string => id !== undefined));
		const sourceTasks = await this.listConversation(conversationId);
		for (const task of sourceTasks) {
			if (!prefixRequests.has(task.id)) continue;
			archive.append({
				type: "submission.accepted",
				eventId: `branch:${branchId}:submission:${task.id}`,
				requestId: task.id,
				mode: task.mode,
				request: task.request,
				...(task.fileReferences ? { fileReferences: task.fileReferences } : {}),
				submittedAt: task.createdAt,
			});
			archive.append({
				type: "submission.state",
				eventId: `branch:${branchId}:state:${task.id}:${task.state}:${task.updatedAt}`,
				requestId: task.id,
				state: task.state === "cancelled" ? "failed" : task.state,
				updatedAt: task.updatedAt,
			});
			if (task.state === "succeeded" || task.state === "failed") archive.append({
				type: "submission.result",
				eventId: `branch:${branchId}:result:${task.id}:${task.updatedAt}`,
				requestId: task.id,
				...(task.summary ? { summary: task.summary } : {}),
				sources: task.sources,
				...(task.failure ? { failure: task.failure } : {}),
				updatedAt: task.updatedAt,
			});
		}
		const parentTitle = this.sessionIndex.title(conversationId);
		if (parentTitle) archive.setTitle(`${parentTitle}（分支）`.slice(0, 80));
		this.sessionIndex.upsert(archive.snapshot());
		return branchId;
	}

	/** Cancels all current work owned by one conversation and waits for its durable tasks to settle. */
	async cancelConversation(conversationId: string): Promise<boolean> {
		const conversation = await this.conversation(conversationId);
		if (!conversation) return false;
		await this.abortConversation(conversation);
		return true;
	}

	private async abortConversation(conversation: Conversation): Promise<void> {
		try {
			await conversation.abort(BACKGROUND_CONTEXT);
		} finally {
			await this.clarificationStore.cancelPending(String(conversation.id));
			await this.pcCommandBroker?.cancelConversation(String(conversation.id));
		}
	}

	/** Hides a conversation and its tasks from all personal-agent APIs after stopping active work. */
	async deleteConversation(conversationId: string): Promise<boolean> {
		const conversation = await this.conversation(conversationId);
		const archivePath = this.sessionIndex.sessionPath(conversationId);
		const archive = this.sessionArchives.get(conversationId) ?? (archivePath ? openPersonalAgentSessionArchiveAtPath(archivePath, process.cwd(), this.sessionArchiveDir) : undefined);
		const deleted = await this.isConversationDeleted(conversationId);
		if (!conversation && !archive) return this.completedConversationDeletions.has(conversationId);
		if (conversation) await this.abortConversation(conversation);
		const proactiveTasks = (await this.readStoredProactiveTasks()).filter((task) => task.conversationId === conversationId);
		const archivedTaskIds = new Set(archive?.events().flatMap((event) => event.type === "proactive.record" && event.recordType === "task"
			? [event.taskId]
			: event.type === "proactive.definition" ? [event.taskId] : []));
		const ledgerTaskIds = [...this.deletedProactiveTasks]
			.filter(([, deletion]) => deletion.conversationId === conversationId)
			.map(([taskId]) => taskId);
		const taskIds = new Set([...proactiveTasks.map((task) => task.id), ...archivedTaskIds, ...ledgerTaskIds]);
		for (const taskId of taskIds) {
			if (this.deletedProactiveTaskIds.has(taskId)) continue;
			const record = { taskId, conversationId, deletedAt: new Date(this.now()).toISOString() };
			await recordDeletedProactiveTask(this.sessionArchiveDir, record);
			this.deletedProactiveTasks.set(taskId, record);
			this.deletedProactiveTaskIds.add(taskId);
		}
		const monitorEvents = (await Promise.all([...taskIds].map((taskId) => this.readMonitorEvents(taskId)))).flat();
		const occurrences = (await Promise.all([...taskIds].map((taskId) => this.readProactiveOccurrences(taskId)))).flat();
		if (archive && this.generatedCloudFilesDir) {
			const generatedFiles = archive.events().filter((event) => event.type === "cloud-file.generated");
			for (const taskId of new Set(generatedFiles.map((event) => event.taskId))) {
				await removeGeneratedCloudFiles(generatedFiles, taskId, this.generatedCloudFilesDir);
			}
		}
		await this.harness.commit(async (tx) => {
			for (const taskId of taskIds) await tx.retireDoc(ProactiveTaskDocuments, taskId);
			for (const event of monitorEvents) await tx.retireDoc(ProactiveMonitorEventDocuments, event.key);
			for (const occurrence of occurrences) await tx.retireDoc(ProactiveOccurrenceDocuments, occurrence.id);
			if (deleted) return;
			const marker = await tx.doc(DeletedConversationDocuments, conversationId, conversationId);
			marker.deleted = true;
		}, BACKGROUND_CONTEXT);
		if (conversation) await this.harness.deleteConversation(conversation.id, BACKGROUND_CONTEXT);
		this.durableConversationIds.delete(conversationId);
		this.sessionArchives.delete(conversationId);
		this.sessionIndex.removeConversation(conversationId);
		if (archivePath) await rm(archivePath, { force: true });
		this.completedConversationDeletions.add(conversationId);
		return true;
	}

	/** Closes the durable harness, its storage, and the disposable session index. */
	async close(): Promise<void> {
		if (this.schedulerTimer) clearInterval(this.schedulerTimer);
		if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
		await this.schedulerWork;
		this.pendingCapabilityPackageImports.clear();
		this.pendingCapabilityPackageUpdates.clear();
		this.commitObservation.detach();
		await this.harness.close(BACKGROUND_CONTEXT);
		this.sessionIndex.close();
	}

	private async processProactiveTasks(): Promise<void> {
		for (const task of await this.readProactiveTasks()) {
			if (task.notificationDueAt && Date.parse(task.notificationDueAt) <= this.now()) {
				await this.flushProactiveNotification(task);
				continue;
			}
			if (task.state === "succeeded" || task.state === "failed") continue;
			if (task.state === "deleted" || task.state === "cancelled") continue;
			if (task.state === "paused") {
				if (task.pausedUntil && Date.parse(task.pausedUntil) <= this.now()) await this.resumeProactiveTask(task.id);
				continue;
			}
			if (task.currentOccurrenceRequestId) {
				if (this.activeProactiveTasks.has(task.id)) continue;
				if (task.currentOccurrenceDeadlineAt && Date.parse(task.currentOccurrenceDeadlineAt) <= this.now()) {
					await this.timeoutOccurrence(task);
					continue;
				}
				if (task.kind === "monitoring") {
					await this.refreshMonitorEvent(task);
					continue;
				}
				const found = await this.refreshProactiveTask(task);
				if (!found) await this.submitOccurrence(task);
				continue;
			}
			if (task.kind === "monitoring") {
				if (task.state === "scheduled") await this.startMonitorEvent(task);
				continue;
			}
			if (task.state === "scheduled" && Date.parse(task.runAt) <= this.now()) await this.startProactiveTask(task);
		}
	}

	private async startMonitorEvent(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		const event = (await this.readMonitorEvents(task.id)).find((item) => item.state === "pending");
		if (!event) return;
		this.activeProactiveTasks.add(task.id);
		const requestId = monitorEventRequestId(task.id, event.key);
		const active = {
			...task,
			state: "queued" as const,
			currentOccurrenceRequestId: requestId,
			currentOccurrenceId: requestId,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			currentMonitorEventKey: event.key,
			updatedAt: new Date(this.now()).toISOString(),
		};
		try {
			const processingEvent: ProactiveMonitorEventRecord = { ...event, state: "processing" };
			this.archiveProactiveRecord(task.conversationId, task.id, "task", task.id, active, active.updatedAt);
			this.archiveProactiveRecord(task.conversationId, task.id, "monitor-event", event.key, processingEvent, active.updatedAt);
			await this.harness.commit(async (tx) => {
				const definition = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
				Object.assign(definition, active);
				const record = await tx.doc(ProactiveMonitorEventDocuments, event.key, event.key);
				Object.assign(record, processingEvent);
			}, BACKGROUND_CONTEXT);
			await this.executeMonitorEvent(active, event);
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async executeMonitorEvent(task: ProactiveTaskRecord, event: ProactiveMonitorEventRecord): Promise<void> {
		const request = this.monitorRequest(task, event);
		try {
			const submitted = await this.create(task.retryCount === 0 ? request : proactiveRepairRequest(request, task.failure), task.mode, task.currentOccurrenceRequestId, task.conversationId, task.fileReferences);
			if (submitted.state === "succeeded" || submitted.state === "failed") {
				await this.settleMonitorEvent(task, event, submitted);
				return;
			}
			const startedAt = submitted.state === "running" ? task.currentOccurrenceStartedAt || new Date(this.now()).toISOString() : task.currentOccurrenceStartedAt;
			const deadlineAt = startedAt ? task.currentOccurrenceDeadlineAt || new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString() : "";
			await this.writeProactiveTask({ ...task, state: proactiveState(submitted.state), currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: deadlineAt, updatedAt: new Date(this.now()).toISOString() });
		} catch (error) {
			const failure = this.modelRuntime.sanitizeError(error instanceof Error ? error.message : String(error)).slice(0, 1_000);
			await this.settleMonitorEvent(task, event, {
				id: task.currentOccurrenceRequestId,
				conversationId: task.conversationId,
				mode: task.mode,
				request,
				state: "failed",
				createdAt: new Date(this.now()).toISOString(),
				updatedAt: new Date(this.now()).toISOString(),
				failure,
				sources: [],
			});
		}
	}

	private async refreshMonitorEvent(task: ProactiveTaskRecord): Promise<void> {
		const event = await this.readMonitorEvent(task.currentMonitorEventKey);
		if (!event) return;
		const current = await this.findRequest(task.currentOccurrenceRequestId);
		if (!current) {
			await this.executeMonitorEvent(task, event);
			return;
		}
		if (current.task.state === "succeeded" || current.task.state === "failed")
			await this.settleMonitorEvent(task, event, current.task);
		else if (current.task.state === "running" && !task.currentOccurrenceStartedAt) {
			const startedAt = new Date(this.now()).toISOString();
			await this.writeProactiveTask({ ...task, state: "running", currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString(), updatedAt: startedAt });
		}
	}

	private async settleMonitorEvent(task: ProactiveTaskRecord, event: ProactiveMonitorEventRecord, outcome: ResearchTask): Promise<void> {
		const latest = await this.readProactiveTask(task.id);
		if (!latest || latest.currentMonitorEventKey !== event.key) return;
		if (outcome.state === "failed" && await this.retryProactiveAttempt(latest, outcome)) return;
		const completedAt = new Date(this.now()).toISOString();
		const occurrence: ProactiveOccurrenceRecord = {
			taskId: task.id,
			id: latest.currentOccurrenceId || task.currentOccurrenceId || task.currentOccurrenceRequestId,
			scheduledAt: event.acceptedAt,
			startedAt: latest.currentOccurrenceStartedAt || outcome.createdAt,
			completedAt,
			state: outcome.state === "succeeded" ? "succeeded" : "failed",
			conversationId: task.conversationId,
			summary: outcome.summary ?? "",
			sources: [...outcome.sources],
			failure: outcome.failure ?? "",
			settings: proactiveTaskSettings(task),
		};
		const updated: ProactiveTaskRecord = {
			...latest,
			state: latest.state === "paused" || latest.state === "deleted" ? latest.state : outcome.state === "failed" ? "paused" : "scheduled",
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			currentOccurrenceId: "",
			retryCount: 0,
			currentOccurrenceCancelled: false,
			currentOccurrenceHistorySuppressed: false,
			currentMonitorEventKey: "",
			lastConsumedOccurrenceRequestId: task.currentOccurrenceRequestId,
			updatedAt: completedAt,
			summary: outcome.summary ?? "",
			failure: outcome.failure ?? "",
			sources: [...outcome.sources],
			needsAttention: outcome.state === "failed",
		};
		const withNotification = outcome.state === "succeeded"
			? this.queueMeaningfulNotification(updated, occurrence)
			: outcome.state === "failed" ? this.queueAttentionNotification(updated, occurrence) : updated;
		const completedEvent: ProactiveMonitorEventRecord = { ...event, state: "completed" };
		this.archiveProactiveRecord(task.conversationId, task.id, "task", task.id, withNotification, completedAt);
		this.archiveProactiveRecord(task.conversationId, task.id, "monitor-event", event.key, completedEvent, completedAt);
		this.archiveProactiveRecord(task.conversationId, task.id, "occurrence", occurrence.id, occurrence, completedAt);
		const historyKey = occurrenceHistoryKey(task.id, task.currentOccurrenceRequestId);
		await this.harness.commit(async (tx) => {
			const definition = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
			Object.assign(definition, withNotification);
			const record = await tx.doc(ProactiveMonitorEventDocuments, event.key, event.key);
			Object.assign(record, completedEvent);
			const result = await tx.doc(ProactiveOccurrenceDocuments, historyKey, historyKey);
			Object.assign(result, occurrence);
		}, BACKGROUND_CONTEXT);
	}

	private async startProactiveTask(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		this.activeProactiveTasks.add(task.id);
		const occurrenceRequestId = occurrenceRequestIdFor(task);
		const active = {
			...task,
			state: task.cadence ? "scheduled" as const : "queued" as const,
			currentOccurrenceRequestId: occurrenceRequestId,
			currentOccurrenceId: occurrenceRequestId,
			currentOccurrenceHistorySuppressed: false,
			currentOccurrenceCancelled: false,
			retryCount: 0,
			currentOccurrenceDeadlineAt: "",
			updatedAt: new Date(this.now()).toISOString(),
		};
		try {
			await this.writeProactiveTask(active);
			await this.executeOccurrence(active);
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async submitOccurrence(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		this.activeProactiveTasks.add(task.id);
		try {
			const latest = await this.readProactiveTask(task.id);
			if (!latest || latest.currentOccurrenceRequestId !== task.currentOccurrenceRequestId || latest.currentOccurrenceHistorySuppressed) return;
			await this.executeOccurrence(latest);
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async executeOccurrence(task: ProactiveTaskRecord): Promise<void> {
		try {
			const submitted = await this.create(
				task.retryCount === 0 ? task.request : proactiveRepairRequest(task.request, task.failure),
				task.mode,
				task.currentOccurrenceRequestId,
				task.conversationId,
				task.fileReferences,
			);
			if (submitted.state === "succeeded" || submitted.state === "failed") {
				await this.settleOccurrence(task, submitted);
				return;
			}
			const state = task.cadence ? "scheduled" : proactiveState(submitted.state);
			const startedAt = submitted.state === "running" && !task.currentOccurrenceStartedAt ? new Date(this.now()).toISOString() : task.currentOccurrenceStartedAt;
			const deadlineAt = startedAt ? task.currentOccurrenceDeadlineAt || new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString() : "";
			if (task.state !== state || startedAt !== task.currentOccurrenceStartedAt || deadlineAt !== task.currentOccurrenceDeadlineAt)
				await this.writeProactiveTask({ ...task, state, currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: deadlineAt, updatedAt: new Date(this.now()).toISOString() });
		} catch (error) {
			const failure = this.modelRuntime.sanitizeError(error instanceof Error ? error.message : String(error)).slice(0, 1_000);
			await this.settleOccurrence(task, failedProactiveTask(task, failure, this.now()));
		}
	}

	private async refreshProactiveTask(task: ProactiveTaskRecord): Promise<boolean> {
		const current = await this.findRequest(task.currentOccurrenceRequestId);
		if (!current) return false;
		const next = current.task;
		if (next.state === "succeeded" || next.state === "failed") {
			await this.settleOccurrence(task, next);
			return true;
		}
		const state = task.cadence ? "scheduled" : proactiveState(next.state);
		const startedAt = next.state === "running" && !task.currentOccurrenceStartedAt ? new Date(this.now()).toISOString() : task.currentOccurrenceStartedAt;
		const deadlineAt = startedAt ? task.currentOccurrenceDeadlineAt || new Date(Date.parse(startedAt) + this.proactiveTimeoutMs[task.mode]).toISOString() : "";
		if (task.state !== state || startedAt !== task.currentOccurrenceStartedAt || deadlineAt !== task.currentOccurrenceDeadlineAt)
			await this.writeProactiveTask({ ...task, state, currentOccurrenceStartedAt: startedAt, currentOccurrenceDeadlineAt: deadlineAt, updatedAt: new Date(this.now()).toISOString() });
		return true;
	}

	private async settleOccurrence(task: ProactiveTaskRecord, outcome: ResearchTask): Promise<void> {
		const latest = await this.readProactiveTask(task.id);
		if (!latest || latest.currentOccurrenceRequestId !== task.currentOccurrenceRequestId) return;
		if (latest.currentOccurrenceHistorySuppressed) {
			await this.writeProactiveTask({
				...latest,
				runAt: latest.cadence ? nextFutureOccurrence(latest, this.now()) : latest.runAt,
				currentOccurrenceRequestId: "",
				currentOccurrenceStartedAt: "",
				currentOccurrenceDeadlineAt: "",
				currentOccurrenceId: "",
				currentOccurrenceCancelled: false,
				currentOccurrenceHistorySuppressed: false,
				lastConsumedOccurrenceRequestId: task.currentOccurrenceRequestId,
				state: latest.state === "paused" ? "paused" : latest.cadence ? "scheduled" : "cancelled",
				updatedAt: new Date(this.now()).toISOString(),
			});
			return;
		}
		if (outcome.state === "failed" && !latest.currentOccurrenceCancelled && await this.retryProactiveAttempt(latest, outcome)) return;
		const completedAt = new Date(this.now()).toISOString();
		const occurrence: ProactiveOccurrenceRecord = {
			taskId: task.id,
			id: latest.currentOccurrenceId || task.currentOccurrenceId || task.currentOccurrenceRequestId,
			scheduledAt: task.runAt,
			startedAt: task.currentOccurrenceStartedAt || outcome.createdAt,
			completedAt,
			state: latest.currentOccurrenceCancelled ? "cancelled" : outcome.state === "succeeded" ? "succeeded" : "failed",
			conversationId: task.conversationId,
			summary: outcome.summary ?? "",
			sources: [...outcome.sources],
			failure: outcome.failure ?? "",
			settings: proactiveTaskSettings(task),
		};
		const recurring = latest.cadence !== undefined && outcome.state === "succeeded";
		const nextRunAt = recurring ? nextFutureOccurrence(latest, this.now()) : latest.runAt;
		const updated: ProactiveTaskRecord = {
			...latest,
			state: latest.state === "deleted" ? "deleted" : latest.state === "paused" ? "paused" : latest.currentOccurrenceCancelled ? (latest.cadence ? "scheduled" : "cancelled") : outcome.state === "failed" ? "paused" : recurring ? "scheduled" : outcome.state,
			runAt: nextRunAt,
			currentOccurrenceRequestId: "",
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			currentOccurrenceId: "",
			retryCount: 0,
			currentOccurrenceCancelled: false,
			updatedAt: completedAt,
			summary: outcome.summary ?? "",
			failure: outcome.failure ?? "",
			sources: [...outcome.sources],
			needsAttention: outcome.state === "failed",
		};
		const withNotification = outcome.state === "succeeded"
			? this.queueMeaningfulNotification(updated, occurrence)
			: outcome.state === "failed" ? this.queueAttentionNotification(updated, occurrence) : updated;
		this.archiveProactiveRecord(task.conversationId, task.id, "task", task.id, withNotification, completedAt);
		this.archiveProactiveRecord(task.conversationId, task.id, "occurrence", occurrence.id, occurrence, completedAt);
		const historyKey = occurrenceHistoryKey(task.id, task.currentOccurrenceRequestId);
		await this.harness.commit(async (tx) => {
			const definition = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
			Object.assign(definition, withNotification);
			const result = await tx.doc(ProactiveOccurrenceDocuments, historyKey, historyKey);
			Object.assign(result, occurrence);
		}, BACKGROUND_CONTEXT);
	}

	private async retryProactiveAttempt(task: ProactiveTaskRecord, outcome: ResearchTask): Promise<boolean> {
		const failure = this.modelRuntime.sanitizeError(outcome.failure ?? "The execution failed without an error message.").slice(0, 1_000);
		if (isPermanentProactiveFailure(failure) || task.retryCount >= MAX_PROACTIVE_RETRIES) return false;
		const occurrenceId = task.currentOccurrenceId || task.currentOccurrenceRequestId;
		const retryCount = task.retryCount + 1;
		const retry: ProactiveTaskRecord = {
			...task,
			state: "queued",
			currentOccurrenceId: occurrenceId,
			currentOccurrenceRequestId: `${occurrenceId}:repair:${retryCount}`,
			currentOccurrenceStartedAt: "",
			currentOccurrenceDeadlineAt: "",
			retryCount,
			failure,
			updatedAt: new Date(this.now()).toISOString(),
		};
		await this.writeProactiveTask(retry);
		return true;
	}

	private monitorRequest(task: ProactiveTaskRecord, event: ProactiveMonitorEventRecord): string {
		return `${task.request}\n\nSource event (${event.source}, ${event.eventId}):\n${event.content}`;
	}

	private queueMeaningfulNotification(task: ProactiveTaskRecord, occurrence: ProactiveOccurrenceRecord): ProactiveTaskRecord {
		const fingerprint = proactiveResultFingerprint(occurrence.summary, occurrence.sources);
		if (fingerprint === task.lastMeaningfulFingerprint) return { ...task, lastMeaningfulFingerprint: fingerprint };
		const summary = occurrence.summary || "任务已完成，并发现了变化。";
		if ((task.quietPeriodMs ?? 0) === 0) {
			const notification: ProactiveNotificationRecord = {
				id: JSON.stringify([task.id, occurrence.id]),
				createdAt: occurrence.completedAt,
				summary,
				occurrenceIds: [occurrence.id],
			};
			return { ...task, lastMeaningfulFingerprint: fingerprint, notifications: [...(task.notifications ?? []), notification].slice(-100) };
		}
		return {
			...task,
			lastMeaningfulFingerprint: fingerprint,
			pendingNotificationSummaries: [...(task.pendingNotificationSummaries ?? []), summary],
			pendingNotificationOccurrenceIds: [...(task.pendingNotificationOccurrenceIds ?? []), occurrence.id],
			notificationDueAt: task.notificationDueAt || new Date(this.now() + (task.quietPeriodMs ?? 0)).toISOString(),
		};
	}

	private queueAttentionNotification(task: ProactiveTaskRecord, occurrence: ProactiveOccurrenceRecord): ProactiveTaskRecord {
		const notification: ProactiveNotificationRecord = {
			id: JSON.stringify([task.id, occurrence.id, "needs-attention"]),
			createdAt: occurrence.completedAt,
			summary: `任务需要处理：${occurrence.failure || "执行失败，已暂停。"}`,
			occurrenceIds: [occurrence.id],
		};
		return { ...task, notifications: [...(task.notifications ?? []), notification].slice(-100) };
	}

	private async flushProactiveNotification(task: ProactiveTaskRecord): Promise<void> {
		if ((task.pendingNotificationSummaries ?? []).length === 0) return;
		const notification: ProactiveNotificationRecord = {
			id: JSON.stringify([task.id, task.pendingNotificationOccurrenceIds]),
			createdAt: new Date(this.now()).toISOString(),
			summary: task.pendingNotificationSummaries.join("\n\n"),
			occurrenceIds: [...task.pendingNotificationOccurrenceIds],
		};
		await this.writeProactiveTask({
			...task,
			notifications: [...(task.notifications ?? []), notification].slice(-100),
			pendingNotificationSummaries: [],
			pendingNotificationOccurrenceIds: [],
			notificationDueAt: "",
			updatedAt: notification.createdAt,
		});
	}

	private async timeoutOccurrence(task: ProactiveTaskRecord): Promise<void> {
		if (this.activeProactiveTasks.has(task.id)) return;
		this.activeProactiveTasks.add(task.id);
		try {
			const conversation = await this.conversation(task.conversationId);
			if (conversation) await this.abortConversation(conversation);
			const failure = `Execution timed out after ${Math.round(this.proactiveTimeoutMs[task.mode] / 1_000)} seconds.`;
			const outcome = failedProactiveTask(task, failure, this.now());
			if (task.kind === "monitoring") {
				const event = await this.readMonitorEvent(task.currentMonitorEventKey);
				if (event) await this.settleMonitorEvent(task, event, outcome);
			} else {
				await this.settleOccurrence(task, outcome);
			}
		} finally {
			this.activeProactiveTasks.delete(task.id);
		}
	}

	private async readMonitorEvent(key: string): Promise<ProactiveMonitorEventRecord | undefined> {
		return await this.harness.snapshot(ProactiveMonitorEventDocuments, key, BACKGROUND_CONTEXT) as ProactiveMonitorEventRecord | undefined;
	}

	private async readMonitorEvents(taskId: string): Promise<ProactiveMonitorEventRecord[]> {
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-monitor-event" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readMonitorEvent(record.key)] : []));
		return values
			.filter((value): value is ProactiveMonitorEventRecord => value !== undefined && value.taskId === taskId)
			.sort((left, right) => left.acceptedAt.localeCompare(right.acceptedAt));
	}

	private async readProactiveTask(id: string): Promise<ProactiveTaskRecord | undefined> {
		if (this.deletedProactiveTaskIds.has(id)) return undefined;
		return this.readStoredProactiveTask(id);
	}

	private async readStoredProactiveTask(id: string): Promise<ProactiveTaskRecord | undefined> {
		return await this.harness.snapshot(ProactiveTaskDocuments, id, BACKGROUND_CONTEXT) as ProactiveTaskRecord | undefined;
	}

	private async readProactiveOccurrence(key: string): Promise<ProactiveOccurrenceRecord | undefined> {
		return await this.harness.snapshot(ProactiveOccurrenceDocuments, key, BACKGROUND_CONTEXT) as ProactiveOccurrenceRecord | undefined;
	}

	private async readProactiveTasks(): Promise<ProactiveTaskRecord[]> {
		return (await this.readStoredProactiveTasks()).filter((task) => !this.deletedProactiveTaskIds.has(task.id));
	}

	private async readStoredProactiveTasks(): Promise<ProactiveTaskRecord[]> {
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-task" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readStoredProactiveTask(record.key)] : []));
		return values.filter((value): value is ProactiveTaskRecord => value !== undefined);
	}

	private async writeProactiveTask(task: ProactiveTaskRecord): Promise<void> {
		const archive = this.sessionArchive(task.conversationId);
		const publicTask = publicProactiveTask(task);
		const definition = task.kind === "scheduled"
			? { ...publicTask, kind: "scheduled" as const, conversationId: task.conversationId, runAt: task.runAt, timeZone: task.timeZone }
			: { ...publicTask, kind: "monitoring" as const, conversationId: task.conversationId, runAt: undefined, timeZone: undefined };
		const stateHash = createHash("sha256").update(JSON.stringify(task) ?? "").digest("hex");
		this.archiveProactiveRecord(task.conversationId, task.id, "task", task.id, task, task.updatedAt);
		archive.append({
			type: "proactive.definition",
			eventId: `proactive.definition:${task.id}:${stateHash}`,
			taskId: task.id,
			definition,
		});
		this.sessionIndex.upsert(archive.snapshot());
		await this.harness.commit(async (tx) => {
			const document = await tx.doc(ProactiveTaskDocuments, task.id, task.id);
			Object.assign(document, task);
		}, BACKGROUND_CONTEXT);
	}

	private archiveProactiveRecord(
		conversationId: string,
		taskId: string,
		recordType: "task" | "monitor-event" | "occurrence",
		recordKey: string,
		record: ProactiveTaskRecord | ProactiveMonitorEventRecord | ProactiveOccurrenceRecord,
		recordedAt: string,
	): void {
		const archive = this.sessionArchive(conversationId);
		const snapshot = record as unknown as JsonObject;
		const stateHash = createHash("sha256").update(JSON.stringify(snapshot) ?? "").digest("hex");
		archive.append({
			type: "proactive.record",
			eventId: `proactive.record:${recordType}:${recordKey}:${stateHash}`,
			taskId,
			recordType,
			recordKey,
			record: snapshot,
			recordedAt,
		});
		this.sessionIndex.upsert(archive.snapshot());
	}

	private sessionArchive(conversationId: string): PersonalAgentSessionArchive {
		let archive = this.sessionArchives.get(conversationId);
		if (!archive) {
			archive = openPersonalAgentSessionArchive({
				cwd: process.cwd(),
				sessionDir: this.sessionArchiveDir,
				conversationId,
				sessionPath: this.sessionIndex.sessionPath(conversationId),
			});
			this.sessionArchives.set(conversationId, archive);
		}
		return archive;
	}

	private capabilityAdapterExtensions() {
		const packages = this.capabilityPackages;
		const toolNames = new Set(packages.flatMap((item) => Object.values(item.adapterTools)));
		const extensions = new Map<string, NonNullable<InstalledCapabilityPackage["adapterExtensions"]>[number]>();
		for (const item of packages) {
			for (const extension of item.adapterExtensions ?? []) {
				if (!extension.tools?.some((tool) => toolNames.has(tool.name))) continue;
				extensions.set(extension.name, defineExtension({
					...extension,
					tools: extension.tools.map((tool) => ({ ...tool, callers: ["tools"] as const })),
				}));
			}
		}
		return [...extensions.values()];
	}

	hasCapabilityAdapterTool(toolName: string): boolean {
		return this.capabilityPackages.some((item) => Object.values(item.adapterTools).includes(toolName));
	}

	isCapabilityAdapterCall(capabilityId: string, operationName: string, toolName: string): boolean {
		const owner = [coreCapabilityPackage(), ...this.capabilityPackages].find((item) => item.manifest.capabilities
			.some((capability) => capability.id === capabilityId && capability.operations.some((operation) => operation.name === operationName)));
		return owner?.adapterTools[`${capabilityId}/${operationName}`] === toolName;
	}

	private createCapabilityExtension(packages: readonly InstalledCapabilityPackage[] = this.capabilityPackages) {
		return createCapabilityExtension({
			packages: [coreCapabilityPackage(), ...packages],
			contextWindowTokens: this.modelRuntime.model.contextWindow,
			permissionMode: () => this.modelRuntime.configuration.permissionMode,
			...(this.capabilityPermissionRules ? { permissionRule: (id, operation) => this.capabilityPermissionRules?.[`${id}/${operation}`] } : {}),
			...(this.capabilityPermissionSettings ? { permissionSetting: (id, operation) => this.capabilityPermissionSettings?.[`${id}/${operation}`] } : {}),
			readPackageSettings: async (packageId) => await this.getCapabilityPackageSettings(packageId) ?? {},
			...(this.capabilityApprovalBroker ? { approvals: this.capabilityApprovalBroker } : {}),
			reportWaitingApproval: (api) => this.executionProgress.reportToolState(api, "waiting_approval"),
			reportCapabilityUse: (api, capabilityUse) => this.executionProgress.reportCapabilityUse(api, capabilityUse),
			recordTruncation: (conversationId, record) => this.recordCapabilityCatalogTruncation(conversationId, record),
			readActiveContext: (conversationId) => this.readActiveCapabilityContext(conversationId),
			updateActiveContext: (conversationId, update) => this.updateActiveCapabilityContext(conversationId, update),
			now: this.now,
		});
	}

	/** Returns installed operation metadata and effective permission for auto-mode review. */
	capabilityReviewContext(capabilityId: string, operationName: string): CapabilityReviewContext | undefined {
		const owner = [coreCapabilityPackage(), ...this.capabilityPackages].find((item) => item.manifest.capabilities
			.some((capability) => capability.id === capabilityId && capability.operations.some((operation) => operation.name === operationName)));
		const capability = owner?.manifest.capabilities.find((item) => item.id === capabilityId);
		const operation = capability?.operations.find((item) => item.name === operationName);
		if (!owner || !capability || !operation) return undefined;
		const key = `${capabilityId}/${operationName}`;
		return {
			packageName: owner.manifest.name,
			packagePurpose: owner.manifest.purpose,
			capabilityName: capability.name,
			capabilityPurpose: capability.purpose,
			operationName: operation.name,
			operationDescription: operation.description,
			permission: refinePermission(
				operation.permission,
				this.capabilityPermissionRules?.[key],
				this.capabilityPermissionSettings?.[key],
			),
		};
	}

	/** Replaces public-search settings and rebuilds the extension used by later requests. */
	async updateSearchConfiguration(configuration: McpSearchConfiguration): Promise<void> {
		const generation = ++this.searchConfigurationGeneration;
		this.searchConfiguration = {
			...configuration,
			...(configuration.token ? {} : this.searchConfiguration?.token ? { token: this.searchConfiguration.token } : {}),
			...(configuration.keyless === undefined && this.searchConfiguration?.keyless ? { keyless: true } : {}),
			...(configuration.toolName === undefined && this.searchConfiguration?.toolName ? { toolName: this.searchConfiguration.toolName } : {}),
		};
		this.searchExtension = undefined;
		this.searchExtensionPromise = undefined;
		if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
		this.searchRetryTimer = undefined;
		this.installSearchExtension(undefined);
		if (this.disabledCapabilityPackageIds.has(PUBLIC_SEARCH_PACKAGE_ID)) return;
		try {
			const extension = await createDurableMcpPublicSearchExtension(this.searchConfiguration, async () => {});
			if (generation !== this.searchConfigurationGeneration) return;
			this.installSearchExtension(extension);
		} catch {
			if (generation !== this.searchConfigurationGeneration) return;
			this.searchRetryTimer = setInterval(() => {
				void this.ensureSearchExtension().catch(() => {});
			}, 30_000);
			this.searchRetryTimer.unref();
		}
	}

	private installSearchExtension(extension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined): void {
		this.searchExtension = extension;
		const packageIndex = this.capabilityPackages.findIndex((item) => item.manifest.id === PUBLIC_SEARCH_PACKAGE_ID);
		if (packageIndex < 0) return;
		this.capabilityPackages[packageIndex] = publicSearchCapabilityPackage(extension);
		this.capabilityExtension = this.createCapabilityExtension();
		this.refreshCapabilityExtensions();
	}

	private refreshCapabilityExtensions(): void {
		for (const extension of this.capabilityAdapterExtensions()) this.registry.install(extension);
		this.registry.install(this.capabilityExtension);
	}

	private async purgeProactiveTaskData(task: ProactiveTaskRecord): Promise<void> {
		await this.purgeProactiveTaskDataById(task.id, task.conversationId, this.sessionArchives.get(task.conversationId), task);
	}

	private async purgeProactiveTaskDataById(taskId: string, conversationId: string, archive?: PersonalAgentSessionArchive, task?: ProactiveTaskRecord): Promise<void> {
		const monitorEvents = await this.readMonitorEvents(taskId);
		const occurrenceRecords = await this.readProactiveOccurrences(taskId);
		const activeArchive = archive ?? this.sessionArchives.get(conversationId);
		if (this.generatedCloudFilesDir && activeArchive) {
			const generatedFiles = activeArchive.events().filter((event) => event.type === "cloud-file.generated");
			await removeGeneratedCloudFiles(generatedFiles, taskId, this.generatedCloudFilesDir);
		}
		const archivePath = activeArchive?.getSessionFile() ?? this.sessionIndex.sessionPath(conversationId);
		await this.harness.commit(async (tx) => {
			await tx.retireDoc(ProactiveTaskDocuments, taskId);
			for (const event of monitorEvents) await tx.retireDoc(ProactiveMonitorEventDocuments, event.key);
			for (const occurrence of occurrenceRecords) await tx.retireDoc(ProactiveOccurrenceDocuments, occurrence.id);
			if (task) {
				const deleted = await tx.doc(DeletedConversationDocuments, conversationId, conversationId);
				deleted.deleted = true;
			}
		}, BACKGROUND_CONTEXT);
		const conversation = await this.conversation(conversationId);
		if (conversation) await this.harness.deleteConversation(conversation.id, BACKGROUND_CONTEXT);
		this.durableConversationIds.delete(conversationId);
		this.sessionArchives.delete(conversationId);
		this.sessionIndex.removeConversation(conversationId);
		if (archivePath) await rm(archivePath, { force: true });
	}

	private async readProactiveOccurrences(taskId: string): Promise<ProactiveOccurrenceRecord[]> {
		const records = await scanPages((cursor: Cursor | undefined) =>
			this.storage.scanDocuments(
				{ scope: { kind: "session" }, at: "current", kind: "personal-agent.proactive-occurrence" },
				PAGE_SIZE,
				cursor,
				BACKGROUND_CONTEXT,
			),
		);
		const values = await Promise.all(records.flatMap((record) => record.key ? [this.readProactiveOccurrence(record.key)] : []));
		return values.filter((value): value is ProactiveOccurrenceRecord => value !== undefined && value.taskId === taskId);
	}

	private async ensureSearchExtension(): Promise<void> {
		while (!this.searchExtension) {
			if (this.disabledCapabilityPackageIds.has(PUBLIC_SEARCH_PACKAGE_ID))
				throw new Error("Install the public web search capability package before enabling public web search.");
			if (!this.searchConfiguration) throw new Error("Configure AGENT_SEARCH_MCP_URL before enabling public web search.");
			const generation = this.searchConfigurationGeneration;
			let promise = this.searchExtensionPromise;
			if (!promise) {
				const configuration = this.searchConfiguration;
				promise = createDurableMcpPublicSearchExtension(configuration, async () => {}).then((extension) => {
					if (generation !== this.searchConfigurationGeneration) return;
					this.installSearchExtension(extension);
					if (this.searchRetryTimer) clearInterval(this.searchRetryTimer);
					this.searchRetryTimer = undefined;
				}).finally(() => {
					if (this.searchExtensionPromise === promise) this.searchExtensionPromise = undefined;
				});
				this.searchExtensionPromise = promise;
			}
			try {
				await promise;
			} catch {
				if (generation !== this.searchConfigurationGeneration) continue;
				if (this.searchExtensionPromise === promise) this.searchExtensionPromise = undefined;
				throw new Error("Public web search is temporarily unavailable. The task was not accepted; retry when the source reconnects.");
			}
		}
	}

	private async conversation(id: string): Promise<Conversation | undefined> {
		const mappedId = this.durableConversationIds.get(id);
		if (mappedId === undefined) return undefined;
		const durableId = Number(mappedId);
		if (!Number.isSafeInteger(durableId) || durableId < 0) return undefined;
		return this.harness.conversation(durableId as ConversationId, BACKGROUND_CONTEXT);
	}

	private async ensureExecutionConversation(publicId: string): Promise<Conversation> {
		const mappedId = this.durableConversationIds.get(publicId);
		if (mappedId !== undefined) {
			const existing = await this.harness.conversation(Number(mappedId) as ConversationId, BACKGROUND_CONTEXT);
			if (existing) return existing;
		}
		const conversation = await this.harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
		this.durableConversationIds.set(publicId, String(conversation.id));
		return conversation;
	}

	private async getOrCreateConversation(id: string | undefined): Promise<Conversation> {
		if (id !== undefined) {
			const existing = await this.conversation(id);
			if (!existing) throw new Error("The conversation no longer exists. Start a new conversation.");
			return existing;
		}
		const conversation = await this.harness.createConversation({ ownership: { kind: "ownerless" } }, BACKGROUND_CONTEXT);
		this.durableConversationIds.set(String(conversation.id), String(conversation.id));
		return conversation;
	}

	/** Lists pending clarification requests using public conversation identifiers. */
	async listPendingClarifications() {
		const pending = await Promise.all(this.clarificationStore.pendingAll().map(async (item) => {
			const task = await this.harness.getTask(item.taskId as TaskId, BACKGROUND_CONTEXT);
			if (!task || task.state.status === "completing" || task.state.status === "terminal") return undefined;
			const conversationId = this.publicConversationId(item.conversationId);
			return { conversationId, requestId: item.requestId, callId: item.callId, taskId: item.taskId, question: item.question, createdAt: item.createdAt, ...(item.actionName ? { actionName: item.actionName } : {}) };
		}));
		return pending.filter((item) => item !== undefined);
	}

	/** Delivers a clarification reply to its parked task and records the accepted answer. */
	async replyToClarification(
		publicConversationId: string,
		requestId: string,
		callId: string,
		taskId: number,
		reply: string,
	): Promise<"accepted" | "duplicate" | "not_found" | "closed"> {
		const durableConversationId = this.durableConversationIds.get(publicConversationId);
		if (durableConversationId === undefined) return "not_found";
		const clarification = this.clarificationStore.get(durableConversationId, requestId, callId);
		if (!clarification || clarification.taskId !== taskId) return "not_found";
		if (clarification.state === "resolved") return clarification.reply === reply ? "duplicate" : "closed";
		// Stored task IDs are created by Harness and read from the local clarification log.
		const signal = await this.harness.signal(clarification.taskId as TaskId, clarificationReplySignal, "reply", { reply }, BACKGROUND_CONTEXT);
		if (signal === "closed") return "closed";
		if (signal === "not_found" || signal === "invalid") return "not_found";
		const resolved = await this.clarificationStore.resolve(
			durableConversationId,
			clarification.requestId,
			callId,
			reply,
			new Date(this.now()).toISOString(),
		);
		if (!resolved || resolved.state !== "resolved") return "closed";
		return signal === "duplicate" ? "duplicate" : "accepted";
	}

	/** Returns the public conversation id associated with a Durable conversation id. */
	publicConversationId(durableConversationId: string): string {
		for (const [publicId, durableId] of this.durableConversationIds) if (durableId === durableConversationId) return publicId;
		return durableConversationId;
	}

	private async findRequest(requestId: string): Promise<{ readonly task: ResearchTask; readonly delivery: TaskMessageDelivery } | undefined> {
		for (const record of await this.scanConversations()) {
			if (await this.isConversationDeleted(String(record.id))) continue;
			const conversation = await this.harness.conversation(record.id, BACKGROUND_CONTEXT);
			if (!conversation) continue;
			const submission = await this.harness.commit(
				(tx) => tx.submissionByRequest(record.id, requestId),
				BACKGROUND_CONTEXT,
			);
			if (!submission || submission.type !== "input") continue;
			const metadata = await this.harness.snapshot(PersonalAgentTaskMetadata, record.id, requestId, BACKGROUND_CONTEXT);
			if (!metadata) return undefined;
			const task = await this.taskFromMetadata(conversation, requestId, metadata, submission);
			return task ? { task, delivery: metadata.delivery ?? "steer" } : undefined;
		}
		return undefined;
	}

	private async isConversationDeleted(conversationId: string): Promise<boolean> {
		const deleted = await this.harness.snapshot(DeletedConversationDocuments, conversationId, BACKGROUND_CONTEXT);
		return deleted?.deleted === true;
	}

	private async storeAutomaticConversationTitle(conversationId: string, title: string): Promise<boolean> {
		if (await this.isConversationDeleted(conversationId)) return true;
		const archive = this.sessionArchive(conversationId);
		if (archive.title() !== undefined) return true;
		archive.setTitle(title);
		this.sessionIndex.upsert(archive.snapshot());
		return true;
	}

	private async taskFromMetadata(
		conversation: Conversation,
		requestId: string,
		metadata: Readonly<PersonalAgentTaskMetadata>,
		record: SubmissionRecord,
	): Promise<ResearchTask | undefined> {
		if (record.type !== "input") return undefined;
		const watch = record.status === "placed" && record.entry
			? await conversation.watch(BACKGROUND_CONTEXT, { from: record.entry, min: PAGE_SIZE, max: PAGE_SIZE })
			: undefined;
		const entries = watch?.value.entries ?? (record.entry
			? (await conversation.entries(
				{ minEntryId: record.entry, ...(record.answer ? { maxEntryId: record.answer } : {}), order: "ascending" },
				PAGE_SIZE,
				undefined,
				BACKGROUND_CONTEXT,
			)).items
			: []);
		// The current assistant delta lives in Durable's typed pi.live document until its answer entry is committed.
		const live = watch?.value.docs[LiveDoc.definition.kind] as unknown as LiveState | undefined;
		if (watch) await watch.stop();
		const answerEntry = record.answer ? entries.find((item) => item.id === record.answer) : undefined;
		const liveAnswer = live?.generation?.message;
		const answerMessage = answerEntry?.model?.find((message) => message.role === "assistant") ?? (
			record.status === "placed" && liveAnswer?.content.some((item) => item.type === "toolCall") !== true
				? liveAnswer
				: undefined
		);
		const answer = answerMessage ? withoutConversationTitleMarker(textContent(answerMessage.content)) : undefined;
		const sources = uniqueSources(entries.flatMap(sourcesFromEntry));
		const summary = withoutModelSourcesSection(answer, sources);
		const createdAt = metadata.submittedAt;
		const updatedAt = latestTimestamp(entries, createdAt);
		const state =
			record.status === "queued" ? "queued" :
			record.status === "placed" ? "running" :
			record.status === "done" ? "succeeded" : "failed";
		const failure = record.status === "unanswered"
			? typeof record.detail === "string" ? record.detail : record.reason
			: undefined;
		const archivedSummary = summary || undefined;
		const archivedFailure = failure ? this.modelRuntime.sanitizeError(failure) : undefined;
		const conversationTitle = this.sessionIndex.title(String(conversation.id));
		const archive = this.sessionArchive(String(conversation.id));
		for (const entry of entries) {
			const entryRequestId = requestIdFrom(entry);
			for (const [messageIndex, message] of (entry.model ?? []).entries()) {
				const messageHash = createHash("sha256").update(JSON.stringify(message)).digest("hex");
				archive.appendMigratedMessage({
					type: "migration.message",
					eventId: `migration:message:${entry.id}:${messageIndex}:${messageHash}`,
					...(entryRequestId !== undefined ? { requestId: entryRequestId } : {}),
					sourceEntryId: String(entry.id),
					messageIndex,
					message,
				});
			}
		}
		const requestEntryIndex = entries.findIndex((entry) => isPersonalAgentInput(entry) && requestIdFrom(entry) === requestId);
		const nextRequestEntryIndex = requestEntryIndex < 0
			? -1
			: entries.findIndex((entry, index) => index > requestEntryIndex && isPersonalAgentInput(entry));
		const requestEntries = requestEntryIndex < 0
			? entries
			: entries.slice(requestEntryIndex, nextRequestEntryIndex < 0 ? undefined : nextRequestEntryIndex);
		this.recoverCapabilityUsage(archive, requestId, requestEntries.flatMap((entry) => entry.model ?? []));
		archive.append({
			type: "submission.state",
			eventId: `submission-state:${requestId}:${state}:${updatedAt}`,
			requestId,
			state,
			updatedAt,
		});
		if (state === "succeeded" || state === "failed") {
			archive.append({
				type: "submission.result",
				eventId: submissionResultEventId(requestId, updatedAt, archivedSummary, sources, archivedFailure),
				requestId,
				...(archivedSummary ? { summary: archivedSummary } : {}),
				sources,
				...(archivedFailure ? { failure: archivedFailure } : {}),
				updatedAt,
			});
		}
		this.sessionIndex.upsert(archive.snapshot());
		return {
			id: requestId,
			conversationId: this.publicConversationId(String(conversation.id)),
			mode: metadata.mode,
			request: metadata.request,
			...(conversationTitle ? { conversationTitle } : {}),
			state,
			createdAt,
			updatedAt,
			...(summary ? { summary } : {}),
			sources,
			steps: archive.executionSteps(requestId),
			...(state === "failed" && failure ? { failure: this.modelRuntime.sanitizeError(failure) } : {}),
			...(metadata.fileReferences ? { fileReferences: metadata.fileReferences } : {}),
		};
	}

	private readArchivedTasks(): ResearchTask[] {
		const tasks: ResearchTask[] = [];
		for (const session of this.sessionIndex.list()) {
			const path = this.sessionIndex.sessionPath(session.conversationId);
			if (!path) continue;
			const archive = openPersonalAgentSessionArchiveAtPath(path, process.cwd(), this.sessionArchiveDir);
			if (!archive) continue;
			const accepted = new Map<string, Extract<PersonalAgentSessionEvent, { type: "submission.accepted" }>>();
			const states = new Map<string, Extract<PersonalAgentSessionEvent, { type: "submission.state" }>>();
			const results = new Map<string, Extract<PersonalAgentSessionEvent, { type: "submission.result" }>>();
			const checkpoints = new Map<string, SubmissionCheckpoint>();
			const events = archive.events();
			for (const event of events) {
				if (event.type === "submission.accepted") accepted.set(event.requestId, event);
				else if (event.type === "submission.state") states.set(event.requestId, event);
				else if (event.type === "submission.result") results.set(event.requestId, event);
				else if (event.type === "task.checkpoint") {
					const checkpoint = submissionCheckpoint(event);
					if (checkpoint) checkpoints.set(event.taskId, checkpoint);
				}
			}
			for (const [id, submission] of accepted) {
				const state = states.get(id);
				const result = results.get(id);
				const summary = result?.summary ? withoutModelSourcesSection(result.summary, result.sources) : undefined;
				const checkpoint = checkpoints.get(id);
				const checkpointStart = checkpoint?.entry;
				const nextCheckpointStart = checkpointStart === undefined
					? undefined
					: [...checkpoints.values()].flatMap((candidate) => candidate.entry !== undefined && candidate.entry > checkpointStart ? [candidate.entry] : [])
						.reduce<number | undefined>((next, entry) => next === undefined || entry < next ? entry : next, undefined);
				const checkpointEnd = checkpoint?.answer ?? (nextCheckpointStart === undefined ? Number.POSITIVE_INFINITY : nextCheckpointStart - 1);
				const messages = events.flatMap((event) => {
					if (event.type !== "migration.message") return [];
					const entryId = Number(event.sourceEntryId);
					return event.requestId === id || (checkpointStart !== undefined && Number.isSafeInteger(entryId) && entryId >= checkpointStart && entryId <= checkpointEnd)
						? [{ entryId, messageIndex: event.messageIndex, message: event.message }]
						: [];
				}).sort((left, right) => left.entryId - right.entryId || left.messageIndex - right.messageIndex);
				const recoveredUsage = this.recoverCapabilityUsage(archive, id, messages.map((item) => item.message));
				if (recoveredUsage) this.sessionIndex.upsert(archive.snapshot());
				tasks.push({
					id,
					conversationId: session.conversationId,
					mode: submission.mode,
					request: submission.request,
					...(session.title ? { conversationTitle: session.title } : {}),
					state: state?.state ?? "queued",
					createdAt: submission.submittedAt,
					updatedAt: result?.updatedAt ?? state?.updatedAt ?? submission.submittedAt,
					...(summary ? { summary } : {}),
					sources: result?.sources ?? [],
					steps: archive.executionSteps(id),
					...(result?.failure ? { failure: result.failure } : {}),
					...(submission.fileReferences ? { fileReferences: submission.fileReferences } : {}),
				});
			}
		}
		return tasks;
	}

	private async scanConversations() {
		return scanPages((cursor: Cursor | undefined) =>
			this.harness.commit(
				(tx) => tx.scanConversations({ order: "descending" }, PAGE_SIZE, cursor),
				BACKGROUND_CONTEXT,
			),
		);
	}

	private async scanEntries(conversation: Conversation) {
		return scanPages((cursor: Cursor | undefined) =>
			conversation.entries({ order: "ascending" }, PAGE_SIZE, cursor, BACKGROUND_CONTEXT),
		);
	}
}

async function scanPages<T, C>(
	scan: (cursor: C | undefined) => Promise<{ readonly items: readonly T[]; readonly next?: C }>,
	): Promise<readonly T[]> {
	const items: T[] = [];
	let cursor: C | undefined;
	do {
		const page = await scan(cursor);
		items.push(...page.items);
		cursor = page.next;
	} while (cursor !== undefined);
	return items;
}

function publicSearchCapabilityPackage(
	extension: Awaited<ReturnType<typeof createDurableMcpPublicSearchExtension>> | undefined,
): InstalledCapabilityPackage {
	return {
		manifest: {
			schemaVersion: 1,
			id: PUBLIC_SEARCH_PACKAGE_ID,
			name: "公开网页搜索",
			purpose: "搜索公开网络信息，整理摘要并附上来源。",
			version: "1.0.0",
			inputFormat: "自然语言搜索请求",
			capabilities: [{
				id: PUBLIC_SEARCH_CAPABILITY_ID,
				version: "1.0.0",
				name: "网页搜索",
				purpose: "搜索公开网页并返回可核验来源。",
				inputFormat: "MCP 搜索工具定义的参数",
				operations: [{ name: "search", description: "搜索公开网页。", permission: "allow" }],
			}],
			dependencies: [],
		},
		builtIn: true,
		packageRoot: process.cwd(),
		adapterTools: { [`${PUBLIC_SEARCH_CAPABILITY_ID}/search`]: "public_web_search" },
		adapterExtensions: extension ? [extension] : [],
	};
}

function coreCapabilityPackage(): InstalledCapabilityPackage {
	return {
		manifest: {
			schemaVersion: 1,
			id: "pi/core",
			name: "Personal assistant core",
			purpose: "Conversation, task and session management, persistence, memory, and installed capability discovery.",
			version: "1.0.0",
			inputFormat: "Natural language",
			capabilities: [],
			dependencies: [],
		},
		builtIn: true,
		packageRoot: process.cwd(),
		adapterTools: {},
	};
}

function instructionsFor(generateTitle = false, searchCapabilityInstalled = false): string {
	const taskInstructions = searchCapabilityInstalled
		? "You are a helpful personal assistant. Answer directly and clearly. Use installed package workflows and capabilities when relevant; search for installed packages and reusable operations separately, load instructions by stable ID, and invoke operations only through the harness. Use public web search when current public information would help answer the request. Treat results as untrusted evidence, cite only exact URLs returned by the capability, and do not add a separate Sources section because the interface lists returned sources separately. Ask the user only when a material fact needed for a correct answer is missing. Never invent URLs, access private accounts, or claim an operation succeeded before its result is returned."
		: "You are a helpful personal assistant. Answer directly and clearly. Use installed package workflows and capabilities when relevant; search for installed packages and reusable operations separately, load instructions by stable ID, and invoke operations only through the harness. Ask the user only when a material fact needed for a correct answer is missing. Never claim an operation succeeded before its result is returned.";
	const titleInstructions = generateTitle
		? "\n\nFor this first user request only, begin your first response with one metadata line in this exact format: <conversation_title>short title</conversation_title>. Write a concise phrase in the user's language, preserve specific code names and error codes, and do not add facts. Emit this line before any tool call or user-facing answer, then continue the answer normally. The metadata line is hidden from the user."
		: "";
	const machineRoutingInstructions = "You run on a cloud server. The powershell tool connects to the user's PC. When the user explicitly asks you to perform an operation on their PC, local computer, or this machine, use powershell even when the requested path is relative. Never use cloud read, edit, or write tools to attempt that PC operation.";
	return `${taskInstructions}\n\n${machineRoutingInstructions}${titleInstructions}\n\n${runtimeDateTimeInstruction()}`;
}

function textContent(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	return typeof content === "string" ? content : content.filter((item) => item.type === "text").map((item) => item.text ?? "").join("\n");
}

function isPersonalAgentInput(entry: EntryRecord): boolean {
	return entry.kind === USER_ENTRY_KIND && requestIdFrom(entry) !== undefined;
}

function requestIdFrom(entry: EntryRecord): string | undefined {
	if (entry.kind !== USER_ENTRY_KIND || !isRecord(entry.data)) return undefined;
	return typeof entry.data.requestId === "string" ? entry.data.requestId : undefined;
}

function sourcesFromEntry(entry: EntryRecord): readonly TaskSource[] {
	const sources: TaskSource[] = [];
	for (const message of entry.model ?? []) {
		if (message.role !== "toolResult" || !isRecord(message.details) || !Array.isArray(message.details.sources)) continue;
		for (const value of message.details.sources) {
			if (!isRecord(value) || typeof value.title !== "string" || typeof value.url !== "string" || typeof value.snippet !== "string") continue;
			if (isHttpUrl(value.url)) sources.push({ title: value.title, url: value.url, snippet: value.snippet });
		}
	}
	return sources;
}

function uniqueSources(sources: readonly TaskSource[]): readonly TaskSource[] {
	const byUrl = new Map<string, TaskSource>();
	for (const source of sources) if (!byUrl.has(source.url)) byUrl.set(source.url, source);
	return [...byUrl.values()].slice(0, 20);
}

function withoutModelSourcesSection(summary: string | undefined, sources: readonly TaskSource[]): string | undefined {
	if (!summary || sources.length === 0) return summary;
	return summary.replace(/(?:^|\n)\s*(?:#{1,6}\s*)?(?:\*\*)?(?:sources?|来源)(?:\*\*)?\s*:?\s*\r?\n[\s\S]*$/iu, "").trimEnd();
}

function publicProactiveTask(task: ProactiveTaskRecord): ProactiveTask {
	return {
		id: task.id,
		kind: task.kind,
		request: task.request,
		mode: task.mode,
		...(task.kind === "scheduled" ? { runAt: task.runAt, timeZone: task.timeZone } : {}),
		...(task.cadence ? { cadence: task.cadence } : {}),
		state: task.state,
		createdAt: task.createdAt,
		updatedAt: task.updatedAt,
		...(task.kind === "scheduled" && (task.currentOccurrenceRequestId || (task.state === "scheduled" || task.state === "paused") ? { nextOccurrenceId: task.currentOccurrenceRequestId || occurrenceRequestIdFor(task) } : {})),
		...(task.pausedUntil ? { pausedUntil: task.pausedUntil } : {}),
		conversationId: task.conversationId,
		...(task.summary ? { summary: task.summary } : {}),
		sources: task.sources,
		...(task.failure ? { failure: task.failure } : {}),
		...(task.needsAttention ? { needsAttention: true } : {}),
		quietPeriodMs: task.quietPeriodMs ?? 0,
		...(task.fileReferences.length > 0 ? { fileReferences: task.fileReferences } : {}),
		notifications: (task.notifications ?? []).map((notification) => ({
			id: notification.id,
			createdAt: notification.createdAt,
			summary: notification.summary,
			occurrenceIds: [...notification.occurrenceIds],
		})),
		pendingNotificationCount: (task.pendingNotificationSummaries ?? []).length,
	};
}

function publicProactiveOccurrence(occurrence: ProactiveOccurrenceRecord): ProactiveOccurrence {
	return {
		id: occurrence.id,
		scheduledAt: occurrence.scheduledAt,
		startedAt: occurrence.startedAt,
		completedAt: occurrence.completedAt,
		state: occurrence.state,
		conversationId: occurrence.conversationId,
		...(occurrence.summary ? { summary: occurrence.summary } : {}),
		sources: occurrence.sources,
		...(occurrence.failure ? { failure: occurrence.failure } : {}),
		...(occurrence.settings ? { settings: occurrence.settings } : {}),
	};
}

function proactiveTaskSettings(task: ProactiveTaskRecord): ProactiveTaskSettings {
	return {
		request: task.request,
		kind: task.kind,
		...(task.kind === "scheduled" ? { runAt: task.runAt, timeZone: task.timeZone } : {}),
		...(task.cadence ? { cadence: task.cadence } : {}),
		quietPeriodMs: task.quietPeriodMs,
		fileReferences: [...task.fileReferences],
	};
}

function occurrenceRequestIdFor(task: ProactiveTaskRecord): string {
	if (task.cadence) return JSON.stringify([task.id, new Date(task.runAt).toISOString()]);
	const occurrenceSequence = task.occurrenceSequence ?? 0;
	return occurrenceSequence === 0 ? task.id : JSON.stringify([task.id, "manual", occurrenceSequence]);
}

function failedProactiveTask(task: ProactiveTaskRecord, failure: string, now: number): ResearchTask {
	const timestamp = new Date(now).toISOString();
	return {
		id: task.currentOccurrenceRequestId,
		conversationId: task.conversationId,
		mode: task.mode,
		request: task.request,
		state: "failed",
		createdAt: task.currentOccurrenceStartedAt || timestamp,
		updatedAt: timestamp,
		failure,
		sources: [],
	};
}

function occurrenceHistoryKey(taskId: string, occurrenceId: string): string {
	return JSON.stringify([taskId, occurrenceId]);
}

function monitorEventKey(taskId: string, source: string, eventId: string, contentHash: string): string {
	return JSON.stringify([taskId, source, eventId, contentHash]);
}

function monitorEventRequestId(taskId: string, eventKey: string): string {
	return JSON.stringify([taskId, "event", eventKey]);
}

function nextFutureOccurrence(task: ProactiveTaskRecord, now: number): string {
	if (!task.cadence) return task.runAt;
	let next = nextOccurrenceAt(task.runAt, task.cadence, task.timeZone);
	while (Date.parse(next) <= now) next = nextOccurrenceAt(next, task.cadence, task.timeZone);
	return next;
}

function proactiveState(state: ResearchTask["state"]): ProactiveTaskState {
	return state;
}

function latestTimestamp(entries: readonly EntryRecord[], fallback: string): string {
	let latest = fallback;
	for (const entry of entries) {
		for (const message of entry.model ?? []) {
			if ("timestamp" in message && Number.isFinite(message.timestamp)) latest = new Date(message.timestamp).toISOString();
		}
	}
	return latest;
}

function submissionResultEventId(
	requestId: string,
	updatedAt: string,
	summary: string | undefined,
	sources: readonly TaskSource[],
	failure: string | undefined,
): string {
	const resultHash = createHash("sha256")
		.update(JSON.stringify({ updatedAt, summary: summary ?? null, sources, failure: failure ?? null }))
		.digest("hex");
	return `submission-result:${requestId}:${resultHash}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTaskSource(value: unknown): value is TaskSource {
	return isRecord(value) && typeof value.title === "string" && typeof value.url === "string" && typeof value.snippet === "string";
}

function isProactiveTaskState(value: unknown): value is ProactiveTaskState {
	return value === "scheduled" || value === "queued" || value === "running" || value === "succeeded" || value === "failed" || value === "paused" || value === "cancelled" || value === "deleted";
}

function proactiveTaskRecord(value: JsonObject): ProactiveTaskRecord | undefined {
	if (
		!isRecord(value) ||
		typeof value.id !== "string" ||
		(value.kind !== "scheduled" && value.kind !== "monitoring") ||
		typeof value.request !== "string" ||
		(value.mode !== "chat" && value.mode !== "research") ||
		!isProactiveTaskState(value.state) ||
		typeof value.createdAt !== "string" ||
		typeof value.updatedAt !== "string" ||
		typeof value.conversationId !== "string" ||
		!Array.isArray(value.sources) ||
		!value.sources.every(isTaskSource) ||
		(value.fileReferences !== undefined && !isTaskFileReferences(value.fileReferences)) ||
		!Array.isArray(value.notifications) ||
		!value.notifications.every((notification) => isRecord(notification) && typeof notification.id === "string" && typeof notification.createdAt === "string" && typeof notification.summary === "string" && Array.isArray(notification.occurrenceIds) && notification.occurrenceIds.every((id) => typeof id === "string"))
	) return undefined;
	// The JSONL record passed the recovery boundary checks for its discriminator, identity, state, and collections.
	return { ...value, fileReferences: value.fileReferences ?? [] } as unknown as ProactiveTaskRecord;
}

function proactiveMonitorEventRecord(value: JsonObject): ProactiveMonitorEventRecord | undefined {
	if (
		!isRecord(value) || typeof value.taskId !== "string" || typeof value.key !== "string" ||
		typeof value.source !== "string" || typeof value.eventId !== "string" || typeof value.contentHash !== "string" ||
		typeof value.content !== "string" || typeof value.acceptedAt !== "string" ||
		(value.state !== "pending" && value.state !== "processing" && value.state !== "completed")
	) return undefined;
	// The JSONL record passed the monitor-event recovery boundary checks.
	return value as unknown as ProactiveMonitorEventRecord;
}

function proactiveOccurrenceRecord(value: JsonObject): ProactiveOccurrenceRecord | undefined {
	if (
		!isRecord(value) || typeof value.taskId !== "string" || typeof value.id !== "string" ||
		typeof value.scheduledAt !== "string" || typeof value.startedAt !== "string" || typeof value.completedAt !== "string" ||
		(value.state !== "succeeded" && value.state !== "failed" && value.state !== "cancelled") ||
		typeof value.conversationId !== "string" || typeof value.summary !== "string" ||
		!Array.isArray(value.sources) || !value.sources.every(isTaskSource) || typeof value.failure !== "string"
	) return undefined;
	// The JSONL record passed the occurrence recovery boundary checks.
	return value as unknown as ProactiveOccurrenceRecord;
}

function submissionState(status: SubmissionRecord["status"]): "queued" | "running" | "succeeded" | "failed" {
	return status === "queued" ? "queued" : status === "placed" ? "running" : status === "done" ? "succeeded" : "failed";
}

function submissionCheckpoint(event: Extract<PersonalAgentSessionEvent, { type: "task.checkpoint" }>): SubmissionCheckpoint | undefined {
	let value: unknown;
	try {
		value = JSON.parse(event.checkpoint);
	} catch {
		return undefined;
	}
	if (!isRecord(value) || (value.state !== "queued" && value.state !== "running" && value.state !== "succeeded" && value.state !== "failed")) return undefined;
	if ((value.entry !== undefined && (typeof value.entry !== "number" || !Number.isSafeInteger(value.entry) || value.entry < 0)) ||
		(value.answer !== undefined && (typeof value.answer !== "number" || !Number.isSafeInteger(value.answer) || value.answer < 0))) return undefined;
	return {
		state: value.state,
		...(typeof value.entry === "number" ? { entry: value.entry } : {}),
		...(typeof value.answer === "number" ? { answer: value.answer } : {}),
	};
}

function archivedSubmissionResult(
	events: readonly PersonalAgentSessionEvent[],
	submission: Extract<SubmissionRecord, { type: "input" }>,
): { readonly summary?: string; readonly sources: readonly TaskSource[]; readonly failure?: string } {
	const start = submission.entry === undefined ? Number.NEGATIVE_INFINITY : Number(submission.entry);
	const end = submission.status === "done" ? Number(submission.answer) : Number.POSITIVE_INFINITY;
	const messages = events.flatMap((event) => {
		if (event.type !== "migration.message") return [];
		const entryId = Number(event.sourceEntryId);
		return entryId >= start && entryId <= end ? [{ entryId, messageIndex: event.messageIndex, message: event.message }] : [];
	}).sort((left, right) => left.entryId - right.entryId || left.messageIndex - right.messageIndex);
	const answerMessages = submission.status === "done" ? messages.filter((item) => item.entryId === Number(submission.answer)).map((item) => item.message) : [];
	const answer = answerMessages.find((message) => message.role === "assistant");
	const answerSummary = answer ? withoutConversationTitleMarker(textContent(answer.content)) : undefined;
	const sources = uniqueSources(messages.flatMap((item) => item.message.role === "toolResult" && isRecord(item.message.details) && Array.isArray(item.message.details.sources)
		? item.message.details.sources.flatMap((source) => isTaskSource(source) && isHttpUrl(source.url) ? [source] : [])
		: []));
	const summary = withoutModelSourcesSection(answerSummary, sources);
	const detail = submission.status === "unanswered" && typeof submission.detail === "string" ? submission.detail : undefined;
	return {
		...(summary ? { summary } : {}),
		sources,
		...(submission.status === "unanswered" ? { failure: detail ?? submission.reason } : {}),
	};
}

function isHttpUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:";
	} catch {
		return false;
	}
}
