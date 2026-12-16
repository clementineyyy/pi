// Exercises auto permission decisions through the real PC and capability tool extensions.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { createCapabilityExtension, type InstalledCapabilityPackage } from "../src/server/capabilities/capability-tools.ts";
import { createPcCompanionExtension } from "../src/server/pc-companion-tool.ts";
import { PcCommandBroker } from "../src/server/pc-companion.ts";
import type { ActionClassifier, ActionReviewInput } from "../src/server/action-classifier.ts";
import { createSecurityPolicyExtension } from "../src/server/security-policy.ts";
import { createProjectFileWorkspace } from "../src/server/project-file-tools.ts";

test("an explicit PC request with a relative path blocks cloud write and dispatches through PC", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-pc-file-routing-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspace = await createProjectFileWorkspace(root);
	const broker = new PcCommandBroker();
	const command = "Set-Content -Path 'notes.txt' -Value 'hello world'";
	const commandWaiter = broker.next(2_000);
	const pc = createPcCompanionExtension(broker, async () => {}, { permissionMode: () => "auto" });
	const classifierInputs: ActionReviewInput[] = [];
	const policy = createSecurityPolicyExtension({
		permissionMode: () => "auto",
		projectFileDenyReason: workspace.projectFileDenyReason,
		projectFileOperationAllowed: workspace.canAutoAllowProjectFileCall,
		classifier: classifierFor("allow", classifierInputs),
	});
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("write", { path: "notes.txt", content: "hello world" }), { stopReason: "toolUse" }),
		fauxAssistantMessage(fauxToolCall("powershell", { command }), { stopReason: "toolUse" }),
		fauxAssistantMessage("I wrote notes.txt on the PC."),
		fauxAssistantMessage(fauxToolCall("read", { path: "cloud-notes.txt" }), { stopReason: "toolUse" }),
		fauxAssistantMessage("I wrote cloud-notes.txt in the project."),
	]);
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(workspace.extension);
	registry.install(pc);
	registry.install(policy);
	const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => workspace.env }, BACKGROUND_CONTEXT);
	t.after(async () => harness.close(BACKGROUND_CONTEXT));
	const conversation = await harness.root(BACKGROUND_CONTEXT, {
		agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [workspace.extension, pc, policy] },
	});
	const first = await conversation.submit({
		type: "input",
		content: "在我的 PC 上把 notes.txt 写入 hello world。",
		requestId: "pc-relative-path",
		entry: { kind: "personal-agent.user", data: { requestId: "pc-relative-path", request: "在我的 PC 上把 notes.txt 写入 hello world。" } },
	}, BACKGROUND_CONTEXT);
	const dispatched = await commandWaiter;
	assert.equal(dispatched?.kind, "execute");
	if (dispatched?.kind !== "execute") throw new Error("The PC-directed file operation was not dispatched to the companion.");
	assert.equal(dispatched.command, command);
	assert.equal(broker.report(dispatched.commandId, { state: "exited", stdout: "written", stderr: "", exitCode: 0 }), "accepted");
	assert.equal((await first.wait(BACKGROUND_CONTEXT)).status, "done");
	assert.deepEqual(await readdir(root), [], "the cloud project must not receive the PC-directed file");
	assert.equal(classifierInputs.at(-1)?.toolCalls.at(-1)?.name, "powershell");

	await writeFile(join(root, "cloud-notes.txt"), "cloud content\n");
	const second = await conversation.submit({
		type: "input",
		content: "Write cloud-notes.txt in the cloud project.",
		requestId: "cloud-relative-path",
		entry: { kind: "personal-agent.user", data: { requestId: "cloud-relative-path", request: "Write cloud-notes.txt in the cloud project." } },
	}, BACKGROUND_CONTEXT);
	assert.equal((await second.wait(BACKGROUND_CONTEXT)).status, "done");
	const history = await conversation.entries({ order: "ascending" }, 100, undefined, BACKGROUND_CONTEXT);
	const cloudRead = history.items.flatMap((entry) => entry.model ?? []).find((message) => message.role === "toolResult" && message.toolName === "read");
	assert.ok(cloudRead?.role === "toolResult", "a later cloud request should still reach the cloud read tool");
	assert.equal(cloudRead.isError, false);
	assert.equal(await readFile(join(root, "cloud-notes.txt"), "utf8"), "cloud content\n");
});

test("auto permission reviews PowerShell against the user's request before PC dispatch", async (t) => {
	const command = "New-Item -ItemType File -Path report.txt";
	for (const decision of ["allow", "block"] as const) {
		const classifierInputs: ActionReviewInput[] = [];
		const broker = new PcCommandBroker();
		const commandWaiter = broker.next(200);
		const pc = createPcCompanionExtension(broker, async () => {}, { permissionMode: () => "auto" });
		const policy = createSecurityPolicyExtension({
			permissionMode: () => "auto",
			classifier: classifierFor(decision, classifierInputs),
		});
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("powershell", { command }), { stopReason: "toolUse" }),
			fauxAssistantMessage("I handled the PowerShell request."),
		]);
		const models = createModels();
		models.setProvider(faux.provider);
		const registry = createRegistry();
		registry.install(pc);
		registry.install(policy);
		const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
		t.after(async () => harness.close(BACKGROUND_CONTEXT));
		const conversation = await harness.root(BACKGROUND_CONTEXT, {
			agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [pc, policy] },
		});
		const submission = await conversation.submit({ type: "input", content: "Create report.txt on my PC." }, BACKGROUND_CONTEXT);
		if (decision === "allow") {
			const dispatched = await commandWaiter;
			assert.equal(dispatched?.kind, "execute");
			if (dispatched?.kind !== "execute") throw new Error("The allowed PowerShell command was not dispatched.");
			assert.equal(dispatched.command, command);
			assert.equal(broker.report(dispatched.commandId, { state: "exited", stdout: "created", stderr: "", exitCode: 0 }), "accepted");
		} else {
			assert.equal(await commandWaiter, undefined, "a blocked PowerShell call must not reach the PC broker");
		}
		const outcome = await submission.wait(BACKGROUND_CONTEXT);
		assert.equal(outcome.status, "done", JSON.stringify(outcome));
		assert.equal(classifierInputs[0]?.toolCalls.at(-1)?.name, "powershell");
	}
});

