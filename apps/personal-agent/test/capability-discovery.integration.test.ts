// Exercises package and capability discovery through task submission and conversation SSE.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { LATEST_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import type { InstalledCapabilityPackage } from "../src/server/capabilities/capability-tools.ts";
import type { ActionReviewInput } from "../src/server/action-classifier.ts";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { writeInstalledPackageIds } from "../src/server/capabilities/package-store.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";
import { createStoredZip } from "./fixtures/stored-zip.ts";

const PACKAGE_ID = "fixture/trip-workflow";
const CAPABILITY_ID = "fixture/reservation-lookup";
const PUBLIC_SEARCH_CAPABILITY_ID = "personal-agent/public-web-search";

test("legacy archived capability calls recover usage from successful tool-call records", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-legacy-capability-usage-"));
	const sessionDir = join(directory, "sessions");
	const requestId = "legacy-capability-usage-request";
	const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId: "legacy-capability-usage-conversation" });
	archive.append({
		type: "submission.accepted",
		eventId: `submission:${requestId}`,
		requestId,
		mode: "chat",
		request: "Search for current information.",
		submittedAt: "2026-12-16T08:00:00.000Z",
	});
	archive.append({
		type: "task.checkpoint",
		eventId: `task-checkpoint:${requestId}:succeeded`,
		taskId: requestId,
		checkpoint: JSON.stringify({ state: "succeeded", entry: 10, answer: 20 }),
		createdAt: "2026-12-16T08:01:00.000Z",
	});
	archive.append({
		type: "submission.state",
		eventId: `submission-state:${requestId}:succeeded`,
		requestId,
		state: "succeeded",
		updatedAt: "2026-12-16T08:01:00.000Z",
	});
	archive.append({
		type: "submission.result",
		eventId: `submission-result:${requestId}`,
		requestId,
		summary: "Search completed.",
		sources: [],
		updatedAt: "2026-12-16T08:01:00.000Z",
	});
	archive.recordExecutionStep(requestId, {
		id: "tool:legacy-capability-call",
		summary: "调用 invoke_capability",
		state: "completed",
		updatedAt: "2026-12-16T08:00:20.000Z",
	});
	archive.recordExecutionStep(requestId, {
		id: "tool:legacy-failed-capability-call",
		summary: "调用 invoke_capability",
		state: "failed",
		updatedAt: "2026-12-16T08:00:30.000Z",
	});
	archive.recordExecutionStep(requestId, {
		id: "tool:legacy-direct-adapter-call",
		summary: "搜索网页",
		state: "completed",
		updatedAt: "2026-12-16T08:00:40.000Z",
	});
	archive.recordExecutionStep(requestId, {
		id: "tool:legacy-ordinary-call",
		summary: "读取本地文件",
		state: "completed",
		updatedAt: "2026-12-16T08:00:50.000Z",
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-capability-call",
		sourceEntryId: "11",
		messageIndex: 0,
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "legacy-capability-call", name: "invoke_capability", arguments: {
				capabilityId: PUBLIC_SEARCH_CAPABILITY_ID,
				operation: "search",
				parameters: { query: "current information" },
			} }],
			api: "openai-completions",
			provider: "personal-agent",
			model: "legacy-test-model",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: Date.parse("2026-12-16T08:00:10.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-capability-result",
		sourceEntryId: "12",
		messageIndex: 0,
		message: {
			role: "toolResult",
			toolCallId: "legacy-capability-call",
			toolName: "invoke_capability",
			content: [{ type: "text", text: "Search results returned." }],
			isError: false,
			timestamp: Date.parse("2026-12-16T08:00:20.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-failed-capability-call",
		sourceEntryId: "13",
		messageIndex: 0,
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "legacy-failed-capability-call", name: "invoke_capability", arguments: {
				capabilityId: PUBLIC_SEARCH_CAPABILITY_ID,
				operation: "search",
				parameters: { query: "failed search" },
			} }],
			api: "openai-completions",
			provider: "personal-agent",
			model: "legacy-test-model",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: Date.parse("2026-12-16T08:00:25.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-failed-capability-result",
		sourceEntryId: "14",
		messageIndex: 0,
		message: {
			role: "toolResult",
			toolCallId: "legacy-failed-capability-call",
			toolName: "invoke_capability",
			content: [{ type: "text", text: "Operation failed." }],
			isError: true,
			timestamp: Date.parse("2026-12-16T08:00:30.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-direct-adapter-call-message",
		sourceEntryId: "15",
		messageIndex: 0,
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "legacy-direct-adapter-call", name: "public_web_search", arguments: { query: "current information" } }],
			api: "openai-completions",
			provider: "personal-agent",
			model: "legacy-test-model",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: Date.parse("2026-12-16T08:00:35.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-direct-adapter-result",
		sourceEntryId: "16",
		messageIndex: 0,
		message: {
			role: "toolResult",
			toolCallId: "legacy-direct-adapter-call",
			toolName: "public_web_search",
			content: [{ type: "text", text: "Search results returned." }],
			isError: false,
			timestamp: Date.parse("2026-12-16T08:00:40.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-ordinary-call-message",
		sourceEntryId: "17",
		messageIndex: 0,
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "legacy-ordinary-call", name: "read_file", arguments: { path: "notes.txt" } }],
			api: "openai-completions",
			provider: "personal-agent",
			model: "legacy-test-model",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse",
			timestamp: Date.parse("2026-12-16T08:00:45.000Z"),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "legacy-ordinary-call-result",
		sourceEntryId: "18",
		messageIndex: 0,
		message: {
			role: "toolResult",
			toolCallId: "legacy-ordinary-call",
			toolName: "read_file",
			content: [{ type: "text", text: "Notes loaded." }],
			isError: false,
			timestamp: Date.parse("2026-12-16T08:00:50.000Z"),
		},
	});

	const model = createModelEndpoint(() => undefined, []);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	let service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "legacy-capability-usage-test-model",
		AGENT_MODEL_API_KEY: "legacy-capability-usage-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: sessionDir,
	} });
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const recovered = await fetch(`${origin}/api/tasks/${encodeURIComponent(requestId)}`).then((response) => response.json()) as ResearchTask;
	assert.deepEqual(recovered.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), [{
		packageName: "公开网页搜索",
		capabilityName: "网页搜索",
		operationName: "search",
	}, {
		packageName: "公开网页搜索",
		capabilityName: "网页搜索",
		operationName: "search",
	}], "the archived successful invocation should restore its package usage metadata");
	assert.equal(recovered.steps?.find((step) => step.id === "tool:legacy-failed-capability-call")?.capabilityUse, undefined, "failed calls should not be presented as package usage");
	assert.deepEqual(recovered.steps?.find((step) => step.id === "tool:legacy-direct-adapter-call")?.capabilityUse, {
		packageName: "公开网页搜索",
		capabilityName: "网页搜索",
		operationName: "search",
	}, "legacy direct calls to a package adapter should restore package usage metadata");
	assert.equal(recovered.steps?.find((step) => step.id === "tool:legacy-ordinary-call")?.capabilityUse, undefined,
		"ordinary successful tools should not be presented as package usage");

	await service.close();
	service = await startPersonalAgentServer({ env: {
		AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
		AGENT_MODEL_ID: "legacy-capability-usage-test-model",
		AGENT_MODEL_API_KEY: "legacy-capability-usage-test-key",
		AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
		AGENT_SESSION_ARCHIVE_DIR: sessionDir,
	} });
	const restored = await fetch(`http://${service.host}:${service.port}/api/tasks/${encodeURIComponent(requestId)}`).then((response) => response.json()) as ResearchTask;
	assert.deepEqual(restored.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), recovered.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), "recovered package usage should persist after a service restart");
});

