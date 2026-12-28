// HTTP task API and server lifecycle for the personal agent.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { access, readdir, rm, writeFile } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import type { CreateProactiveTaskRequest, CreateTaskRequest, ProactiveTask, ProactiveSourceEventRequest, ResearchTask, RuntimeConfiguration, UpdateProactiveTaskRequest } from "../shared/contracts.ts";
import { createModelRuntime, publicEndpoint, type ModelRuntime } from "./model.ts";
import { readMcpSearchConfiguration } from "./search.ts";
import { DurableTaskService, openDurableTaskService, type DurableTaskServiceOptions } from "./durable-tasks.ts";
import { PcCommandBroker, type PcCommand, type PcCommandResult } from "./pc-companion.ts";
import { looksLikeSecret } from "./pc-companion-tool.ts";
import { normalizeConversationTitle } from "./conversation-title.ts";
import { isTaskFileReferences } from "./task-file-references.ts";
import { isStableId } from "./capabilities/manifest.ts";
import { isCapabilityPackageSettings } from "./capabilities/package-settings.ts";
import { loadCapabilityMarkets } from "./capabilities/market-catalog.ts";
import { fetchGitHubCapabilityPackage } from "./capabilities/github-package-source.ts";
import { clearRuntimeEnvironmentSettings, clearRuntimeEnvironmentValues, writeRuntimeEnvironmentSettings } from "./model-settings-store.ts";
import { PersonalAgentWorkerPool } from "./worker-pool.ts";
import { PersonalAgentCoordinator } from "./coordinator.ts";
import { CoordinatorOnboardingStore, type CoordinatorOnboardingInput } from "./coordinator-onboarding.ts";

const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_PACKAGE_IMPORT_REQUEST_BYTES = 23 * 1024 * 1024;
const CREDENTIAL_PROXY_PLACEHOLDER = "credential-proxy-placeholder";
const ACCOUNT_DELETE_CONFIRMATION = "注销账户";
const STREAM_POLL_INTERVAL_MS = 50;

type AccountResetGate = { inProgress: boolean };

export type PersonalAgentServerOptions = {
	readonly hostname?: string;
	readonly port?: number;
	readonly env?: NodeJS.ProcessEnv;
	readonly taskService?: DurableTaskService;
	readonly taskServiceOptions?: Pick<DurableTaskServiceOptions, "now" | "schedulerIntervalMs" | "proactiveTimeoutMs" | "capabilityPackages" | "availableCapabilityPackages" | "capabilityPermissionRules" | "capabilityPermissionSettings" | "capabilityPackageFetcher" | "actionClassifier" | "memoryDir" | "capabilityPackageDir" | "workerTaskDelegation">;
	readonly modelRuntime?: ModelRuntime;
	readonly authorize?: (request: IncomingMessage) => boolean | Promise<boolean>;
	readonly pcCommandBroker?: PcCommandBroker;
	readonly pcCompanionToken?: string;
	readonly staticAssets?: Readonly<Partial<Record<"index.html" | "app.js" | "markdown-it.min.js" | "style.css" | "schedule.svg" | "plugins.svg" | "settings.svg" | "permission-classifier.svg" | "account-danger.svg" | "delete.svg" | "edit.svg" | "memory-suggestion.svg" | "branch.svg" | "pi-logo.jpg", string | Uint8Array>>>;
	readonly onBackgroundError?: (error: unknown) => void;
};

export type PersonalAgentServer = {
	readonly host: string;
	readonly port: number;
	readonly configuration: RuntimeConfiguration;
	close(): Promise<void>;
};

/** Starts the personal agent task API using injectable storage, execution, and authorization boundaries. */
export async function startPersonalAgentServer(
	options: PersonalAgentServerOptions = {},
): Promise<PersonalAgentServer> {
	const env = options.env ?? process.env;
	const credentialProxyOnly = env.AGENT_CREDENTIAL_PROXY_ONLY === "true";
	if (credentialProxyOnly) validateCredentialProxyEnvironment(env);
	const hostname = options.hostname ?? "127.0.0.1";
	const modelRuntime = options.modelRuntime ?? createModelRuntime(env);
	const modelEnvironmentFile = env.AGENT_ENV_FILE_PATH?.trim()
		? resolve(env.AGENT_ENV_FILE_PATH)
		: resolve(process.cwd(), ".env");
	const pcCompanionToken = options.pcCompanionToken ?? env.AGENT_PC_COMPANION_TOKEN?.trim();
	const pcCommandBroker = options.pcCommandBroker ?? (pcCompanionToken ? new PcCommandBroker() : undefined);
	const approvalBroker = pcCommandBroker ?? new PcCommandBroker();
	const ownsTaskService = options.taskService === undefined;
	const tasks = options.taskService ?? await openDurableTaskService(
		modelRuntime,
		readMcpSearchConfiguration(env),
		{
			...(env.AGENT_STORAGE_PATH ? { storagePath: env.AGENT_STORAGE_PATH } : {}),
			...(env.AGENT_SESSION_ARCHIVE_DIR ? { sessionArchiveDir: env.AGENT_SESSION_ARCHIVE_DIR } : {}),
			...(env.AGENT_MEMORY_DIR ? { memoryDir: env.AGENT_MEMORY_DIR } : {}),
			...(env.AGENT_CAPABILITY_PACKAGE_DIR ? { capabilityPackageDir: env.AGENT_CAPABILITY_PACKAGE_DIR } : {}),
			...(env.AGENT_CLOUD_OUTPUT_DIR ? { generatedCloudFilesDir: env.AGENT_CLOUD_OUTPUT_DIR } : {}),
			...(pcCommandBroker ? { pcCommandBroker } : {}),
			...options.taskServiceOptions,
			capabilityApprovalBroker: approvalBroker,
		},
	);
	const workerCount = Number.parseInt(env.AGENT_WORKER_COUNT ?? "0", 10);
	const coordinatorStateDirectory = env.AGENT_COORDINATOR_STATE_DIR ?? resolve(process.cwd(), "state", "coordinator");
	const workerPool = !env.AGENT_WORKER_ID && Number.isSafeInteger(workerCount) && workerCount > 0
		? await PersonalAgentWorkerPool.open({
			workers: configuredWorkers(workerCount, env.AGENT_WORKER_DOMAINS),
			stateDirectory: coordinatorStateDirectory,
			env: { ...env, AGENT_WORKER_COUNT: "0" },
		})
		: undefined;
	let onboarding: CoordinatorOnboardingStore;
	let coordinator: PersonalAgentCoordinator | undefined;
	const coordinators = new Map<string, PersonalAgentCoordinator>();
	try {
		onboarding = await CoordinatorOnboardingStore.open(coordinatorStateDirectory);
		let primaryConversationDeleted = false;
		try { await access(resolve(coordinatorStateDirectory, "coordinator-overview.deleted")); primaryConversationDeleted = true; } catch {}
		coordinator = workerPool && !primaryConversationDeleted ? await PersonalAgentCoordinator.open(coordinatorStateDirectory, workerPool, modelRuntime, () => tasks.listMemories(), onboarding) : undefined;
		if (coordinator) coordinators.set(coordinator.conversationId, coordinator);
		if (workerPool) for (const file of await readdir(coordinatorStateDirectory)) {
			const match = /^main-conversation-([a-f0-9-]+)\.json$/u.exec(file);
			if (match) {
				const id = `main-conversation-${match[1]}`;
				coordinators.set(id, await PersonalAgentCoordinator.open(coordinatorStateDirectory, workerPool, modelRuntime, () => tasks.listMemories(), onboarding, Date.now, id));
			}
		}
	} catch (error) {
		await workerPool?.close();
		if (ownsTaskService) await tasks.close();
		throw error;
	}
	const authorize = options.authorize ?? loopbackOnly;
	const accountReset: AccountResetGate = { inProgress: false };
	const server = createServer((request, response) => {
		void handleRequest(request, response, tasks, modelRuntime, authorize, options.staticAssets ?? {}, pcCommandBroker, approvalBroker, pcCompanionToken, env.AGENT_CAPABILITY_MARKETS, modelEnvironmentFile, credentialProxyOnly, options.taskServiceOptions?.capabilityPackageFetcher ?? fetch, workerPool, coordinator, coordinators, onboarding, accountReset, env).catch(
			(error: unknown) => {
				if (response.headersSent) {
					response.destroy(error instanceof Error ? error : undefined);
					return;
				}
				writeJson(response, 500, { error: "The server could not complete this request." });
			},
		);
	});
	try {
		await new Promise<void>((resolveListen, rejectListen) => {
			server.once("error", rejectListen);
			server.listen(options.port ?? 0, hostname, () => {
				server.off("error", rejectListen);
				resolveListen();
			});
		});
	} catch (error) {
		await workerPool?.close();
		if (ownsTaskService) await tasks.close();
		throw error;
	}
	const address = server.address() as AddressInfo;
	return {
		host: hostname,
		port: address.port,
		get configuration() { return modelRuntime.configuration; },
		close: async () => {
			await closeServer(server);
			await workerPool?.close();
			if (ownsTaskService) await tasks.close();
		},
	};
}

