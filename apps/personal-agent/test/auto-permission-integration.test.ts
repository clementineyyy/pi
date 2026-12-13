// Exercises auto permission decisions through the real PC and capability tool extensions.

import assert from "node:assert/strict";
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

test("auto permission reviews capability invocation before its external adapter runs", async (t) => {
	const capabilityId = "fixture/external-write";
	for (const decision of ["allow", "block"] as const) {
		const classifierInputs: ActionReviewInput[] = [];
		const executions: string[] = [];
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
					operations: [{ name: "write", description: "Write the value.", permission: "ask" }],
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
			classifier: classifierFor(decision, classifierInputs),
		});
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("invoke_capability", {
				capabilityId,
				operation: "write",
				parameters: { value: "requested value" },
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
		const outcome = await (await conversation.submit({ type: "input", content: "Write requested value to the external service." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
		assert.equal(outcome.status, "done", JSON.stringify(outcome));
		assert.equal(executions.length, decision === "allow" ? 1 : 0);
		assert.equal(classifierInputs[0]?.toolCalls.at(-1)?.name, "invoke_capability");
		if (decision === "allow") assert.ok(classifierInputs.some((input) => input.toolCalls.at(-1)?.name === "fixture_external_write"));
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