test("a normal task can invoke the installed public search capability", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-public-search-capability-"));
	const sessionDir = join(directory, "sessions");
	const calls: string[] = [];
	const model = createModelEndpoint((callIndex) => {
		if (callIndex === 0) return { name: "search_capabilities", arguments: { query: "current public information" } };
		if (callIndex === 1) return { name: "load_capability_instructions", arguments: { capabilityId: PUBLIC_SEARCH_CAPABILITY_ID } };
		if (callIndex === 2) return {
			name: "invoke_capability",
			arguments: { capabilityId: PUBLIC_SEARCH_CAPABILITY_ID, operation: "search", parameters: { query: "Claude Duet and Codex Dot" } },
		};
		return undefined;
	}, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const searchCalls: string[] = [];
	const search = createPublicSearchEndpoint(searchCalls);
	await listen(search);
	const searchAddress = search.address() as AddressInfo;
	const classifierInputs: ActionReviewInput[] = [];
	const service = await startPersonalAgentServer({
		taskServiceOptions: {
			actionClassifier: {
				timeoutMs: 1_000,
				async screen(input) { classifierInputs.push(input); return "allow"; },
				async review(input) { classifierInputs.push(input); return { decision: "allow" }; },
			},
		},
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "public-search-capability-test-model",
			AGENT_MODEL_API_KEY: "public-search-capability-test-key",
			AGENT_SEARCH_MCP_URL: `http://127.0.0.1:${searchAddress.port}/mcp`,
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: sessionDir,
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await close(search);
		await rm(directory, { recursive: true, force: true });
	});

	const origin = `http://${service.host}:${service.port}`;
	const created = await postTask(origin, "public-search-capability-request", "What is the difference between Claude Duet and Codex Dot?");
	const completed = await waitForTask(origin, created.id);
	assert.equal(completed.state, "succeeded", completed.failure);
	assert.deepEqual(searchCalls, ["Claude Duet and Codex Dot"]);
	assert.deepEqual(completed.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), [{
		packageName: "公开网页搜索",
		capabilityName: "网页搜索",
		operationName: "search",
	}], "the completed task should retain the capability package used to produce its answer");
	assert.equal(classifierInputs.length, 1, "the installed search operation should be reviewed once at its capability boundary");
	assert.equal(classifierInputs[0]?.toolCalls.at(-1)?.name, "invoke_capability");
	assert.ok(calls[1]?.includes("public-web-search"), "the normal task should discover the public search capability");
	assert.deepEqual(classifierInputs[0]?.capability, {
		packageName: "公开网页搜索",
		packagePurpose: "搜索公开网络信息，整理摘要并附上来源。",
		capabilityName: "网页搜索",
		capabilityPurpose: "搜索公开网页并返回可核验来源。",
		operationName: "search",
		operationDescription: "搜索公开网页。",
		permission: "allow",
	});
	const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId: completed.conversationId });
	const successfulCapabilityStep = archive.executionSteps(created.id).find((step) => step.capabilityUse);
	assert.ok(successfulCapabilityStep);
	const { capabilityUse: _capabilityUse, ...legacyStep } = successfulCapabilityStep;
	archive.recordExecutionStep(created.id, legacyStep);
	const recovered = await fetch(`${origin}/api/tasks/${encodeURIComponent(created.id)}`).then((response) => response.json()) as ResearchTask;
	assert.deepEqual(recovered.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), [{
		packageName: "公开网页搜索",
		capabilityName: "网页搜索",
		operationName: "search",
	}], "durable task history should restore usage metadata from its archived model transcript");
});

function createPublicSearchEndpoint(searchCalls: string[]): Server {
	return createServer(async (request, response) => {
		if (request.method === "DELETE") return response.writeHead(200).end();
		if (request.method !== "POST") return response.writeHead(405).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		const message = JSON.parse(body) as { readonly id?: number; readonly method?: string; readonly params?: { readonly name?: string; readonly arguments?: { readonly query?: string } } };
		if (message.id === undefined) return response.writeHead(202).end();
		const result = message.method === "initialize"
			? { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "public-search-fixture", version: "1.0.0" } }
			: message.method === "tools/list"
				? { tools: [{ name: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }] }
				: message.method === "tools/call"
					? (searchCalls.push(message.params?.arguments?.query ?? ""), { content: [{ type: "text", text: "Current public result." }] })
					: undefined;
		response.writeHead(200, {
			"Content-Type": "application/json",
			...(message.method === "initialize" ? { "mcp-session-id": "public-search-test" } : {}),
		});
		response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
	});
}