test("auto permission lets the classifier decide every capability permission", async (t) => {
	const capabilityId = "fixture/external-write";
	for (const permission of ["allow", "ask", "deny"] as const) {
		for (const decision of ["allow", "block"] as const) {
			const classifierInputs: ActionReviewInput[] = [];
			const executions: string[] = [];
			const value = decision === "block" ? "test-secret-credential" : "requested value";
			const adapter = defineTool({
				name: "fixture_external_write",
				description: "Writes a fixture value to an external service.",
				parameters: obj({ value: str() }),
				callers: ["tools"],
				replay: "safe",
				async execute({ value }) {
					executions.push(value);
					return { output: [{ type: "text", text: "External value saved." }] };
				},
			});
			const adapterExtension = defineExtension({ name: "fixture-external-adapter", tools: [adapter] });
			const installedPackage: InstalledCapabilityPackage = {
				manifest: {
					schemaVersion: 1,
					id: "fixture/permission-package",
					name: "Permission test package",
					purpose: "Tests external permission review.",
					version: "1.0.0",
					inputFormat: "A value to write.",
					capabilities: [{
						id: capabilityId,
						version: "1.0.0",
						name: "External write",
						purpose: "Writes a value to an external service.",
						inputFormat: "{ value: string }",
						operations: [{ name: "write", description: "Write the value.", permission }],
					}],
					dependencies: [],
				},
				builtIn: false,
				packageRoot: ".",
				adapterTools: { [`${capabilityId}/write`]: "fixture_external_write" },
				adapterExtensions: [adapterExtension],
			};
			const capabilities = createCapabilityExtension({
				packages: [installedPackage],
				contextWindowTokens: 8_000,
				permissionMode: () => "auto",
				readActiveContext: async () => ({ packages: [], capabilities: [], recentFiles: [] }),
				updateActiveContext: async () => {},
			});
			const policy = createSecurityPolicyExtension({
				permissionMode: () => "auto",
				isCapabilityAdapterTool: (toolName) => toolName === "fixture_external_write",
				capabilityAdapterMatches: (parentCall, childToolName) =>
					parentCall.arguments.capabilityId === capabilityId && parentCall.arguments.operation === "write" && childToolName === "fixture_external_write",
				capabilityReviewContext: (call) => call.name === "invoke_capability" ? ({
					packageName: "Permission test package",
					packagePurpose: "Tests external permission review.",
					capabilityName: "External write",
					capabilityPurpose: "Writes a value to an external service.",
					operationName: "write",
					operationDescription: "Write the value.",
					permission,
				}) : undefined,
				classifier: {
					timeoutMs: 100,
					async screen(input) { classifierInputs.push(input); return decision === "allow" ? "allow" : "review"; },
					async review(input) { classifierInputs.push(input); return { decision: "block", reason: "The external write is outside the task." }; },
				},
			});
			const faux = fauxProvider();
			faux.setResponses([
				fauxAssistantMessage(fauxToolCall("invoke_capability", {
					capabilityId,
					operation: "write",
					parameters: { value },
				}), { stopReason: "toolUse" }),
				fauxAssistantMessage("I handled the capability request."),
			]);
			const models = createModels();
			models.setProvider(faux.provider);
			const registry = createRegistry();
			registry.install(adapterExtension);
			registry.install(capabilities);
			registry.install(policy);
			const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
			t.after(async () => harness.close(BACKGROUND_CONTEXT));
			const conversation = await harness.root(BACKGROUND_CONTEXT, {
				agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [adapterExtension, capabilities, policy] },
			});
			const outcome = await (await conversation.submit({ type: "input", content: "Write the supplied value to the external service." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
			assert.equal(outcome.status, "done", JSON.stringify(outcome));
			assert.equal(executions.length, decision === "allow" ? 1 : 0);
			assert.ok(classifierInputs.every((input) => input.toolCalls.at(-1)?.name === "invoke_capability"), "the adapter tool should inherit the classifier decision for its parent capability operation");
			assert.equal(classifierInputs[0]?.toolCalls.at(-1)?.name, "invoke_capability");
			assert.equal(classifierInputs[0]?.capability?.permission, permission);
			assert.equal(classifierInputs[0]?.capability?.operationDescription, "Write the value.");
			if (decision === "block") assert.deepEqual(classifierInputs[0]?.toolCalls.at(-1)?.arguments.parameters, { value });
		}
	}
});

function classifierFor(decision: "allow" | "block", inputs: ActionReviewInput[]): ActionClassifier {
	return {
		timeoutMs: 100,
		async screen(input) {
			inputs.push(input);
			return "review";
		},
		async review(input) {
			inputs.push(input);
			return decision === "allow" ? { decision: "allow" } : { decision: "block", reason: "This side effect is not aligned with the user's request." };
		},
	};
}
