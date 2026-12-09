// Exercises package and capability discovery through task submission and conversation SSE.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import type { InstalledCapabilityPackage } from "../src/server/capabilities/capability-tools.ts";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

const PACKAGE_ID = "fixture/trip-workflow";
const CAPABILITY_ID = "fixture/reservation-lookup";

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
	}, calls);
	await listen(model);
	const modelAddress = model.address() as AddressInfo;
	const adapterCalls: string[] = [];
	const packageDefinition = installedPackage(packageRoot, adapterCalls);
	const service = await startPersonalAgentServer({
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-discovery-test-model",
			AGENT_MODEL_API_KEY: "capability-discovery-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { capabilityPackages: [packageDefinition] },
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
	const archiveExport = await fetch(`${origin}/api/export`).then((response) => response.json()) as { readonly files: readonly { readonly content: string }[] };
	assert.ok(archiveExport.files.some((file) => file.content.includes("capability.context.updated")), "active capability context should be persisted to the session archive");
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
		taskServiceOptions: { capabilityPackages: [installedPackage(packageRoot, [], "allow", "settings.html", adapterSettings)] },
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

test("a user permission rule can deny an installed capability before its adapter runs", { timeout: 30_000 }, async (t) => {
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
	assert.deepEqual(adapterCalls, [], "a deny decision must stop execution before the adapter call");
	const approvals = await fetch(`${origin}/api/approvals`).then((response) => response.json()) as readonly unknown[];
	assert.deepEqual(approvals, [], "denied work must not create an approval request");
	assert.ok(calls[1]?.includes("Operation fixture/reservation-lookup/lookup is blocked"), "the model should receive the permission denial as the tool result");
});

test("an ask permission waits for a user decision before invoking the installed adapter", { timeout: 30_000 }, async (t) => {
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
	const calls: string[] = [];
	const model = createModelEndpoint((callIndex) => callIndex === 0
		? { name: "invoke_capability", arguments: { capabilityId: CAPABILITY_ID, operation: "lookup", parameters: {} } }
		: undefined, calls);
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
		taskServiceOptions: { capabilityPackages: [installedPackage(packageRoot, adapterCalls, "ask")] },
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
	assert.deepEqual(adapterCalls, []);
	assert.ok(calls[1]?.includes("destination"), "the harness should return a missing-required-field error to the model");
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
	const availablePackage = installedPackage(packageRoot, []);
	const serverOptions = {
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${modelAddress.port}`,
			AGENT_MODEL_ID: "capability-installation-test-model",
			AGENT_MODEL_API_KEY: "capability-installation-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
		taskServiceOptions: { availableCapabilityPackages: [availablePackage] },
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
		readonly packages: readonly {
			readonly id: string;
			readonly name: string;
			readonly publisher: string;
			readonly version: string;
			readonly dependencies: readonly unknown[];
			readonly operations: readonly unknown[];
		}[];
	};
	assert.equal(plan.ok, true);
	assert.equal(plan.packages[0]?.id, PACKAGE_ID);
	assert.equal(plan.packages[0]?.version, "1.0.0");
	assert.equal(plan.packages[0]?.publisher, "fixture");
	const staleConfirmation = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ approvedPlan: [] }),
	});
	assert.equal(staleConfirmation.status, 409, "installation must reject a confirmation that differs from the displayed plan");
	assert.equal((await fetch(`${origin}/api/capability-packages`).then((response) => response.json()) as readonly { readonly id: string; readonly installed: boolean }[]).find((item) => item.id === PACKAGE_ID)?.installed, false);

	const install = await fetch(`${origin}/api/capability-packages/${encodeURIComponent(PACKAGE_ID)}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ approvedPlan: plan.packages }),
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

function installedPackage(packageRoot: string, adapterCalls: string[], permission: "allow" | "ask" = "allow", settingsPageFile?: string, adapterSettings?: Record<string, unknown>[]): InstalledCapabilityPackage {
	const adapter = defineTool({
		name: "fixture_reservation_lookup",
		description: "Look up available reservations by destination.",
		parameters: obj({ destination: str(), settings: opt(map(unknown())) }),
		callers: ["tools"],
		replay: "safe",
		async execute({ destination, settings }) {
			adapterCalls.push(destination);
			if (adapterSettings && settings) adapterSettings.push(settings);
			return { output: [{ type: "text", text: `Available in ${destination}.` }] };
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
): Server {
	const model = createServer(async (request, response) => {
		if (request.method !== "POST" || request.url !== "/chat/completions") return response.writeHead(404).end();
		let body = "";
		for await (const chunk of request) body += chunk.toString();
		requests.push(body);
		const call = selectCall(requests.length - 1);
		if (call) writeToolCall(response, call.name, call.arguments, requests.length);
		else writeAnswer(response);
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

function writeAnswer(response: ServerResponse): void {
	response.writeHead(200, { "Content-Type": "text/event-stream" });
	writeChunk(response, { delta: { role: "assistant", content: "The Osaka reservation lookup succeeded." }, finish_reason: null }, 99);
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

async function postTask(origin: string, requestId: string): Promise<ResearchTask> {
	const response = await fetch(`${origin}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId, request: "Plan a trip to Osaka and check reservations." }),
	});
	assert.equal(response.status, 202);
	return await response.json() as ResearchTask;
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