test("the task harness discovers and invokes an installed capability by stable ID without exposing package paths", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-discovery-"));
	const packageRoot = join(directory, "private-package-root");
	await mkdir(join(packageRoot, "references"), { recursive: true });
	await writeFile(join(packageRoot, "SKILL.md"), "Use the trip workflow for travel tasks. Read `references/workflow.md` when planning steps.\n");
	await writeFile(join(packageRoot, "references", "workflow.md"), "Check availability, then report the reservation result.\n");
	await writeFile(join(packageRoot, "capability-SKILL.md"), "Use the reservation lookup operation after collecting the destination.\n");
	const calls: string[] = [];
	const model = createModelEndpoint((callIndex) => {
		switch (callIndex) {
			case 0: return { name: "search_packages", arguments: { query: "trip itinerary" } };
			case 1: return { name: "load_package_instructions", arguments: { packageId: PACKAGE_ID } };
			case 2: return { name: "search_capabilities", arguments: { query: "reservation availability" } };
			case 3: return { name: "load_capability_instructions", arguments: { capabilityId: CAPABILITY_ID } };
			case 4: return { name: "load_skill_resource", arguments: { packageId: PACKAGE_ID, relativePath: "references/workflow.md" } };
			case 5: return { name: "invoke_capability", arguments: { capabilityId: CAPABILITY_ID, operation: "lookup", parameters: { destination: "Osaka" } } };
			default: return undefined;
		}
	}, calls, "The Osaka reservation lookup succeeded.\n\n## Sources\n\n- [Model source](https://model.example/source)");
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const adapterCalls: string[] = [];
	const packageDefinition = installedPackage(packageRoot, adapterCalls, "allow", undefined, undefined, true);
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-discovery-test-model",
			AGENT_MODEL_API_KEY: "capability-discovery-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { capabilityPackages: [packageDefinition], actionClassifier: allowActionClassifier() },
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await postTask(origin, "capability-discovery-request");
	const completed = await waitForTask(origin, created.id);
	assert.equal(completed.state, "succeeded");
	assert.equal(completed.summary, "The Osaka reservation lookup succeeded.");
	assert.deepEqual(completed.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), [{
		packageName: "Trip workflow",
		capabilityName: "Reservation lookup",
		operationName: "lookup",
	}], "the result should identify the installed package, capability, and operation");
	assert.deepEqual(completed.sources, [
		{ title: "Reservation source", url: "https://example.com/reservations", snippet: "Available dates" },
		{ title: "Policy source", url: "https://example.com/policy", snippet: "Reservation policy" },
	]);
	assert.deepEqual(adapterCalls, ["Osaka"], calls[6]);
	assert.ok(calls[0]?.includes("search_packages"));
	assert.ok(calls[0]?.includes("search_capabilities"));
	assert.ok(calls[1]?.includes(PACKAGE_ID), "the package search result should expose its stable ID");
	assert.ok(calls[3]?.includes(CAPABILITY_ID), "the capability search result should expose its stable ID");
	assert.ok(calls[5]?.includes("Check availability, then report the reservation result."), "a referenced resource should load only after the Skill selects it");
	assert.ok(calls[6]?.includes("Use the reservation lookup operation"), "selected capability instructions should be reloaded in subsequent model context");
	assert.ok(calls.every((body) => !body.includes(packageRoot)), "model requests must not expose the package filesystem path");
	assert.ok(calls.some((body) => body.includes("search_packages") && body.includes("search_capabilities")), "the model should receive two distinct search operations");

	const stream = await fetch(`${origin}/api/conversations/${encodeURIComponent(created.conversationId)}/events`);
	assert.equal(stream.status, 200);
	const snapshot = await readFirstSnapshot(stream);
	assert.equal(snapshot.find((task) => task.id === created.id)?.summary, completed.summary, "the SSE snapshot should include the completed result");
	assert.deepEqual(snapshot.find((task) => task.id === created.id)?.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), completed.steps?.filter((step) => step.capabilityUse).map((step) => step.capabilityUse), "conversation snapshots should retain capability use metadata");
	const archiveExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as { readonly files: readonly { readonly content: string }[] };
	assert.ok(archiveExport.files.some((file) => file.content.includes("capability.context.updated")), "active capability context should be persisted to the session archive");
	assert.ok(archiveExport.files.some((file) => file.content.includes("Trip workflow") && file.content.includes("Reservation lookup")), "capability use metadata should persist in the session archive");
});

test("a checkpointed task restores its active capability instructions", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-checkpoint-"));
	const packageRoot = join(directory, "package");
	await mkdir(packageRoot, { recursive: true });
	await writeFile(join(packageRoot, "SKILL.md"), "Use the trip workflow for travel tasks.\n");
	await writeFile(join(packageRoot, "capability-SKILL.md"), "Use reservation lookup after collecting the destination.\n");
	const sessionDir = join(directory, "sessions");
	const archive = openPersonalAgentSessionArchive({ cwd: process.cwd(), sessionDir, conversationId: "capability-checkpoint-conversation" });
	archive.append({
		type: "submission.accepted",
		eventId: "submission:capability-checkpoint-request",
		requestId: "capability-checkpoint-request",
		mode: "chat",
		request: "Plan a trip to Osaka and check reservations.",
		submittedAt: new Date().toISOString(),
	});
	archive.append({
		type: "capability.context.updated",
		eventId: "capability-context:checkpoint",
		packages: [PACKAGE_ID],
		capabilities: [CAPABILITY_ID],
		recentFiles: [],
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "checkpoint:capability-tool-call",
		requestId: "capability-checkpoint-request",
		sourceEntryId: "3",
		messageIndex: 0,
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "call-reservation-lookup", name: "fixture_reservation_lookup", arguments: { destination: "Osaka" } }],
			api: "openai-completions",
			provider: "personal-agent",
			model: "capability-checkpoint-test-model",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: Date.now(),
		},
	});
	archive.appendMigratedMessage({
		type: "migration.message",
		eventId: "checkpoint:capability-tool-result",
		requestId: "capability-checkpoint-request",
		sourceEntryId: "3",
		messageIndex: 1,
		message: {
			role: "toolResult",
			toolCallId: "call-reservation-lookup",
			toolName: "fixture_reservation_lookup",
			content: [{ type: "text", text: "Availability checked for Osaka." }],
			isError: false,
			timestamp: Date.now(),
		},
	});
	archive.append({
		type: "submission.state",
		eventId: "submission-state:capability-checkpoint-request:running",
		requestId: "capability-checkpoint-request",
		state: "running",
		updatedAt: new Date().toISOString(),
	});
	archive.append({
		type: "task.checkpoint",
		eventId: "task-checkpoint:capability-checkpoint-request:running",
		taskId: "capability-checkpoint-request",
		checkpoint: JSON.stringify({ state: "running", entry: 3 }),
		createdAt: new Date().toISOString(),
	});
	const calls: string[] = [];
	const model = createModelEndpoint(() => undefined, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-checkpoint-test-model",
			AGENT_MODEL_API_KEY: "capability-checkpoint-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: sessionDir,
		},
		taskServiceOptions: { capabilityPackages: [installedPackage(packageRoot, [])] },
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	await waitForTask(`http://${service.host}:${service.port}`, "capability-checkpoint-request");
	assert.ok(calls[0]?.includes("Use reservation lookup after collecting the destination."), "checkpoint recovery should reload the active capability Skill into the resumed model context");
	assert.ok(calls[0]?.includes("Availability checked for Osaka."), "checkpoint recovery should retain the saved tool result");
});