async function handleRequest(
	request: IncomingMessage,
	response: ServerResponse,
	tasks: DurableTaskService,
	modelRuntime: ModelRuntime,
	authorize: (request: IncomingMessage) => boolean | Promise<boolean>,
	staticAssets: PersonalAgentServerOptions["staticAssets"],
	pcCommandBroker: PcCommandBroker | undefined,
	approvalBroker: PcCommandBroker,
	pcCompanionToken: string | undefined,
	capabilityMarketConfiguration: string | undefined,
	modelEnvironmentFile: string,
	credentialProxyOnly: boolean,
	capabilityPackageFetcher: typeof fetch,
	workerPool: PersonalAgentWorkerPool | undefined,
	coordinator: PersonalAgentCoordinator | undefined,
	coordinators: Map<string, PersonalAgentCoordinator>,
	onboarding: CoordinatorOnboardingStore,
	accountReset: AccountResetGate,
	runtimeEnvironment: NodeJS.ProcessEnv,
): Promise<void> {
	const url = new URL(request.url ?? "/", "http://localhost");
	if (
		(request.method === "GET" || request.method === "HEAD") &&
		serveStatic(request.method, url.pathname, response, staticAssets ?? {})
	)
		return;
	if (!url.pathname.startsWith("/api/")) return writeJson(response, 404, { error: "Not found." });
	if (url.pathname.startsWith("/api/companion/")) {
		if ((!pcCommandBroker && !workerPool) || !pcCompanionToken) return writeJson(response, 503, { error: "PC companion is not configured." });
		if (!authorizedCompanion(request, pcCompanionToken)) return writeJson(response, 401, { error: "The PC companion is not authenticated." });
		if (request.method === "GET" && url.pathname === "/api/companion/health") {
			response.writeHead(204, { "Cache-Control": "no-store" });
			response.end();
			return;
		}
		if (request.method === "GET" && url.pathname === "/api/companion/commands/next") {
			const timeoutMs = companionWaitTimeout(url.searchParams.get("timeoutMs"));
			const command = workerPool
				? await nextCompanionCommand(workerPool, pcCommandBroker!, timeoutMs)
				: await pcCommandBroker!.next(timeoutMs);
			return writeJson(response, 200, command ?? null);
		}
		const resultPath = /^\/api\/companion\/commands\/([^/]+)\/result$/u.exec(url.pathname);
		if (request.method === "POST" && resultPath) {
			let commandId: string;
			try {
				commandId = decodeURIComponent(resultPath[1]!);
			} catch {
				return writeJson(response, 400, { error: "Invalid command id." });
			}
			let input: unknown;
			try {
				input = await readRequest(request);
			} catch (error) {
				return writeJson(response, 400, { error: errorText(error) });
			}
			if (!isPcCommandResult(input)) return writeJson(response, 400, { error: "Provide a valid command result." });
			const workerReport = workerPool ? await workerPool.reportPcCommand(commandId, input) : "unknown";
			const reported = workerReport === "unknown" ? pcCommandBroker!.report(commandId, input) : workerReport;
			return reported === "accepted"
				? writeJson(response, 202, { accepted: true })
				: reported === "duplicate"
					? writeJson(response, 200, { accepted: true, duplicate: true })
					: reported === "conflict"
						? writeJson(response, 409, { error: "A different result was already recorded for this command." })
						: writeJson(response, 404, { error: "Command is no longer pending." });
		}
		const processPath = /^\/api\/companion\/processes\/([^/]+)$/u.exec(url.pathname);
		if (request.method === "POST" && processPath) {
			let processId: string;
			try {
				processId = decodeURIComponent(processPath[1]!);
			} catch {
				return writeJson(response, 400, { error: "Invalid process id." });
			}
			let input: unknown;
			try {
				input = await readRequest(request);
			} catch (error) {
				return writeJson(response, 400, { error: errorText(error) });
			}
			if (!isPcCommandResult(input) || input.processId !== processId)
				return writeJson(response, 400, { error: "Provide a valid process update for this process id." });
			const workerUpdated = workerPool ? await workerPool.updatePcProcess(processId, input) : false;
			const updated = workerUpdated || pcCommandBroker!.updateProcess(processId, input) === "accepted";
			return writeJson(response, updated ? 202 : 404, {});
		}
		const ackPath = /^\/api\/companion\/commands\/([^/]+)\/ack$/u.exec(url.pathname);
		if (request.method === "POST" && ackPath) {
			let commandId: string;
			try {
				commandId = decodeURIComponent(ackPath[1]!);
			} catch {
				return writeJson(response, 400, { error: "Invalid command id." });
			}
			const workerAcknowledged = workerPool ? await workerPool.acknowledgePcCommand(commandId) : false;
			const acknowledged = workerAcknowledged || pcCommandBroker!.acknowledge(commandId);
			return writeJson(response, acknowledged ? 204 : 404, {});
		}
		return writeJson(response, 404, { error: "Not found." });
	}
	if (!(await authorize(request))) return writeJson(response, 401, { error: "Sign in to use this personal agent." });
	if (accountReset.inProgress) return writeJson(response, 503, { error: "Account data deletion is in progress." });
	if (request.method === "DELETE" && url.pathname === "/api/account") {
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (!isAccountDeleteRequest(input)) return writeJson(response, 400, { error: "Enter the account deletion confirmation phrase." });
		accountReset.inProgress = true;
		try {
			await clearRuntimeEnvironmentSettings(modelEnvironmentFile);
			const primaryCoordinator = coordinator ?? (workerPool
				? await PersonalAgentCoordinator.open(runtimeEnvironment.AGENT_COORDINATOR_STATE_DIR ?? resolve(process.cwd(), "state", "coordinator"), workerPool, modelRuntime, () => tasks.listMemories(), onboarding)
				: undefined);
			for (const item of coordinators.values()) if (item !== primaryCoordinator) await item.delete();
			if (primaryCoordinator) await primaryCoordinator.clearAccountData();
			else await onboarding.clear();
			coordinators.clear();
			if (primaryCoordinator) coordinators.set(primaryCoordinator.conversationId, primaryCoordinator);
			await rm(resolve(runtimeEnvironment.AGENT_COORDINATOR_STATE_DIR ?? resolve(process.cwd(), "state", "coordinator"), "coordinator-overview.deleted"), { force: true });
			await workerPool?.clearAccountData();
			await tasks.clearAccountData();
			modelRuntime.clearPersonalSettings();
			clearRuntimeEnvironmentValues(runtimeEnvironment);
			return writeJson(response, 200, { deleted: true });
		} catch {
			return writeJson(response, 500, { error: "Some account data could not be deleted. Retry or contact the service administrator." });
		} finally {
			accountReset.inProgress = false;
		}
	}
	if (request.method === "GET" && url.pathname === "/api/memories") return writeJson(response, 200, await tasks.listMemories());
	if (request.method === "POST" && url.pathname === "/api/coordinator/conversations") {
		if (!workerPool) return writeJson(response, 503, { error: "The coordinator is not configured." });
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (!isCreateCoordinatorConversationRequest(input)) return writeJson(response, 400, { error: "Provide a valid main conversation id." });
		const id = input.conversationId;
		const created = await PersonalAgentCoordinator.open(runtimeEnvironment.AGENT_COORDINATOR_STATE_DIR ?? resolve(process.cwd(), "state", "coordinator"), workerPool, modelRuntime, () => tasks.listMemories(), onboarding, Date.now, id);
		coordinators.set(id, created);
		return writeJson(response, 201, { conversationId: id, title: "新对话", messages: [], tasks: [], summary: "" });
	}
	if (request.method === "GET" && url.pathname === "/api/coordinator/overview") {
		const id = url.searchParams.get("conversationId") ?? PersonalAgentCoordinator.conversationId;
		const selected = coordinators.get(id);
		if (selected) return writeJson(response, 200, await selected.overview());
		if (workerPool) return writeJson(response, 404, { error: "Conversation not found." });
		const messages = await tasks.listConversation(PersonalAgentCoordinator.conversationId);
		const savedOnboarding = onboarding.current();
		return writeJson(response, 200, {
			conversationId: PersonalAgentCoordinator.conversationId,
			title: "主对话",
			messages,
			tasks: [],
			summary: "",
			...(savedOnboarding === undefined ? {} : { onboarding: savedOnboarding }),
		});
	}
	if (request.method === "POST" && url.pathname === "/api/coordinator/onboarding") {
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (!isCoordinatorOnboardingInput(input)) return writeJson(response, 400, { error: "Provide an agent name, user name, and language preferences." });
		return writeJson(response, 200, coordinator ? await coordinator.completeOnboarding(input) : await onboarding.complete(input));
	}
	if (request.method === "POST" && url.pathname === "/api/memories") {
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (!isMemoryCreate(input)) return writeJson(response, 400, { error: "Provide a category and memory content." });
		return writeJson(response, 201, await tasks.createMemory(input));
	}
	if (request.method === "GET" && url.pathname === "/api/memory-proposals") return writeJson(response, 200, await tasks.pendingMemoryProposals());
	const memoryProposalPath = /^\/api\/memory-proposals\/([^/]+)$/u.exec(url.pathname);
	if (memoryProposalPath && request.method === "POST") {
		let id: string;
		try { id = decodeURIComponent(memoryProposalPath[1]!); } catch { return writeJson(response, 400, { error: "Invalid memory proposal id." }); }
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (!isMemoryDecision(input)) return writeJson(response, 400, { error: "Choose save or reject and provide an optional clarification." });
		const changed = input.decision === "save"
			? await tasks.confirmMemoryProposal(id, input.clarification ?? "")
			: await tasks.rejectMemoryProposal(id);
		return changed ? writeJson(response, 200, { changed: true }) : writeJson(response, 404, { error: "Memory proposal is no longer pending." });
	}
	if (request.method === "DELETE" && url.pathname === "/api/memories") {
		await tasks.clearMemories();
		return writeJson(response, 200, { changed: true });
	}
	const memoryPath = /^\/api\/memories\/([^/]+)$/u.exec(url.pathname);
	if (memoryPath) {
		let id: string;
		try { id = decodeURIComponent(memoryPath[1]!); } catch { return writeJson(response, 400, { error: "Invalid memory id." }); }
		if (request.method === "DELETE") return await tasks.deleteMemory(id) ? writeJson(response, 200, { changed: true }) : writeJson(response, 404, { error: "Memory not found." });
		if (request.method === "PUT") {
			let input: unknown;
			try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
			if (!isMemoryUpdate(input)) return writeJson(response, 400, { error: "Provide valid memory fields." });
			return await tasks.updateMemory(id, input) ? writeJson(response, 200, { changed: true }) : writeJson(response, 404, { error: "Memory not found." });
		}
	}
	if (request.method === "GET" && url.pathname === "/api/approvals")
		return writeJson(response, 200, [...approvalBroker.pendingApprovals().map((approval) => ({
			...approval,
			conversationId: tasks.publicConversationId(approval.conversationId),
		})), ...(workerPool ? await workerPool.pendingApprovals() : [])]);
	const approvalPath = /^\/api\/approvals\/([^/]+)$/u.exec(url.pathname);
	if (request.method === "POST" && approvalPath) {
		let commandId: string;
		try {
			commandId = decodeURIComponent(approvalPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid approval id." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isApprovalDecision(input)) return writeJson(response, 400, { error: "Provide the exact command and an approve or reject decision." });
		const workerDecision = workerPool ? await workerPool.decideApproval(commandId, input.command, input.approved) : "unknown";
		const decision = workerDecision === "unknown" ? approvalBroker.decideApproval(commandId, input.command, input.approved) : workerDecision;
		return decision === "accepted"
			? writeJson(response, 202, { accepted: true })
			: decision === "mismatch"
				? writeJson(response, 409, { error: "The command changed after it was shown for approval." })
				: writeJson(response, 404, { error: "Approval request is no longer pending." });
	}
	if (request.method === "GET" && url.pathname === "/api/clarifications")
		return writeJson(response, 200, (await tasks.listPendingClarifications()).map(({ conversationId, requestId, callId, taskId, question, createdAt, actionName }) => ({
			conversationId,
			requestId,
			callId,
			taskId,
			question,
			createdAt,
			...(actionName ? { actionName } : {}),
		})));
	const clarificationPath = /^\/api\/clarifications\/([^/]+)$/u.exec(url.pathname);
	if (request.method === "POST" && clarificationPath) {
		let callId: string;
		try {
			callId = decodeURIComponent(clarificationPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid clarification id." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isClarificationReply(input)) return writeJson(response, 400, { error: "Provide the conversation, request, task, and reply shown on the clarification card." });
		if (looksLikeSecret(input.reply)) return writeJson(response, 400, { error: "Do not enter passwords, API keys, or tokens in a clarification reply." });
		const result = await tasks.replyToClarification(input.conversationId, input.requestId, callId, input.taskId, input.reply.trim());
		return result === "accepted"
			? writeJson(response, 202, { accepted: true })
			: result === "duplicate"
				? writeJson(response, 200, { accepted: true, duplicate: true })
				: result === "closed"
					? writeJson(response, 409, { error: "This clarification is no longer waiting for a reply." })
					: writeJson(response, 404, { error: "Clarification request was not found." });
	}
	if (request.method === "GET" && url.pathname === "/api/config") return writeJson(response, 200, modelRuntime.configuration);
	if (request.method === "PUT" && url.pathname === "/api/permission-mode") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isPermissionModeUpdate(input)) return writeJson(response, 400, { error: "Choose auto or approval mode." });
		try {
			await writeRuntimeEnvironmentSettings(modelEnvironmentFile, { permissionMode: input.permissionMode });
			return writeJson(response, 200, { saved: true, permissionMode: modelRuntime.updatePermissionMode(input.permissionMode).permissionMode });
		} catch {
			return writeJson(response, 500, { error: "Could not save the permission mode." });
		}
	}
	if (request.method === "PUT" && url.pathname === "/api/permission-model-settings") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isModelSettingsUpdate(input)) return writeJson(response, 400, { error: "Provide a classifier model ID, HTTP(S) service address, and a valid API key update." });
		const problem = validateModelSettingsUpdate(input);
		if (problem) return writeJson(response, 400, { error: problem });
		if (credentialProxyOnly && (input.apiKey?.trim() || !isCredentialProxyEndpoint(input.endpoint, "classifier")))
			return writeJson(response, 400, { error: "Classifier credentials are managed by the external proxy." });
		try {
			await writeRuntimeEnvironmentSettings(modelEnvironmentFile, {
				permissionModelId: input.modelId.trim(),
				permissionModelEndpoint: input.endpoint.trim(),
				...(input.apiKey?.trim() ? { permissionModelApiKey: input.apiKey.trim() } : {}),
			});
			const nextConfiguration = modelRuntime.updatePermissionClassifierSettings(input.modelId.trim(), input.endpoint.trim(), input.apiKey?.trim() || undefined);
			return writeJson(response, 200, {
				saved: true,
				restartRequired: false,
				appliedImmediately: true,
				permissionClassifierModelId: nextConfiguration.permissionClassifierModelId,
				permissionClassifierModelEndpoint: nextConfiguration.permissionClassifierModelEndpoint,
				permissionClassifierCredentialConfigured: nextConfiguration.permissionClassifierCredentialConfigured,
			});
		} catch {
			return writeJson(response, 500, { error: "Could not save the permission classifier model settings." });
		}
	}
	if (request.method === "PUT" && url.pathname === "/api/model-settings") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isModelSettingsUpdate(input)) return writeJson(response, 400, { error: "Provide a model ID, HTTP(S) service address, and a valid API key update." });
		const problem = validateModelSettingsUpdate(input);
		if (problem) return writeJson(response, 400, { error: problem });
		if (credentialProxyOnly && (input.apiKey?.trim() || !isCredentialProxyEndpoint(input.endpoint, "model")))
			return writeJson(response, 400, { error: "Model credentials are managed by the external proxy." });
		try {
			await writeRuntimeEnvironmentSettings(modelEnvironmentFile, {
				modelId: input.modelId.trim(),
				modelEndpoint: input.endpoint.trim(),
				...(input.apiKey?.trim() ? { modelApiKey: input.apiKey.trim() } : {}),
			});
			modelRuntime.updateModelSettings(input.modelId.trim(), input.endpoint.trim(), input.apiKey?.trim() || undefined);
			const nextConfiguration = modelRuntime.configuration;
			return writeJson(response, 200, {
				saved: true,
				restartRequired: false,
				appliedImmediately: true,
				modelId: nextConfiguration.modelId,
				modelEndpoint: nextConfiguration.modelEndpoint,
				modelCredentialConfigured: nextConfiguration.modelCredentialConfigured,
			});
		} catch {
			return writeJson(response, 500, { error: "Could not save the model environment file." });
		}
	}
	if (request.method === "PUT" && url.pathname === "/api/search-settings") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isSearchSettingsUpdate(input)) return writeJson(response, 400, { error: "Provide an HTTP(S) MCP service address and an optional replacement API key." });
		const problem = validateSearchSettingsUpdate(input);
		if (problem) return writeJson(response, 400, { error: problem });
		if (credentialProxyOnly && input.apiKey?.trim())
			return writeJson(response, 400, { error: "Search credentials are managed by the external proxy." });
		try {
			await writeRuntimeEnvironmentSettings(modelEnvironmentFile, {
				searchEndpoint: input.endpoint.trim(),
				...(input.apiKey?.trim() ? { searchToken: input.apiKey.trim() } : {}),
			});
			const searchConfiguration = {
				url: input.endpoint.trim(),
				...(input.apiKey?.trim() ? { token: input.apiKey.trim() } : {}),
			};
			modelRuntime.updateSearchSettings(input.endpoint.trim(), input.apiKey?.trim() || undefined);
			await tasks.updateSearchConfiguration(searchConfiguration);
			const nextConfiguration = modelRuntime.configuration;
			return writeJson(response, 200, {
				saved: true,
				restartRequired: false,
				appliedImmediately: true,
				searchEndpoint: nextConfiguration.searchEndpoint,
				searchCredentialConfigured: nextConfiguration.searchCredentialConfigured,
			});
		} catch {
			return writeJson(response, 500, { error: "Could not save the search environment settings." });
		}
	}
	if (request.method === "GET" && url.pathname === "/api/capability-markets")
		return writeJson(response, 200, await loadCapabilityMarkets(capabilityMarketConfiguration));
	if (request.method === "POST" && url.pathname === "/api/capability-package-imports/local") {
		let input: unknown;
		try {
			input = await readRequest(request, MAX_PACKAGE_IMPORT_REQUEST_BYTES);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isLocalCapabilityPackageImport(input)) return writeJson(response, 400, { error: "Provide the local capability package ZIP as base64 data." });
		if (input.archiveBase64.length > 22 * 1024 * 1024 || !isBase64(input.archiveBase64))
			return writeJson(response, 413, { error: "Package ZIP must be valid base64 and no larger than 16 MiB." });
		try {
			const archive = Buffer.from(input.archiveBase64, "base64");
			return writeJson(response, 200, await tasks.preflightCapabilityPackageImport(archive, { kind: "upload" }));
		} catch (error) {
			return writeJson(response, 422, { error: errorText(error) });
		}
	}
	if (request.method === "POST" && url.pathname === "/api/capability-package-imports/github") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isGitHubCapabilityPackageImport(input)) return writeJson(response, 400, { error: "Provide a GitHub repository URL." });
		try {
			const source = await fetchGitHubCapabilityPackage(input.repositoryUrl, capabilityPackageFetcher);
			return writeJson(response, 200, await tasks.preflightCapabilityPackageImport(source.archive, {
				kind: "github",
				url: source.repositoryUrl,
				commit: source.commit,
			}));
		} catch (error) {
			return writeJson(response, 422, { error: errorText(error) });
		}
	}
	const packageImportInstall = /^\/api\/capability-package-imports\/([^/]+)\/install$/u.exec(url.pathname);
	if (request.method === "POST" && packageImportInstall) {
		let importId: string;
		try {
			importId = decodeURIComponent(packageImportInstall[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package import ID." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isCapabilityInstallConfirmation(input)) return writeJson(response, 400, { error: "Confirm the exact package and dependency plan shown before installation." });
		try {
			await tasks.installCapabilityPackageImport(importId, input.approvedPlan, input.planFingerprint);
			return writeJson(response, 202, { installed: true, importId });
		} catch (error) {
			return writeJson(response, 409, { error: errorText(error) });
		}
	}
	if (request.method === "GET" && url.pathname === "/api/capability-packages")
		return writeJson(response, 200, tasks.listCapabilityPackages());
	if (request.method === "GET" && url.pathname === "/api/capability-package-updates")
		return writeJson(response, 200, await tasks.listCapabilityPackageUpdates());
	const capabilityPackageUpdatePreflightPath = /^\/api\/capability-packages\/([^/]+)\/update\/preflight$/u.exec(url.pathname);
	if (request.method === "POST" && capabilityPackageUpdatePreflightPath) {
		let packageId: string;
		try {
			packageId = decodeURIComponent(capabilityPackageUpdatePreflightPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package id." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isCapabilityPackageUpdatePreflight(input)) return writeJson(response, 400, { error: "Provide the immutable commit shown in the update notice." });
		try {
			return writeJson(response, 200, await tasks.preflightCapabilityPackageUpdate(packageId, input.latestCommit));
		} catch (error) {
			return writeJson(response, 409, { error: errorText(error) });
		}
	}
	const capabilityPackageUpdatePath = /^\/api\/capability-packages\/([^/]+)\/update$/u.exec(url.pathname);
	if (request.method === "POST" && capabilityPackageUpdatePath) {
		let packageId: string;
		try {
			packageId = decodeURIComponent(capabilityPackageUpdatePath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package id." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isCapabilityPackageUpdateConfirmation(input)) return writeJson(response, 400, { error: "Confirm the reviewed package and dependency plan." });
		try {
			await tasks.updateCapabilityPackage(packageId, input.importId, input.approvedPlan, input.planFingerprint);
			return writeJson(response, 200, { updated: true, packageId });
		} catch (error) {
			return writeJson(response, 409, { error: errorText(error) });
		}
	}
	const capabilityPlanPath = /^\/api\/capability-packages\/([^/]+)\/plan$/u.exec(url.pathname);
	if (request.method === "GET" && capabilityPlanPath) {
		let packageId: string;
		try {
			packageId = decodeURIComponent(capabilityPlanPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package id." });
		}
		return writeJson(response, 200, tasks.planCapabilityPackageInstallation(packageId));
	}
	const capabilitySettingsPath = /^\/api\/capability-packages\/([^/]+)\/settings$/u.exec(url.pathname);
	if (request.method === "GET" && capabilitySettingsPath) {
		let packageId: string;
		try {
			packageId = decodeURIComponent(capabilitySettingsPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package id." });
		}
		const page = await tasks.loadCapabilityPackageSettingsPage(packageId);
		if (page === undefined) return writeJson(response, 404, { error: "This installed package has no settings page." });
		response.writeHead(200, {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; navigate-to 'none'; base-uri 'none'; frame-ancestors 'self'",
			"Referrer-Policy": "no-referrer",
		});
		response.end(page);
		return;
	}
	const capabilitySettingsDataPath = /^\/api\/capability-packages\/([^/]+)\/settings\/data$/u.exec(url.pathname);
	if (capabilitySettingsDataPath) {
		let packageId: string;
		try {
			packageId = decodeURIComponent(capabilitySettingsDataPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package id." });
		}
		if (request.method === "GET") {
			const settings = await tasks.getCapabilityPackageSettings(packageId);
			return settings === undefined
				? writeJson(response, 404, { error: "The capability package is not installed." })
				: writeJson(response, 200, settings);
		}
		if (request.method === "PUT") {
			let input: unknown;
			try {
				input = await readRequest(request);
			} catch (error) {
				return writeJson(response, 400, { error: errorText(error) });
			}
			if (!isCapabilityPackageSettings(input)) return writeJson(response, 400, { error: "Package settings must be a JSON object." });
			return await tasks.setCapabilityPackageSettings(packageId, input)
				? writeJson(response, 200, { saved: true })
				: writeJson(response, 404, { error: "The capability package is not installed." });
		}
	}
	const capabilityPackagePath = /^\/api\/capability-packages\/([^/]+)$/u.exec(url.pathname);
	if (capabilityPackagePath) {
		let packageId: string;
		try {
			packageId = decodeURIComponent(capabilityPackagePath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid package id." });
		}
		if (request.method === "POST") {
			let input: unknown;
			try {
				input = await readRequest(request);
			} catch (error) {
				return writeJson(response, 400, { error: errorText(error) });
			}
			if (!isCapabilityInstallConfirmation(input))
				return writeJson(response, 400, { error: "Confirm the exact package and dependency plan shown before installation." });
			try {
				await tasks.installCapabilityPackage(packageId, input.approvedPlan, input.planFingerprint);
				return writeJson(response, 202, { installed: true, packageId });
			} catch (error) {
				return writeJson(response, 409, { error: errorText(error) });
			}
		}
		if (request.method === "DELETE") {
			try {
				const result = await tasks.uninstallCapabilityPackage(packageId);
				return result.removed
					? writeJson(response, 200, result)
					: writeJson(response, 409, { ...result, error: "The package is still needed by another installed package." });
			} catch (error) {
				return writeJson(response, 409, { error: errorText(error) });
			}
		}
	}
	if (request.method === "GET" && url.pathname === "/api/proactive-tasks")
		return writeJson(response, 200, await tasks.listProactiveTasks());
	if (request.method === "GET" && url.pathname === "/api/proactive-tasks/history")
		return writeJson(response, 200, await tasks.listProactiveHistory());
	if (request.method === "POST" && url.pathname === "/api/proactive-tasks") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isCreateProactiveTaskRequest(input))
			return writeJson(response, 400, { error: "Provide a request id, task request, and ISO execution time." });
		if (input.request.trim().length === 0) return writeJson(response, 400, { error: "Enter a task request." });
		if (input.request.trim().length > 4_000)
			return writeJson(response, 400, { error: "Task requests must be 4,000 characters or fewer." });
		if (input.requestId.length === 0 || input.requestId.length > 200)
			return writeJson(response, 400, { error: "The request id is invalid." });
		if ((input.kind ?? "scheduled") === "scheduled" && (!input.runAt || !isIsoDateTime(input.runAt)))
			return writeJson(response, 400, { error: "The execution time must be an ISO date with a timezone." });
		if (input.kind === "monitoring") {
			try {
				return writeJson(response, 202, await tasks.createMonitoring(input.request.trim(), "chat", input.requestId, input.quietPeriodMs ?? 0, input.fileReferences));
			} catch (error) {
				const message = errorText(error);
				return writeJson(response, message.includes("already belongs") ? 409 : 503, { error: message });
			}
		}
		if (input.timeZone !== undefined && !isIanaTimeZone(input.timeZone))
			return writeJson(response, 400, { error: "The time zone must be a valid IANA time zone." });
		try {
			const task = await tasks.schedule(
				input.request.trim(),
				"chat",
				input.requestId,
				input.runAt!,
				input.cadence,
				input.timeZone ?? "UTC",
				input.quietPeriodMs ?? 0,
				input.fileReferences,
			);
			return writeJson(response, 202, task);
		} catch (error) {
			const message = errorText(error);
			return writeJson(response, message.includes("already belongs") ? 409 : 503, { error: message });
		}
	}
	const proactiveEventPath = /^\/api\/proactive-tasks\/([^/]+)\/events$/u.exec(url.pathname);
	if (request.method === "POST" && proactiveEventPath) {
		let id: string;
		try {
			id = decodeURIComponent(proactiveEventPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid task id." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isProactiveSourceEventRequest(input))
			return writeJson(response, 400, { error: "Provide a bounded source, event id, and event content." });
		try {
			const result = await tasks.acceptMonitorEvent(id, input.source, input.eventId, input.content);
			return writeJson(response, result === "duplicate" ? 200 : 202, { accepted: true, duplicate: result === "duplicate" });
		} catch (error) {
			const message = errorText(error);
			return writeJson(response, message.includes("not found") ? 404 : message.includes("monitoring") ? 409 : 503, { error: message });
		}
	}
	if (request.method === "GET" && url.pathname === "/api/proactive-tasks/events")
		return await streamProactiveTasks(request, response, tasks);
	const proactiveHistoryPath = /^\/api\/proactive-tasks\/([^/]+)\/history$/u.exec(url.pathname);
	if (request.method === "GET" && proactiveHistoryPath) {
		let id: string;
		try {
			id = decodeURIComponent(proactiveHistoryPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid task id." });
		}
		if (!(await tasks.getProactiveTask(id))) return writeJson(response, 404, { error: "Task not found." });
		return writeJson(response, 200, await tasks.listProactiveTaskHistory(id));
	}
	const proactiveTaskPath = /^\/api\/proactive-tasks\/([^/]+)$/u.exec(url.pathname);
	const proactiveActionPath = /^\/api\/proactive-tasks\/([^/]+)\/(pause|resume|cancel)$/u.exec(url.pathname);
	if (request.method === "PATCH" && proactiveTaskPath) {
		let id: string;
		try { id = decodeURIComponent(proactiveTaskPath[1]!); } catch { return writeJson(response, 400, { error: "Invalid task id." }); }
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (!isUpdateProactiveTaskRequest(input)) return writeJson(response, 400, { error: "Provide a task request and valid schedule settings." });
		if (input.request.trim().length === 0 || input.request.trim().length > 4_000) return writeJson(response, 400, { error: "Task requests must contain 1 to 4,000 characters." });
		if (input.runAt !== undefined && !isIsoDateTime(input.runAt)) return writeJson(response, 400, { error: "The execution time must be an ISO date with a timezone." });
		if (input.timeZone !== undefined && !isIanaTimeZone(input.timeZone)) return writeJson(response, 400, { error: "The time zone must be a valid IANA time zone." });
		try {
			const updated = await tasks.updateProactiveTask(id, input);
			return updated ? writeJson(response, 200, updated) : writeJson(response, 404, { error: "Task not found." });
		} catch (error) {
			return writeJson(response, errorText(error).includes("currently running") ? 409 : 400, { error: errorText(error) });
		}
	}
	if ((request.method === "POST" && proactiveActionPath) || (request.method === "DELETE" && proactiveTaskPath)) {
		let id: string;
		try {
			id = decodeURIComponent((proactiveActionPath ?? proactiveTaskPath)![1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid task id." });
		}
		let result: ProactiveTask | undefined;
		if (request.method === "DELETE") result = await tasks.deleteProactiveTask(id);
		else if (proactiveActionPath![2] === "resume") result = await tasks.resumeProactiveTask(id);
		else if (proactiveActionPath![2] === "cancel") result = await tasks.cancelProactiveOccurrence(id);
		else {
			let input: unknown;
			try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
			if (input !== undefined && (input === null || typeof input !== "object" || !("resumeAt" in input) || typeof input.resumeAt !== "string"))
				return writeJson(response, 400, { error: "Provide an ISO resumeAt time or an empty body." });
			const resumeAt = input === undefined ? undefined : (input as { readonly resumeAt: string }).resumeAt;
			if (resumeAt !== undefined && !isIsoDateTime(resumeAt)) return writeJson(response, 400, { error: "The resume time must be an ISO date with a timezone." });
			result = await tasks.pauseProactiveTask(id, resumeAt);
		}
		return result ? writeJson(response, 200, result) : writeJson(response, 404, { error: "Task not found." });
	}
	if (request.method === "GET" && proactiveTaskPath) {
		let id: string;
		try {
			id = decodeURIComponent(proactiveTaskPath[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid task id." });
		}
		const task = await tasks.getProactiveTask(id);
		return task ? writeJson(response, 200, task) : writeJson(response, 404, { error: "Task not found." });
	}
	if (request.method === "GET" && url.pathname === "/api/tasks") return writeJson(response, 200, workerPool
		? [...await tasks.list(), ...await workerPool.list(), ...await Promise.all(workerPool.listBranchConversations().map((branch) => workerPool.listConversation(branch.conversationId))), ...(coordinator ? coordinator.listMessages() : [])].flat()
		: await tasks.list());
	if (request.method === "POST" && url.pathname === "/api/tasks") {
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (!isCreateTaskRequest(input)) return writeJson(response, 400, { error: "Provide a valid chat message." });
		if (input.request.trim().length === 0) return writeJson(response, 400, { error: "Enter a research question." });
		if (input.request.trim().length > 4_000)
			return writeJson(response, 400, { error: "Messages must be 4,000 characters or fewer." });
		if (input.conversationId !== undefined && (input.conversationId.length === 0 || input.conversationId.length > 100))
			return writeJson(response, 400, { error: "The conversation id is invalid." });
		if (input.requestId.length === 0 || input.requestId.length > 200)
			return writeJson(response, 400, { error: "The request id is invalid." });
		try {
			const selectedCoordinator = coordinators.get(input.conversationId ?? PersonalAgentCoordinator.conversationId);
			if (selectedCoordinator && request.headers.accept?.includes("text/event-stream")) {
				response.writeHead(202, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
				response.flushHeaders();
				try {
					const task = await selectedCoordinator.submit({ ...input, request: input.request.trim(), mode: input.mode ?? "chat" }, (text) => {
						response.write(`event: delta\ndata: ${JSON.stringify({ text })}\n\n`);
					});
					response.end(`event: result\ndata: ${JSON.stringify(task)}\n\n`);
				} catch (error) {
					response.end(`event: error\ndata: ${JSON.stringify({ error: errorText(error) })}\n\n`);
				}
				return;
			}
			const task = selectedCoordinator
				? await selectedCoordinator.submit({ ...input, request: input.request.trim(), mode: input.mode ?? "chat" })
				: workerPool
				? await workerPool.create({ ...input, request: input.request.trim(), mode: "chat" }, { urgency: input.delivery === "steer" ? "urgent" : "normal" })
				: await tasks.create(input.request.trim(), "chat", input.requestId, input.conversationId, input.fileReferences, input.delivery);
			return writeJson(response, 202, task);
		} catch (error) {
			const message = errorText(error);
			const status = message.includes("already belongs") ? 409 : message.includes("no longer exists") ? 404 : message.includes("busy") ? 409 : 503;
			return writeJson(response, status, { error: message });
		}
	}
	if (request.method === "GET" && url.pathname === "/api/conversations") {
		if (!workerPool) return writeJson(response, 200, tasks.listConversations());
		const workerTasks = await workerPool.list();
		const workerTasksByConversation = new Map<string, { first: (typeof workerTasks)[number]; latest: (typeof workerTasks)[number] }>();
		for (const task of workerTasks) {
			const previous = workerTasksByConversation.get(task.conversationId);
			if (!previous) {
				workerTasksByConversation.set(task.conversationId, { first: task, latest: task });
				continue;
			}
			workerTasksByConversation.set(task.conversationId, {
				first: task.createdAt < previous.first.createdAt ? task : previous.first,
				latest: previous.latest.updatedAt < task.updatedAt ? task : previous.latest,
			});
		}
		const workerConversations = [...workerTasksByConversation.values()].map(({ first, latest }) => ({
			conversationId: first.conversationId,
			sessionId: first.conversationId,
			preview: first.request,
			title: first.conversationTitle ?? first.request.slice(0, 80),
			cwd: process.cwd(),
			recency: latest.updatedAt,
			tasks: [],
		}));
		const workerBranches = workerPool.listBranchConversations().map((branch) => ({
			conversationId: branch.conversationId,
			sessionId: branch.conversationId,
			preview: branch.preview,
			title: branch.title,
			cwd: process.cwd(),
			recency: branch.createdAt,
			tasks: [],
		}));
		const mainConversations = await Promise.all([...coordinators.values()].map(async (item) => {
			const overview = await item.overview();
			return { conversationId: item.conversationId, sessionId: item.conversationId, preview: "主对话", title: overview.title, cwd: process.cwd(), recency: overview.messages.at(-1)?.createdAt ?? new Date().toISOString(), tasks: [] };
		}));
		return writeJson(response, 200, [...tasks.listConversations(), ...mainConversations, ...workerConversations, ...workerBranches]);
	}
	if (request.method === "GET" && url.pathname === "/api/export")
		return writeJson(response, 200, await tasks.exportSessions());
	const conversationEvents = /^\/api\/conversations\/([^/]+)\/events$/u.exec(url.pathname);
	const conversationBranch = /^\/api\/conversations\/([^/]+)\/branches$/u.exec(url.pathname);
	const conversationTitle = /^\/api\/conversations\/([^/]+)\/title$/u.exec(url.pathname);
	const conversationCancel = /^\/api\/conversations\/([^/]+)\/cancel$/u.exec(url.pathname);
	const conversationDelete = /^\/api\/conversations\/([^/]+)$/u.exec(url.pathname);
	if (request.method === "POST" && conversationBranch) {
		let id: string;
		try { id = decodeURIComponent(conversationBranch[1]!); } catch { return writeJson(response, 400, { error: "Invalid conversation id." }); }
		let input: unknown;
		try { input = await readRequest(request); } catch (error) { return writeJson(response, 400, { error: errorText(error) }); }
		if (input === null || typeof input !== "object" || !("requestId" in input) || typeof input.requestId !== "string" || !input.requestId)
			return writeJson(response, 400, { error: "Provide the user message to branch from." });
		const coordinator = coordinators.get(id);
		if (coordinator) {
			const branch = await coordinator.branchConversation(input.requestId);
			if (!branch) return writeJson(response, 404, { error: "Conversation message not found." });
			coordinators.set(branch.conversationId, branch);
			return writeJson(response, 201, { conversationId: branch.conversationId });
		}
		if (workerPool && await workerPool.hasConversation(id)) {
			const branch = await workerPool.branchConversation(id, input.requestId);
			return branch ? writeJson(response, 201, branch) : writeJson(response, 404, { error: "Conversation message not found." });
		}
		const branchId = await tasks.branchConversation(id, input.requestId);
		return branchId ? writeJson(response, 201, { conversationId: branchId }) : writeJson(response, 404, { error: "Conversation message not found." });
	}
	if (request.method === "PATCH" && conversationTitle) {
		let id: string;
		try {
			id = decodeURIComponent(conversationTitle[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid conversation id." });
		}
		let input: unknown;
		try {
			input = await readRequest(request);
		} catch (error) {
			return writeJson(response, 400, { error: errorText(error) });
		}
		if (input === null || typeof input !== "object" || !("title" in input) || typeof input.title !== "string")
			return writeJson(response, 400, { error: "Provide a conversation title." });
		const title = normalizeConversationTitle(input.title);
		if (title === undefined) return writeJson(response, 400, { error: "Titles must contain 1 to 80 characters." });
		const savedCoordinator = coordinators.get(id);
		const renamed = savedCoordinator
			? await savedCoordinator.rename(title)
			: workerPool && await workerPool.hasConversation(id)
			? await workerPool.renameConversation(id, title)
			: await tasks.renameConversation(id, title);
		return renamed ? writeJson(response, 200, { title: renamed }) : writeJson(response, 404, { error: "Conversation not found." });
	}
	if (request.method === "DELETE" && conversationDelete) {
		let id: string;
		try {
			id = decodeURIComponent(conversationDelete[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid conversation id." });
		}
		const selectedCoordinator = coordinators.get(id);
		if (selectedCoordinator) {
			const protectedTaskIds = [...coordinators.entries()]
				.filter(([conversationId]) => conversationId !== id)
				.flatMap(([, coordinator]) => coordinator.referencedTaskIds());
			await selectedCoordinator.delete(protectedTaskIds);
			coordinators.delete(id);
			if (id === PersonalAgentCoordinator.conversationId)
				await writeFile(resolve(runtimeEnvironment.AGENT_COORDINATOR_STATE_DIR ?? resolve(process.cwd(), "state", "coordinator"), "coordinator-overview.deleted"), "deleted", "utf8");
			return writeJson(response, 200, { deleted: true });
		}
		const deleted = workerPool && await workerPool.hasConversation(id)
			? await workerPool.deleteConversation(id)
			: await tasks.deleteConversation(id);
		return deleted ? writeJson(response, 200, { deleted: true }) : writeJson(response, 404, { error: "Conversation not found." });
	}
	if (request.method === "POST" && conversationCancel) {
		let id: string;
		try {
			id = decodeURIComponent(conversationCancel[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid conversation id." });
		}
		return await (coordinators.has(id)
			? true
			: workerPool && await workerPool.hasConversation(id) ? workerPool.cancelConversation(id) : tasks.cancelConversation(id))
			? writeJson(response, 202, { cancelled: true })
			: writeJson(response, 404, { error: "Conversation not found." });
	}
	if (request.method === "GET" && conversationEvents) {
		let id: string;
		try {
			id = decodeURIComponent(conversationEvents[1]!);
		} catch {
			return writeJson(response, 400, { error: "Invalid conversation id." });
		}
		return coordinators.has(id)
			? await streamCoordinatorConversation(request, response, coordinators.get(id)!)
			: workerPool && await workerPool.hasConversation(id)
			? await streamWorkerConversation(request, response, workerPool, id)
			: await streamConversation(request, response, tasks, id);
	}
	const taskPath = /^\/api\/tasks\/([^/]+)(?:\/(events))?$/u.exec(url.pathname);
	if (!taskPath) return writeJson(response, 404, { error: "Not found." });
	let id: string;
	try {
		id = decodeURIComponent(taskPath[1]!);
	} catch {
		return writeJson(response, 400, { error: "Invalid task id." });
	}
	const task = coordinator ? (await coordinator.list()).find((item) => item.id === id) ?? (workerPool ? await workerPool.get(id) ?? await tasks.get(id) : await tasks.get(id)) : workerPool ? await workerPool.get(id) ?? await tasks.get(id) : await tasks.get(id);
	if (!task) return writeJson(response, 404, { error: "Task not found." });
	if (request.method === "GET" && taskPath[2] === "events") return await streamTask(request, response, tasks, task, workerPool);
	if (request.method === "GET" && taskPath[2] === undefined) return writeJson(response, 200, task);
	return writeJson(response, 405, { error: "Method not allowed." });
}

function isPermissionModeUpdate(value: unknown): value is { readonly permissionMode: "auto" | "approval" } {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		&& "permissionMode" in value && (value.permissionMode === "auto" || value.permissionMode === "approval");
}

function authorizedCompanion(request: IncomingMessage, token: string): boolean {
	const header = request.headers.authorization;
	if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
	const received = Buffer.from(header.slice("Bearer ".length));
	const expected = Buffer.from(token);
	return received.length === expected.length && timingSafeEqual(received, expected);
}

function companionWaitTimeout(value: string | null): number {
	if (value === null) return 20_000;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 20_000 ? parsed : 20_000;
}

function configuredWorkers(count: number, configuredDomains: string | undefined): readonly { readonly id: string; readonly domain: string }[] {
	const domains = (configuredDomains ?? "general").split(",").map((domain) => domain.trim()).filter(Boolean);
	if (domains.length === 0 || domains.some((domain) => !/^[a-z0-9][a-z0-9_-]{0,63}$/iu.test(domain)))
		throw new Error("AGENT_WORKER_DOMAINS must contain comma-separated stable domain ids.");
	return Array.from({ length: Math.min(count, 32) }, (_, index) => ({ id: `worker-${index + 1}`, domain: domains[index % domains.length]! }));
}

async function nextCompanionCommand(
	workerPool: PersonalAgentWorkerPool,
	coordinatorBroker: PcCommandBroker,
	timeoutMs: number,
	): Promise<PcCommand | undefined> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const coordinatorCommand = await coordinatorBroker.next(Math.min(100, deadline - Date.now()));
		if (coordinatorCommand) return coordinatorCommand;
		const workerCommand = await workerPool.nextPcCommand(Math.min(250, deadline - Date.now()));
		if (workerCommand) return workerCommand;
	}
	return undefined;
}

function isPcCommandResult(value: unknown): value is PcCommandResult {
	return (
		value !== null &&
		typeof value === "object" &&
		"state" in value &&
		(value.state === "running" || value.state === "exited" || value.state === "not_started" || value.state === "unknown") &&
		"stdout" in value && typeof value.stdout === "string" &&
		"stderr" in value && typeof value.stderr === "string" &&
		(!("processId" in value) || typeof value.processId === "string") &&
		(value.state !== "running" || ("processId" in value && typeof value.processId === "string")) &&
		(!("exitCode" in value) || (typeof value.exitCode === "number" && Number.isInteger(value.exitCode))) &&
		(!("stdoutOffset" in value) || (typeof value.stdoutOffset === "number" && Number.isSafeInteger(value.stdoutOffset) && value.stdoutOffset >= 0)) &&
		(!("stderrOffset" in value) || (typeof value.stderrOffset === "number" && Number.isSafeInteger(value.stderrOffset) && value.stderrOffset >= 0)) &&
		(!("truncated" in value) || typeof value.truncated === "boolean")
	);
}

function isApprovalDecision(value: unknown): value is { readonly command: string; readonly approved: boolean } {
	return (
		value !== null &&
		typeof value === "object" &&
		"command" in value && typeof value.command === "string" &&
		"approved" in value && typeof value.approved === "boolean"
	);
}

function isClarificationReply(value: unknown): value is { readonly conversationId: string; readonly requestId: string; readonly taskId: number; readonly reply: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"conversationId" in value && typeof value.conversationId === "string" && value.conversationId.length > 0 && value.conversationId.length <= 200 &&
		"requestId" in value && typeof value.requestId === "string" && value.requestId.length > 0 && value.requestId.length <= 200 &&
		"taskId" in value && typeof value.taskId === "number" && Number.isSafeInteger(value.taskId) && value.taskId > 0 &&
		"reply" in value && typeof value.reply === "string" && value.reply.trim().length > 0 && value.reply.length <= 4_000 &&
		!/[\0]/u.test(value.reply);
}

function isLocalCapabilityPackageImport(value: unknown): value is { readonly archiveBase64: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"archiveBase64" in value && typeof value.archiveBase64 === "string";
}

function isModelSettingsUpdate(value: unknown): value is {
	readonly modelId: string;
	readonly endpoint: string;
	readonly apiKey?: string;
} {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"modelId" in value && typeof value.modelId === "string" &&
		"endpoint" in value && typeof value.endpoint === "string" &&
		("apiKey" in value ? typeof value.apiKey === "string" : true);
}

function isSearchSettingsUpdate(value: unknown): value is { readonly endpoint: string; readonly apiKey?: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"endpoint" in value && typeof value.endpoint === "string" &&
		("apiKey" in value ? typeof value.apiKey === "string" : true);
}

function validateModelSettingsUpdate(input: {
	readonly modelId: string;
	readonly endpoint: string;
	readonly apiKey?: string;
}): string | undefined {
	const modelId = input.modelId.trim();
	if (modelId.length === 0 || modelId.length > 200 || /[\u0000-\u001f\u007f]/u.test(modelId))
		return "Model ID must contain 1 to 200 printable characters.";
	if (input.endpoint.trim().length === 0 || input.endpoint.length > 2_048 || /[\r\n\0]/u.test(input.endpoint))
		return "Service address must contain 1 to 2048 characters on one line.";
	try {
		const endpoint = new URL(input.endpoint.trim());
		if ((endpoint.protocol !== "https:" && endpoint.protocol !== "http:") || endpoint.username || endpoint.password || endpoint.hash)
			return "Service address must use HTTP or HTTPS without embedded credentials or a fragment.";
	} catch {
		return "Enter a valid HTTP(S) service address.";
	}
	if (input.apiKey !== undefined && (input.apiKey.length > 4_096 || /[\r\n\0]/u.test(input.apiKey)))
		return "API key must be no longer than 4096 characters and cannot contain line breaks.";
	return undefined;
}

function validateSearchSettingsUpdate(input: { readonly endpoint: string; readonly apiKey?: string }): string | undefined {
	if (input.endpoint.trim().length === 0 || input.endpoint.length > 2_048 || /[\r\n\0]/u.test(input.endpoint))
		return "MCP service address must contain 1 to 2048 characters on one line.";
	try {
		const endpoint = new URL(input.endpoint.trim());
		if ((endpoint.protocol !== "https:" && endpoint.protocol !== "http:") || endpoint.username || endpoint.password || endpoint.hash)
			return "MCP service address must use HTTP or HTTPS without embedded credentials or a fragment.";
	} catch {
		return "Enter a valid HTTP(S) MCP service address.";
	}
	if (input.apiKey !== undefined && (input.apiKey.length > 4_096 || /[\r\n\0]/u.test(input.apiKey)))
		return "API key must be no longer than 4096 characters and cannot contain line breaks.";
	return undefined;
}

function validateCredentialProxyEnvironment(env: NodeJS.ProcessEnv): void {
	if (!isCredentialProxyEndpoint(env.AGENT_MODEL_ENDPOINT ?? "", "model") || env.AGENT_MODEL_API_KEY !== CREDENTIAL_PROXY_PLACEHOLDER)
		throw new Error("Credential proxy mode requires the model proxy endpoint and non-secret placeholder key.");
	if (env.AGENT_PERMISSION_MODEL_ID &&
		(!isCredentialProxyEndpoint(env.AGENT_PERMISSION_MODEL_ENDPOINT ?? "", "classifier") ||
			env.AGENT_PERMISSION_MODEL_API_KEY !== CREDENTIAL_PROXY_PLACEHOLDER))
		throw new Error("Credential proxy mode requires the classifier proxy endpoint and non-secret placeholder key.");
	if (env.AGENT_SEARCH_MCP_TOKEN?.trim())
		throw new Error("Credential proxy mode does not allow a search token in the agent environment.");
}

function isCredentialProxyEndpoint(value: string, account: "model" | "classifier"): boolean {
	try {
		const url = new URL(value);
		return url.origin === "http://credential-proxy:10000" && url.pathname.startsWith(`/${account}/`) &&
			url.username === "" && url.password === "" && url.search === "" && url.hash === "";
	} catch {
		return false;
	}
}

function isGitHubCapabilityPackageImport(value: unknown): value is { readonly repositoryUrl: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"repositoryUrl" in value && typeof value.repositoryUrl === "string";
}

function isBase64(value: string): boolean {
	return /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value);
}

function isCapabilityInstallConfirmation(value: unknown): value is { readonly approvedPlan: readonly { readonly id: string; readonly version: string }[]; readonly planFingerprint: string } {
	if (value === null || typeof value !== "object" || Array.isArray(value) || !("approvedPlan" in value) || !Array.isArray(value.approvedPlan)) return false;
	return "planFingerprint" in value && typeof value.planFingerprint === "string" && /^[0-9a-f]{64}$/iu.test(value.planFingerprint) &&
		value.approvedPlan.every(isCapabilityInstallPlanEntry) &&
		new Set(value.approvedPlan.map((item) => item.id)).size === value.approvedPlan.length;
}

function isCapabilityPackageUpdatePreflight(value: unknown): value is { readonly latestCommit: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"latestCommit" in value && typeof value.latestCommit === "string" && /^[0-9a-f]{40}$/iu.test(value.latestCommit);
}

function isCapabilityPackageUpdateConfirmation(value: unknown): value is { readonly importId: string; readonly approvedPlan: readonly { readonly id: string; readonly version: string }[]; readonly planFingerprint: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"importId" in value && typeof value.importId === "string" &&
		"planFingerprint" in value && typeof value.planFingerprint === "string" && /^[0-9a-f]{64}$/iu.test(value.planFingerprint) &&
		"approvedPlan" in value && Array.isArray(value.approvedPlan) && value.approvedPlan.every(isCapabilityInstallPlanEntry) &&
		new Set(value.approvedPlan.map((item) => item.id)).size === value.approvedPlan.length;
}

function isCapabilityInstallPlanEntry(value: unknown): value is { readonly id: string; readonly version: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"id" in value && typeof value.id === "string" && isStableId(value.id) &&
		"version" in value && typeof value.version === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value.version);
}


async function readRequest(request: IncomingMessage, maximumBytes = MAX_REQUEST_BYTES): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += buffer.byteLength;
		if (size > maximumBytes) throw new Error(`Request body exceeds ${Math.floor(maximumBytes / 1024)} KB.`);
		chunks.push(buffer);
	}
	if (chunks.length === 0) return undefined;
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function isCreateTaskRequest(value: unknown): value is CreateTaskRequest {
	return (
		value !== null &&
		typeof value === "object" &&
		"request" in value &&
		typeof value.request === "string" &&
		"requestId" in value &&
		typeof value.requestId === "string" &&
		(!("mode" in value) || value.mode === "chat" || value.mode === "research") &&
		(!("conversationId" in value) || typeof value.conversationId === "string") &&
		(!("delivery" in value) || value.delivery === undefined || value.delivery === "steer" || value.delivery === "followUp") &&
		(!("fileReferences" in value) || value.fileReferences === undefined || isTaskFileReferences(value.fileReferences))
	);
}

function isCreateCoordinatorConversationRequest(value: unknown): value is { readonly conversationId: string } {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"conversationId" in value && typeof value.conversationId === "string" && /^main-conversation-[a-zA-Z0-9-]{1,64}$/u.test(value.conversationId);
}

function isCoordinatorOnboardingInput(value: unknown): value is CoordinatorOnboardingInput {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"agentName" in value && typeof value.agentName === "string" && value.agentName.trim().length > 0 && value.agentName.length <= 80 &&
		"userName" in value && typeof value.userName === "string" && value.userName.length <= 80 &&
		"languages" in value && Array.isArray(value.languages) && value.languages.length <= 8 &&
		value.languages.every((language) => typeof language === "string" && language.trim().length > 0 && language.length <= 100);
}

function isCreateProactiveTaskRequest(value: unknown): value is CreateProactiveTaskRequest {
	return (
		value !== null &&
		typeof value === "object" &&
		"requestId" in value && typeof value.requestId === "string" &&
		"request" in value && typeof value.request === "string" &&
		(!("kind" in value) || value.kind === "scheduled" || value.kind === "monitoring") &&
		(!("runAt" in value) || typeof value.runAt === "string") &&
		(!("mode" in value) || value.mode === "chat" || value.mode === "research") &&
		(!("cadence" in value) || isProactiveCadence(value.cadence)) &&
		(!("timeZone" in value) || typeof value.timeZone === "string")
		&& (!("quietPeriodMs" in value) || (typeof value.quietPeriodMs === "number" && Number.isSafeInteger(value.quietPeriodMs) && value.quietPeriodMs >= 0 && value.quietPeriodMs <= 2_592_000_000)) &&
		(!("fileReferences" in value) || value.fileReferences === undefined || isTaskFileReferences(value.fileReferences))
	);
}

function isProactiveSourceEventRequest(value: unknown): value is ProactiveSourceEventRequest {
	return (
		value !== null && typeof value === "object" &&
		"source" in value && typeof value.source === "string" && value.source.trim().length > 0 && value.source.length <= 200 &&
		"eventId" in value && typeof value.eventId === "string" && value.eventId.trim().length > 0 && value.eventId.length <= 500 &&
		"content" in value && typeof value.content === "string" && value.content.length > 0 && value.content.length <= 16_000
	);
}

function isUpdateProactiveTaskRequest(value: unknown): value is UpdateProactiveTaskRequest {
	return value !== null && typeof value === "object" &&
		"request" in value && typeof value.request === "string" &&
		(!("runAt" in value) || typeof value.runAt === "string") &&
		(!("cadence" in value) || value.cadence === null || isProactiveCadence(value.cadence)) &&
		(!("timeZone" in value) || typeof value.timeZone === "string") &&
		(!("quietPeriodMs" in value) || (typeof value.quietPeriodMs === "number" && Number.isSafeInteger(value.quietPeriodMs) && value.quietPeriodMs >= 0 && value.quietPeriodMs <= 2_592_000_000));
}

function isProactiveCadence(value: unknown): value is NonNullable<CreateProactiveTaskRequest["cadence"]> {
	return (
		value !== null &&
		typeof value === "object" &&
		"unit" in value && (value.unit === "hours" || value.unit === "days" || value.unit === "weeks" || value.unit === "months" || value.unit === "years") &&
		"interval" in value && typeof value.interval === "number" && Number.isSafeInteger(value.interval) && value.interval > 0
	);
}

function isIanaTimeZone(value: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

function isIsoDateTime(value: string): boolean {
	const parts = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.exec(value);
	if (!parts || !Number.isFinite(Date.parse(value))) return false;
	const year = Number(parts[1]);
	const month = Number(parts[2]);
	const day = Number(parts[3]);
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

async function streamProactiveTasks(request: IncomingMessage, response: ServerResponse, tasks: DurableTaskService): Promise<void> {
	response.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
	});
	let active = true;
	let poll: NodeJS.Timeout | undefined;
	let heartbeat: NodeJS.Timeout | undefined;
	let seen = new Map<string, string>();
	const cleanup = (): void => {
		if (!active) return;
		active = false;
		if (poll) clearInterval(poll);
		if (heartbeat) clearInterval(heartbeat);
		response.off("close", cleanup);
		response.end();
	};
	const send = (event: "snapshot" | "task", task: ProactiveTask | readonly ProactiveTask[]): void => {
		if (!active) return;
		response.write(`event: ${event}\ndata: ${JSON.stringify(task)}\n\n`);
	};
	response.once("close", cleanup);
	const initial = await tasks.listProactiveTasks();
	if (!active) return;
	seen = new Map(initial.map((task) => [task.id, JSON.stringify(task)]));
	send("snapshot", initial);
	poll = setInterval(() => {
		void tasks.listProactiveTasks().then((current) => {
			if (!active) return;
			for (const task of current) {
				const serialized = JSON.stringify(task);
				if (seen.get(task.id) === serialized) continue;
				seen.set(task.id, serialized);
				send("task", task);
			}
		});
	}, 500);
	heartbeat = setInterval(() => {
		if (active) response.write(": keep-alive\n\n");
	}, 15_000);
}

async function streamTask(
	request: IncomingMessage,
	response: ServerResponse,
	tasks: DurableTaskService,
	initial: ResearchTask,
	workerPool?: PersonalAgentWorkerPool,
): Promise<void> {
	response.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
	});
	let active = true;
	let lastSent: string | undefined;
	let poll: NodeJS.Timeout | undefined;
	let pollInFlight = false;
	const cleanup = (): void => {
		if (!active) return;
		active = false;
		if (poll) clearInterval(poll);
		response.off("close", cleanup);
		response.end();
	};
	const send = (task: ResearchTask): void => {
		if (!active) return;
		const serialized = JSON.stringify(task);
		if (serialized === lastSent) return;
		lastSent = serialized;
		response.write(`event: task\ndata: ${serialized}\n\n`);
	};
	response.once("close", cleanup);
	send(initial);
	if (isTerminal(initial)) return cleanup();
	poll = setInterval(() => {
		if (pollInFlight) return;
		pollInFlight = true;
		void (workerPool?.get(initial.id) ?? tasks.get(initial.id)).then((current) => {
			if (!active || !current) return;
			send(current);
			if (isTerminal(current)) cleanup();
		}).finally(() => { pollInFlight = false; });
	}, STREAM_POLL_INTERVAL_MS);
}

async function streamWorkerConversation(
	request: IncomingMessage,
	response: ServerResponse,
	workerPool: PersonalAgentWorkerPool,
	conversationId: string,
): Promise<void> {
	response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
	let active = true;
	let poll: NodeJS.Timeout | undefined;
	let heartbeat: NodeJS.Timeout | undefined;
	const seen = new Map<string, string>();
	let pollInFlight = false;
	const cleanup = (): void => {
		if (!active) return;
		active = false;
		if (poll) clearInterval(poll);
		if (heartbeat) clearInterval(heartbeat);
		response.off("close", cleanup);
		response.end();
	};
	const send = (event: "snapshot" | "task", value: ResearchTask | readonly ResearchTask[]): void => {
		if (active) response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
	};
	response.once("close", cleanup);
	const snapshot = await workerPool.listConversation(conversationId);
	for (const task of snapshot) seen.set(task.id, JSON.stringify(task));
	send("snapshot", snapshot);
	poll = setInterval(() => {
		if (pollInFlight) return;
		pollInFlight = true;
		void workerPool.listConversation(conversationId).then((current) => {
			if (!active) return;
			for (const task of current) {
				const serialized = JSON.stringify(task);
				if (seen.get(task.id) === serialized) continue;
				seen.set(task.id, serialized);
				send("task", task);
			}
		}).finally(() => { pollInFlight = false; });
	}, STREAM_POLL_INTERVAL_MS);
	heartbeat = setInterval(() => { if (active) response.write(": keep-alive\n\n"); }, 15_000);
}

async function streamCoordinatorConversation(
	request: IncomingMessage,
	response: ServerResponse,
	coordinator: PersonalAgentCoordinator,
): Promise<void> {
	response.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
	let active = true;
	let poll: NodeJS.Timeout | undefined;
	let heartbeat: NodeJS.Timeout | undefined;
	const seen = new Map<string, string>();
	let pollInFlight = false;
	const cleanup = (): void => {
		if (!active) return;
		active = false;
		if (poll) clearInterval(poll);
		if (heartbeat) clearInterval(heartbeat);
		response.off("close", cleanup);
		response.end();
	};
	const send = (event: "snapshot" | "task", value: ResearchTask | readonly ResearchTask[]): void => {
		if (active) response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
	};
	response.once("close", cleanup);
	const conversationId = coordinator.conversationId;
	const snapshot = await coordinator.listConversation(conversationId);
	for (const task of snapshot) seen.set(task.id, JSON.stringify(task));
	send("snapshot", snapshot);
	poll = setInterval(() => {
		if (pollInFlight) return;
		pollInFlight = true;
		void coordinator.listConversation(conversationId).then((current) => {
			if (!active) return;
			for (const task of current) {
				const serialized = JSON.stringify(task);
				if (seen.get(task.id) === serialized) continue;
				seen.set(task.id, serialized);
				send("task", task);
			}
		}).finally(() => { pollInFlight = false; });
	}, STREAM_POLL_INTERVAL_MS);
	heartbeat = setInterval(() => { if (active) response.write(": keep-alive\n\n"); }, 15_000);
}

async function streamConversation(
	request: IncomingMessage,
	response: ServerResponse,
	tasks: DurableTaskService,
	conversationId: string,
): Promise<void> {
	response.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
	});
	let active = true;
	let poll: NodeJS.Timeout | undefined;
	let heartbeat: NodeJS.Timeout | undefined;
	const seen = new Map<string, string>();
	let pollInFlight = false;
	const cleanup = (): void => {
		if (!active) return;
		active = false;
		if (poll) clearInterval(poll);
		if (heartbeat) clearInterval(heartbeat);
		response.off("close", cleanup);
		response.end();
	};
	const send = (event: "snapshot" | "task", task: ResearchTask | readonly ResearchTask[]): void => {
		if (!active) return;
		const serialized = JSON.stringify(task);
		response.write(`event: ${event}\ndata: ${serialized}\n\n`);
	};
	response.once("close", cleanup);
	const snapshot = await tasks.listConversation(conversationId);
	if (!active) return;
	for (const task of snapshot) seen.set(task.id, JSON.stringify(task));
	send("snapshot", snapshot);
	poll = setInterval(() => {
		if (pollInFlight) return;
		pollInFlight = true;
		void tasks.listConversation(conversationId).then((current) => {
			if (!active) return;
			for (const task of current) {
				const serialized = JSON.stringify(task);
				if (seen.get(task.id) === serialized) continue;
				seen.set(task.id, serialized);
				send("task", task);
			}
		}).finally(() => { pollInFlight = false; });
	}, STREAM_POLL_INTERVAL_MS);
	heartbeat = setInterval(() => {
		if (active) response.write(": keep-alive\n\n");
	}, 15_000);
}

function loopbackOnly(request: IncomingMessage): boolean {
	const remoteAddress = request.socket.remoteAddress;
	return remoteAddress === "127.0.0.1" || remoteAddress === "::1" || remoteAddress === "::ffff:127.0.0.1";
}

function serveStatic(
	method: "GET" | "HEAD",
	pathname: string,
	response: ServerResponse,
	assets: NonNullable<PersonalAgentServerOptions["staticAssets"]>,
): boolean {
	const file = pathname === "/" || pathname === "/index.html" ? "index.html" : pathname.slice(1);
	if (file !== "index.html" && file !== "app.js" && file !== "markdown-it.min.js" && file !== "style.css" && file !== "schedule.svg" && file !== "plugins.svg" && file !== "settings.svg" && file !== "permission-classifier.svg" && file !== "account-danger.svg" && file !== "delete.svg" && file !== "edit.svg" && file !== "memory-suggestion.svg" && file !== "branch.svg" && file !== "pi-logo.jpg") return false;
	const body = assets[file];
	if (body === undefined) {
		writeJson(response, 404, { error: "The browser UI assets have not been loaded by this host." });
		return true;
	}
	const contentType = file === "index.html" ? "text/html; charset=utf-8"
		: file === "app.js" || file === "markdown-it.min.js" ? "text/javascript; charset=utf-8"
			: file === "style.css" ? "text/css; charset=utf-8"
			: file === "pi-logo.jpg" ? "image/jpeg"
				: "image/svg+xml";
	response.writeHead(200, {
		"Content-Type": contentType,
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer",
	});
	response.end(method === "HEAD" ? undefined : body);
	return true;
}

function writeJson(response: ServerResponse, status: number, payload: unknown): void {
	response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
	response.end(JSON.stringify(payload));
}

function isTerminal(task: ResearchTask): boolean {
	return task.state === "succeeded" || task.state === "failed" || task.state === "cancelled";
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isMemoryDecision(value: unknown): value is { readonly decision: "save" | "reject"; readonly clarification?: string } {
	return isRecord(value) && (value.decision === "save" || value.decision === "reject") && (value.clarification === undefined || typeof value.clarification === "string" && value.clarification.length <= 1_000);
}

function isMemoryCreate(value: unknown): value is { readonly category: string; readonly content: string; readonly createdAt?: string } {
	return isRecord(value) && typeof value.category === "string" && value.category.length <= 72 && typeof value.content === "string" && value.content.trim().length > 0 && value.content.length <= 4_000 && (value.createdAt === undefined || typeof value.createdAt === "string" && isIsoDateTime(value.createdAt));
}

function isAccountDeleteRequest(value: unknown): value is { readonly confirmation: typeof ACCOUNT_DELETE_CONFIRMATION } {
	return isRecord(value) && value.confirmation === ACCOUNT_DELETE_CONFIRMATION;
}

function isMemoryUpdate(value: unknown): value is { readonly category?: string; readonly content?: string; readonly createdAt?: string; readonly markdown?: string } {
	return isRecord(value) && (value.category === undefined || typeof value.category === "string" && value.category.length <= 72) && (value.content === undefined || typeof value.content === "string" && value.content.trim().length > 0 && value.content.length <= 4_000) && (value.createdAt === undefined || typeof value.createdAt === "string" && isIsoDateTime(value.createdAt)) && (value.markdown === undefined || typeof value.markdown === "string" && value.markdown.length <= 8_000) && [value.category, value.content, value.createdAt, value.markdown].some((field) => field !== undefined);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function closeServer(server: Server): Promise<void> {
	return new Promise((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}