// Issue #14 regression: installed packages can supply a sandboxed settings page without exposing package paths.
test("an installed package can expose its declared settings page through the public API", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-settings-"));
	const packageRoot = join(directory, "private-package-root");
	await mkdir(packageRoot, { recursive: true });
	await writeFile(join(packageRoot, "settings.html"), "<!doctype html><button>Custom package control</button>");
	const model = createModelEndpoint((callIndex) => callIndex === 0
		? { name: "invoke_capability", arguments: { capabilityId: CAPABILITY_ID, operation: "lookup", parameters: { destination: "Osaka" } } }
		: undefined, []);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const adapterSettings: Record<string, unknown>[] = [];
	const serverOptions = {
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-settings-test-model",
			AGENT_MODEL_API_KEY: "capability-settings-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: {
			capabilityPackages: [installedPackage(packageRoot, [], "allow", "settings.html", adapterSettings)],
			actionClassifier: allowActionClassifier(),
		},
	};
	let service = await startPersonalAgentServer(serverOptions);
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const packages = await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly settingsPageAvailable: boolean; readonly settingsPageFile?: string }[];
	const packageInfo = packages.find((item) => item.id === PACKAGE_ID);
	assert.equal(packageInfo?.settingsPageAvailable, true);
	assert.equal(packageInfo?.settingsPageFile, undefined, "the package-relative settings file must remain private");
	const page = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/settings`);
	assert.equal(page.status, 200);
	assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/u);
	assert.match(await page.text(), /Custom package control/u);
	const settingsWrite = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/settings/data`, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ region: "Japan", flexible: true }),
	});
	assert.equal(settingsWrite.status, 200);
	await service.close();
	service = await startPersonalAgentServer(serverOptions);
	const restartedOrigin = `http://${service.host}:${service.port}`;
	assert.deepEqual(await fetch(`${restartedOrigin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/settings/data`).then((response) => response.json()), { region: "Japan", flexible: true });
	const task = await postTask(restartedOrigin, "capability-settings-task");
	const completed = await waitForTask(restartedOrigin, task.id);
	assert.equal(completed.state, "succeeded");
	assert.deepEqual(adapterSettings, [{ region: "Japan", flexible: true }], "package adapters should receive saved settings without exposing them to model parameters");
});

test("auto mode sends a deny permission to the classifier instead of hard-blocking it", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-denial-"));
	const packageRoot = join(directory, "package");
	await mkdir(packageRoot, { recursive: true });
	const calls: string[] = [];
	const model = createModelEndpoint((callIndex) => callIndex === 0
		? { name: "invoke_capability", arguments: { capabilityId: CAPABILITY_ID, operation: "lookup", parameters: { destination: "Osaka" } } }
		: undefined, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const adapterCalls: string[] = [];
	const classifierInputs: ActionReviewInput[] = [];
	const broker = new PcCommandBroker();
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-denial-test-model",
			AGENT_MODEL_API_KEY: "capability-denial-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		pcCommandBroker: broker,
		taskServiceOptions: {
			capabilityPackages: [installedPackage(packageRoot, adapterCalls)],
			capabilityPermissionRules: { [`${CAPABILITY_ID}/lookup`]: "deny" },
			actionClassifier: {
				timeoutMs: 1_000,
				async screen(input) { classifierInputs.push(input); return "allow"; },
				async review(input) { classifierInputs.push(input); return { decision: "block", reason: "unexpected review" }; },
			},
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await postTask(origin, "capability-denial-request");
	const completed = await waitForTask(origin, created.id);
	assert.equal(completed.state, "succeeded");
	assert.equal(completed.summary, "The Osaka reservation lookup succeeded.");
	assert.deepEqual(adapterCalls, ["Osaka"], "the classifier's decision should control execution in auto mode");
	assert.equal(classifierInputs[0]?.capability?.permission, "deny");
	const approvals = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly unknown[];
	assert.deepEqual(approvals, [], "auto mode should not ask the user to approve a capability operation");
});

test("approval mode still waits for a user decision for an ask permission", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-approval-"));
	const packageRoot = join(directory, "package");
	await mkdir(packageRoot, { recursive: true });
	const calls: string[] = [];
	const model = createModelEndpoint((callIndex) => callIndex === 0
		? { name: "invoke_capability", arguments: { capabilityId: CAPABILITY_ID, operation: "lookup", parameters: { destination: "Osaka" } } }
		: undefined, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const adapterCalls: string[] = [];
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-approval-test-model",
			AGENT_MODEL_API_KEY: "capability-approval-test-key",
			AGENT_PERMISSION_MODE: "approval",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { capabilityPackages: [installedPackage(packageRoot, adapterCalls, "ask")] },
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await postTask(origin, "capability-approval-request");
	const approvals = await waitFor(async () => {
		const response = await fetch(`${origin}/api/approvals`);
		return await response.json() as readonly { readonly commandId: string; readonly command: string }[];
	}, (value) => value.length === 1);
	assert.deepEqual(adapterCalls, [], "the adapter must wait while the request is pending");
	assert.ok(approvals[0]!.command.includes(CAPABILITY_ID));
	assert.ok(approvals[0]!.command.includes('"destination":"Osaka"'));
	const decision = await fetch(`${origin}/api/approvals/${encodeURIComponent(approvals[0]!.commandId)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ command: approvals[0]!.command, approved: true }),
	});
	assert.equal(decision.status, 202);
	const completed = await waitForTask(origin, created.id);
	assert.equal(completed.state, "succeeded");
	assert.deepEqual(adapterCalls, ["Osaka"]);
	assert.ok(calls[1]?.includes("Available in Osaka."), "the approved adapter result should return through the model context");
});

// Issue #14 regression: invalid operation parameters must be rejected before asking for approval.
test("the capability harness validates operation parameters before calling its adapter", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-parameters-"));
	const packageRoot = join(directory, "package");
	await mkdir(packageRoot, { recursive: true });
	const model = createModelEndpoint((callIndex) => callIndex === 0
		? { name: "invoke_capability", arguments: { capabilityId: CAPABILITY_ID, operation: "lookup", parameters: {} } }
		: undefined, []);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const adapterCalls: string[] = [];
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-parameters-test-model",
			AGENT_MODEL_API_KEY: "capability-parameters-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: {
			capabilityPackages: [installedPackage(packageRoot, adapterCalls, "ask")],
			actionClassifier: allowActionClassifier(),
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const created = await postTask(origin, "capability-parameters-request");
	const completed = await waitForTask(origin, created.id);
	assert.equal(completed.state, "succeeded");
	assert.deepEqual(adapterCalls, [], "invalid operation parameters must be rejected before the adapter call");
	assert.deepEqual(await fetch(`${origin}/api/approvals`).then((response) => response.json()), [], "invalid parameters must not create an approval request");
});

test("capability package installation requires the displayed plan and persists until user removal", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-installation-"));
	const packageRoot = join(directory, "not-public-package-path");
	await mkdir(packageRoot, { recursive: true });
	const calls: string[] = [];
	const model = createModelEndpoint(() => undefined, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const dependencyCapabilityId = "fixture/shared-search";
	const dependencyOperation = { name: "lookup", description: "Look up shared search data.", permission: "allow" as "allow" | "ask" };
	const dependencyPackage: InstalledCapabilityPackage = {
		manifest: {
			schemaVersion: 1,
			id: "fixture/shared-tools",
			name: "Shared tools",
			purpose: "Provide reusable search data.",
			version: "1.0.0",
			inputFormat: "Natural language request",
			capabilities: [{
				id: dependencyCapabilityId, version: "1.0.0", name: "Shared search", purpose: "Look up shared data.",
				inputFormat: "Natural language request", operations: [dependencyOperation],
			}],
			dependencies: [],
		},
		builtIn: false,
		packageRoot: "",
		adapterTools: {},
	};
	const sourcePackage = installedPackage(packageRoot, []);
	const availablePackage = {
		...sourcePackage,
		manifest: {
			...sourcePackage.manifest,
			dependencies: [{ id: dependencyCapabilityId, version: "1.0.0" }],
		},
	};
	const serverOptions = {
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-installation-test-model",
			AGENT_MODEL_API_KEY: "capability-installation-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { availableCapabilityPackages: [availablePackage, dependencyPackage] },
	};
	let service = await startPersonalAgentServer(serverOptions);
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	let origin = `http://${service.host}:${service.port}`;
	const catalog = await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly {
		readonly id: string;
		readonly installed: boolean;
		readonly skillFile?: string;
	}[];
	assert.equal(catalog.find((item) => item.id === PACKAGE_ID)?.installed, false);
	assert.equal(catalog.find((item) => item.id === PACKAGE_ID)?.skillFile, undefined);
	assert.ok(!JSON.stringify(catalog).includes(packageRoot), "the catalog must not expose package filesystem paths");

	const planResponse = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/plan`);
	assert.equal(planResponse.status, 200);
	const plan = await planResponse.json() as {
		readonly ok: true;
		readonly fingerprint: string;
		readonly packages: readonly {
			readonly id: string;
			readonly name: string;
			readonly publisher: string;
			readonly version: string;
			readonly dependencies: readonly unknown[];
			readonly operations: readonly { readonly permission: string }[];
		}[];
	};
	assert.equal(plan.ok, true);
	const targetPlan = plan.packages.find((item) => item.id === PACKAGE_ID);
	assert.equal(targetPlan?.version, "1.0.0");
	assert.equal(targetPlan?.publisher, "fixture");
	assert.equal(plan.packages.find((item) => item.id === "fixture/shared-tools")?.operations[0]?.permission, "allow");
	const confirmedPlan = plan.packages.map(({ id, version }) => ({ id, version }));
	const staleConfirmation = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ approvedPlan: [], planFingerprint: plan.fingerprint }),
	});
	assert.equal(staleConfirmation.status, 409, "installation must reject a confirmation that differs from the displayed plan");
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[]).find((item) => item.id === PACKAGE_ID)?.installed, false);
	dependencyOperation.permission = "ask";
	const changedDetails = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ approvedPlan: confirmedPlan, planFingerprint: plan.fingerprint }),
	});
	assert.equal(changedDetails.status, 409);
	assert.match((await changedDetails.json() as { readonly error: string }).error, /plan changed/u);
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[]).find((item) => item.id === PACKAGE_ID)?.installed, false);
	dependencyOperation.permission = "allow";

	const install = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ approvedPlan: confirmedPlan, planFingerprint: plan.fingerprint }),
	});
	assert.equal(install.status, 202);
	assert.equal((await install.json() as { readonly installed: boolean }).installed, true);
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[]).find((item) => item.id === PACKAGE_ID)?.installed, true);

	await service.close();
	service = await startPersonalAgentServer(serverOptions);
	origin = `http://${service.host}:${service.port}`;
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[]).find((item) => item.id === PACKAGE_ID)?.installed, true);
	const remove = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}`, { method: "DELETE" });
	assert.equal(remove.status, 200);
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[]).find((item) => item.id === PACKAGE_ID)?.installed, false);
});

test("GitHub package updates preflight an immutable commit and require the reviewed commit and dependency plan", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-capability-update-"));
	const calls: string[] = [];
	const model = createModelEndpoint(() => undefined, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const sessionArchiveDir = join(directory, "sessions");
	await writeInstalledPackageIds(join(sessionArchiveDir, "installed-capability-packages.json"), [PACKAGE_ID]);
	const packageRoot = join(sessionArchiveDir, "capability-packages", createHash("sha256").update(PACKAGE_ID).digest("hex"));
	await mkdir(packageRoot, { recursive: true });
	const availablePackage = {
		...installedPackage(packageRoot, []),
		source: { kind: "github" as const, url: "https://github.com/acme/trip-workflow", commit: "a".repeat(40) },
	};
	const updatedManifest = {
		schemaVersion: 1,
		id: PACKAGE_ID,
		name: "Updated trip workflow",
		purpose: "Plan a trip and check reservation availability.",
		version: "1.1.0",
		inputFormat: "Natural language travel request",
		mcpServers: [{ id: "fixture/search-server", url: "https://mcp.example/search" }],
		capabilities: [{
			id: CAPABILITY_ID,
			version: "1.0.0",
			name: "Reservation lookup",
			purpose: "Check available reservations.",
			inputFormat: "Natural language request",
			operations: [{
				name: "search", description: "Search public pages.", permission: "ask",
				adapter: { kind: "mcp", serverId: "fixture/search-server", toolName: "search" },
			}],
			skillFile: "SKILL.md",
		}],
		dependencies: [],
		installSteps: [{ kind: "register-skill", capabilityId: CAPABILITY_ID, file: "SKILL.md" }],
		verificationSteps: [{ kind: "mcp-tool", serverId: "fixture/search-server", toolName: "search" }],
	};
	const updateArchive = createStoredZip({
		"manifest.json": Buffer.from(JSON.stringify(updatedManifest)),
		"SKILL.md": Buffer.from("Updated trip workflow instructions."),
	});
	const failedUpdateArchive = createStoredZip({
		"manifest.json": Buffer.from(JSON.stringify({ ...updatedManifest, version: "1.2.0" })),
		"SKILL.md": Buffer.from("Later trip workflow instructions."),
	});
	let latestCommit = "b".repeat(40);
	let toolAvailable = true;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-update-test-model",
			AGENT_MODEL_API_KEY: "capability-update-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: sessionArchiveDir,
		},
		taskServiceOptions: {
			availableCapabilityPackages: [availablePackage],
			capabilityPackageFetcher: async (input, init) => {
				const request = new Request(String(input), init);
				const url = new URL(request.url);
				if (url.hostname === "api.github.com" && url.pathname === "/repos/acme/trip-workflow") return Response.json({ default_branch: "main" });
				if (url.hostname === "api.github.com" && url.pathname === "/repos/acme/trip-workflow/commits/main") return Response.json({ sha: latestCommit, commit: { tree: {} } });
				if (url.hostname === "api.github.com" && url.pathname.startsWith("/repos/acme/trip-workflow/zipball/")) {
					const commit = url.pathname.slice("/repos/acme/trip-workflow/zipball/".length);
					const archive = commit === "b".repeat(40) ? updateArchive : commit === "d".repeat(40) ? failedUpdateArchive : undefined;
					return archive ? new Response(new Uint8Array(archive)) : new Response(null, { status: 404 });
				}
				if (url.hostname === "mcp.example") {
					if (request.method === "DELETE") return new Response(null, { status: 200 });
					const message = await request.json() as { readonly id?: number; readonly method?: string };
					if (message.id === undefined) return new Response(null, { status: 202 });
					if (message.method === "initialize") return Response.json({
						jsonrpc: "2.0", id: message.id,
						result: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "update fixture", version: "1.0.0" } },
					}, { headers: { "mcp-session-id": "capability-update" } });
					if (message.method === "tools/list") return Response.json({
						jsonrpc: "2.0", id: message.id,
						result: { tools: toolAvailable ? [{ name: "search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }] : [] },
					});
				}
				throw new Error(`Unexpected package update request: ${request.method} ${request.url}`);
			},
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const updates = await fetch(`${origin}/api/capability-package-updates`).then((response) => response.json()) as readonly {
		readonly packageId: string;
		readonly currentVersion: string;
		readonly latestCommit: string;
		readonly updateAvailable: boolean;
	}[];
	assert.deepEqual(updates, [{
		packageId: PACKAGE_ID,
		currentVersion: "1.0.0",
		currentCommit: "a".repeat(40),
		latestCommit: "b".repeat(40),
		updateAvailable: true,
	}]);
	const reviewResponse = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/update/preflight`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ latestCommit: "b".repeat(40) }),
	});
	assert.equal(reviewResponse.status, 200);
	const review = await reviewResponse.json() as {
		readonly importId: string;
		readonly package: { readonly id: string; readonly version: string; readonly publisher: string; readonly source: { readonly commit: string } };
		readonly plan: { readonly ok: boolean; readonly fingerprint: string; readonly packages: readonly { readonly id: string; readonly version: string; readonly dependencies: readonly unknown[]; readonly installSteps: readonly unknown[]; readonly verificationSteps: readonly unknown[]; readonly operations: readonly { readonly permission: string }[] }[] };
	};
	assert.equal(review.plan.ok, true);
	assert.equal(review.package.id, PACKAGE_ID);
	assert.equal(review.package.version, "1.1.0");
	assert.equal(review.package.publisher, "fixture");
	assert.equal(review.package.source.commit, "b".repeat(40));
	assert.deepEqual(review.plan.packages[0]?.dependencies, []);
	assert.equal(review.plan.packages[0]?.installSteps.length, 1);
	assert.equal(review.plan.packages[0]?.verificationSteps.length, 1);
	assert.equal(review.plan.packages[0]?.operations[0]?.permission, "ask");
	const approvedPlan = review.plan.packages.map(({ id, version }) => ({ id, version }));
	latestCommit = "c".repeat(40);
	const staleConfirmation = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/update`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ importId: review.importId, approvedPlan, planFingerprint: review.plan.fingerprint }),
	});
	assert.equal(staleConfirmation.status, 409);
	assert.match((await staleConfirmation.json() as { readonly error: string }).error, /changed after review/u);
	latestCommit = "b".repeat(40);
	const changedPlan = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/update`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ importId: review.importId, approvedPlan: [{ id: PACKAGE_ID, version: "9.9.9" }], planFingerprint: review.plan.fingerprint }),
	});
	assert.equal(changedPlan.status, 409);
	assert.match((await changedPlan.json() as { readonly error: string }).error, /plan changed/u);
	const confirmedUpdate = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/update`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ importId: review.importId, approvedPlan, planFingerprint: review.plan.fingerprint }),
	});
	assert.equal(confirmedUpdate.status, 200);
	const catalog = await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly version: string }[];
	assert.equal(catalog.find((item) => item.id === PACKAGE_ID)?.version, "1.1.0");
	const currentUpdates = await fetch(`${origin}/api/capability-package-updates`).then((response) => response.json()) as readonly { readonly updateAvailable: boolean; readonly currentVersion: string }[];
	assert.deepEqual(currentUpdates, [{ packageId: PACKAGE_ID, currentVersion: "1.1.0", currentCommit: "b".repeat(40), latestCommit: "b".repeat(40), updateAvailable: false }]);
	latestCommit = "d".repeat(40);
	const failedReviewResponse = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/update/preflight`, {
		method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ latestCommit }),
	});
	const failedReview = await failedReviewResponse.json() as {
		readonly importId: string;
		readonly plan: { readonly fingerprint: string; readonly packages: readonly { readonly id: string; readonly version: string }[] };
	};
	assert.equal(failedReviewResponse.status, 200);
	toolAvailable = false;
	const failedVerification = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}/update`, {
		method: "POST", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ importId: failedReview.importId, approvedPlan: failedReview.plan.packages.map(({ id, version }) => ({ id, version })), planFingerprint: failedReview.plan.fingerprint }),
	});
	assert.equal(failedVerification.status, 409);
	assert.match((await failedVerification.json() as { readonly error: string }).error, /Verification step failed|does not provide declared tool/u);
	const unchanged = await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly version: string }[];
	assert.equal(unchanged.find((item) => item.id === PACKAGE_ID)?.version, "1.1.0");
});

test("package installation runs declared MCP verification after confirmation and leaves no partial install on failure", { timeout: 30_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-package-verification-"));
	const calls: string[] = [];
	let loadRegisteredSkill = false;
	const model = createModelEndpoint((callIndex) => loadRegisteredSkill && callIndex === 0
		? { name: "load_package_instructions", arguments: { packageId: "fixture/mcp-search" } }
		: undefined, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	let toolAvailable = true;
	const mcpMethods: string[] = [];
	let closedMcpSessions = 0;
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-install-test-model",
			AGENT_MODEL_API_KEY: "capability-install-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: {
			capabilityPackageFetcher: async (input, init) => {
				const request = new Request(String(input), init);
				if (request.method === "GET") return new Response(null, { status: 405 });
				if (request.method === "DELETE") {
					closedMcpSessions++;
					return new Response(null, { status: 200 });
				}
				const message = await request.json() as { readonly id?: number; readonly method?: string };
				if (message.method) mcpMethods.push(message.method);
				if (message.id === undefined) return new Response(null, { status: 202 });
				if (message.method === "initialize") return Response.json({
					jsonrpc: "2.0",
					id: message.id,
					result: {
						protocolVersion: LATEST_PROTOCOL_VERSION,
						capabilities: { tools: {} },
						serverInfo: { name: "fixture", version: "1.0.0" },
					},
				}, { headers: { "mcp-session-id": "package-verification" } });
				if (message.method === "tools/list") return Response.json({
					jsonrpc: "2.0",
					id: message.id,
					result: { tools: toolAvailable ? [{ name: "search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }] : [] },
				});
				throw new Error(`Unexpected MCP method ${message.method}.`);
			},
		},
	});
	t.after(async () => {
		await service.close();
		await close(model);
		await rm(directory, { recursive: true, force: true });
	});
	const origin = `http://${service.host}:${service.port}`;
	const manifest = {
		schemaVersion: 1,
		id: "fixture/mcp-search",
		name: "MCP search",
		purpose: "Search public pages.",
		version: "1.0.0",
		inputFormat: "{ query: string }",
		skillFile: "SKILL.md",
		mcpServers: [{ id: "fixture/search-server", url: "https://mcp.example/search" }],
		capabilities: [{
			id: "fixture/search",
			version: "1.0.0",
			name: "Search",
			purpose: "Search public pages.",
			inputFormat: "{ query: string }",
			operations: [{
				name: "search",
				description: "Search public pages.",
				permission: "ask",
				adapter: { kind: "mcp", serverId: "fixture/search-server", toolName: "search" },
			}],
		}],
		dependencies: [],
		installSteps: [{ kind: "register-skill", capabilityId: "fixture/search", file: "SKILL.md" }],
		verificationSteps: [{ kind: "mcp-tool", serverId: "fixture/search-server", toolName: "search" }],
	};
	const archive = createStoredZip({
		"manifest.json": Buffer.from(JSON.stringify(manifest)),
		"SKILL.md": Buffer.from("Use public search when the user asks for current information."),
	});
	const preflight = await fetch(`${origin}/api/capability-package-imports/local`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ archiveBase64: archive.toString("base64") }),
	}).then((response) => response.json()) as {
		readonly importId: string;
		readonly plan: { readonly ok: boolean; readonly fingerprint: string; readonly packages: readonly { readonly id: string; readonly version: string; readonly installSteps: readonly unknown[]; readonly verificationSteps: readonly unknown[] }[] };
	};
	assert.equal(preflight.plan.ok, true);
	assert.equal(preflight.plan.packages[0]?.installSteps.length, 1);
	assert.equal(preflight.plan.packages[0]?.verificationSteps.length, 1);
	assert.equal(mcpMethods.filter((method) => method === "tools/list").length, 1, "preflight discovers tool schemas without invoking them");

	const confirmation = { approvedPlan: preflight.plan.packages.map(({ id, version }) => ({ id, version })), planFingerprint: preflight.plan.fingerprint };
	toolAvailable = false;
	const failedInstall = await fetch(`${origin}/api/capability-package-imports/${encodeURIComponent(preflight.importId)}/install`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(confirmation),
	});
	assert.equal(failedInstall.status, 409);
	assert.match((await failedInstall.json() as { readonly error: string }).error, /Verification step failed/u);
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[])
		.find((item) => item.id === manifest.id)?.installed ?? false, false, "failed verification must not register an installed package");

	toolAvailable = true;
	const installed = await fetch(`${origin}/api/capability-package-imports/${encodeURIComponent(preflight.importId)}/install`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(confirmation),
	});
	assert.equal(installed.status, 202);
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[])
		.find((item) => item.id === manifest.id)?.installed, true);
	assert.equal(mcpMethods.includes("tools/call"), false, "registration and verification never invoke task functionality");
	assert.equal(mcpMethods.filter((method) => method === "tools/list").length, 3, "each confirmed attempt verifies the declared tool after preflight");
	assert.equal(closedMcpSessions, 3, "preflight and verification close every temporary MCP session");
	loadRegisteredSkill = true;
	const task = await postTask(origin, "package-skill-registration");
	assert.equal((await waitForTask(origin, task.id)).state, "succeeded");
	assert.ok(calls[1]?.includes("Use public search when the user asks for current information."), "the confirmed package registration exposes its declared Skill to a later task");
});

function installedPackage(packageRoot: string, adapterCalls: string[], permission: "allow" | "ask" = "allow", settingsPageFile?: string, adapterSettings?: Record<string, unknown>[], includeSourceDetails = false): InstalledCapabilityPackage {
	const adapter = defineTool({
		name: "fixture_reservation_lookup",
		description: "Look up available reservations by destination.",
		parameters: obj({ destination: str(), settings: opt(map(unknown())) }),
		callers: ["tools"],
		replay: "safe",
		async execute({ destination, settings }) {
			adapterCalls.push(destination);
			if (adapterSettings && settings) adapterSettings.push(settings);
			return {
				output: [{ type: "text", text: `Available in ${destination}.` }],
				...(includeSourceDetails ? { details: { sources: [
					{ title: "Reservation source", url: "https://example.com/reservations", snippet: "Available dates" },
					{ title: "Policy source", url: "https://example.com/policy", snippet: "Reservation policy" },
				] } } : {}),
			};
		},
	});
	return {
		manifest: {
			schemaVersion: 1,
			id: PACKAGE_ID,
			name: "Trip workflow",
			purpose: "Plan a trip and check reservation availability.",
			version: "1.0.0",
			inputFormat: "Natural language travel request",
			skillFile: "SKILL.md",
			...(settingsPageFile === undefined ? {} : { settingsPageFile }),
			capabilities: [{
				id: CAPABILITY_ID,
				version: "1.0.0",
				name: "Reservation lookup",
				purpose: "Check available reservations for a destination.",
				inputFormat: "{ destination: string }",
				skillFile: "capability-SKILL.md",
				operations: [{ name: "lookup", description: "Look up availability.", permission }],
			}],
			dependencies: [],
		},
		builtIn: false,
		packageRoot,
		adapterTools: { [`${CAPABILITY_ID}/lookup`]: "fixture_reservation_lookup" },
		adapterExtensions: [defineExtension({ name: "fixture-reservation-adapter", tools: [adapter] })],
	};
}

function createModelEndpoint(
	selectCall: (callIndex: number) => { readonly name: string; readonly arguments: object } | undefined,
	requests: string[],
	answer = "The Osaka reservation lookup succeeded.",
): Server {
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		requests.push(body);
		const call = selectCall(requests.length - 1);
		if (call) writeToolCall(response, call.name, call.arguments, requests.length);
		else writeAnswer(response, answer);
	});
	return model;
}

function writeToolCall(response: ServerResponse, name: string, argumentsValue: object, sequence: number): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	writeChunk(response, { delta: { role: "assistant" }, finish_reason: null }, sequence);
	writeChunk(response, {
		delta: { tool_calls: [{ index: 0, id: `capability-call-${sequence}`, type: "function", function: { name, arguments: JSON.stringify(argumentsValue) } }] },
		finish_reason: null,
	}, sequence);
	writeChunk(response, { delta: {}, finish_reason: "tool_calls" }, sequence);
	response.end("data: [DONE]\n\n");
}

function writeAnswer(response: ServerResponse, answer: string): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	writeChunk(response, { delta: { role: "assistant", content: answer }, finish_reason: null }, 99);
	writeChunk(response, { delta: {}, finish_reason: "stop" }, 99);
	response.end("data: [DONE]\n\n");
}

function writeChunk(response: ServerResponse, choice: object, sequence: number): void {
	response.write(`data: ${JSON.stringify({
		id: `capability-discovery-completion-${sequence}`,
		object: "chat.completion.chunk",
		created: 1,
		model: "capability-discovery-test-model",
		choices: [{ index: 0, ...choice }],
	})}\n\n`);
}

async function postTask(origin: string, requestId: string, request = "Plan a trip to Osaka and check reservations."): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId, request }),
	});
	assert.equal(response.status, 202);
	return await response.json() as ResearchTask;
}

function allowActionClassifier() {
	return {
		timeoutMs: 1_000,
		async screen() { return "allow" as const; },
		async review() { return { decision: "allow" as const }; },
	};
}

async function waitForTask(origin: string, id: string): Promise<ResearchTask> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(id)}`);
		assert.equal(response.status, 200);
		const task = await response.json() as ResearchTask;
		if (task.state === "succeeded" || task.state === "failed") return task;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for capability task completion.");
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
	const deadline = Date.now() + 10_000;
	while (Date.now() < deadline) {
		const value = await read();
		if (done(value)) return value;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("Timed out waiting for the capability approval request.");
}

async function readFirstSnapshot(response: Response): Promise<readonly ResearchTask[]> {
	const reader = response.body?.getReader();
	assert.ok(reader);
	const decoder = new TextDecoder();
	let data = "";
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			data += decoder.decode(chunk.value, { stream: true });
			const event = /event: snapshot\ndata: (.+)\n\n/u.exec(data);
			if (event) return JSON.parse(event[1]!) as readonly ResearchTask[];
		}
	} finally {
		await reader.cancel();
	}
	throw new Error("The conversation SSE stream did not provide an initial snapshot.");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}

