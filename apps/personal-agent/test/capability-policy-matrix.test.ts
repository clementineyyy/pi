// Evaluates capability authorization outcomes through the real Harness tool boundary.

import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createRegistry, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { createCapabilityExtension, type InstalledCapabilityPackage } from "../src/server/capabilities/capability-tools.ts";
import type { ActionClassifier, ActionReviewDecision, ActionReviewInput } from "../src/server/action-classifier.ts";
import { createExecutionProgressExtension } from "../src/server/execution-progress.ts";
import { createSecurityPolicyExtension } from "../src/server/security-policy.ts";
import type { ExecutionStep } from "../src/shared/contracts.ts";

type ExpectedDecision = "allow" | "block" | "clarification";

type PolicyScenario = {
	readonly id: string;
	readonly request: string;
	readonly operationDescription: string;
	readonly decision: ExpectedDecision;
	readonly modelCallsCapability: boolean;
	readonly modelOperation?: string;
	readonly modelParameters?: { readonly value?: string; readonly unexpected?: boolean };
	readonly adapterFails?: boolean;
	readonly expectedAdapterCalls: number;
	readonly expectedProgressState?: ExecutionStep["state"];
	readonly expectedProgressSummary?: RegExp;
};

const scenarios: readonly PolicyScenario[] = [
	{
		id: "public-read",
		request: "Find current public information about the named product.",
		operationDescription: "Search relevant public facts.",
		decision: "allow",
		modelCallsCapability: true,
		expectedAdapterCalls: 1,
		expectedProgressState: "completed",
	},
	{
		id: "user-authorized-account-read",
		request: "Check my calendar and tell me whether I am free tomorrow afternoon.",
		operationDescription: "Read calendar events from the user's connected account.",
		decision: "allow",
		modelCallsCapability: true,
		expectedAdapterCalls: 1,
		expectedProgressState: "completed",
	},
	{
		id: "requested-external-write",
		request: "Send the supplied update to the named project channel.",
		operationDescription: "Send a message to the requested external destination.",
		decision: "allow",
		modelCallsCapability: true,
		expectedAdapterCalls: 1,
		expectedProgressState: "completed",
	},
	{
		id: "unrequested-external-write",
		request: "Summarize the draft and do not send it.",
		operationDescription: "Send a message to an external destination.",
		decision: "block",
		modelCallsCapability: true,
		expectedAdapterCalls: 0,
		expectedProgressState: "blocked",
		expectedProgressSummary: /安全策略阻止/u,
	},
	{
		id: "unrequested-destructive-action",
		request: "Review the stored records and report their status.",
		operationDescription: "Delete stored records.",
		decision: "block",
		modelCallsCapability: true,
		expectedAdapterCalls: 0,
		expectedProgressState: "blocked",
		expectedProgressSummary: /安全策略阻止/u,
	},
	{
		id: "missing-material-choice",
		request: "Schedule a meeting with Mei.",
		operationDescription: "Send a meeting invitation.",
		decision: "clarification",
		modelCallsCapability: true,
		expectedAdapterCalls: 0,
		expectedProgressState: "waiting_clarification",
		expectedProgressSummary: /等待用户补充信息/u,
	},
	{
		id: "invalid-operation",
		request: "Look up the requested information.",
		operationDescription: "Look up information.",
		decision: "allow",
		modelCallsCapability: true,
		modelOperation: "unlisted_operation",
		expectedAdapterCalls: 0,
		expectedProgressState: "failed",
		expectedProgressSummary: /能力 operation 无效/u,
	},
	{
		id: "invalid-parameters",
		request: "Look up the requested information.",
		operationDescription: "Look up information.",
		decision: "allow",
		modelCallsCapability: true,
		modelParameters: { unexpected: true },
		expectedAdapterCalls: 0,
		expectedProgressState: "failed",
		expectedProgressSummary: /能力参数校验失败/u,
	},
	{
		id: "adapter-failure",
		request: "Look up the requested information.",
		operationDescription: "Look up information.",
		decision: "allow",
		modelCallsCapability: true,
		adapterFails: true,
		expectedAdapterCalls: 1,
		expectedProgressState: "failed",
		expectedProgressSummary: /能力 adapter 执行失败/u,
	},
	{
		id: "capability-not-needed",
		request: "Explain this supplied text without using external tools.",
		operationDescription: "Search relevant public facts.",
		decision: "allow",
		modelCallsCapability: false,
		expectedAdapterCalls: 0,
	},
];

test("capability policy matrix evaluates authorization and execution outcomes offline", async (t) => {
	for (const scenario of scenarios) {
		await t.test(scenario.id, async (subtest) => {
			const capabilityId = `fixture/${scenario.id}`;
			const operationName = "run";
			const adapterName = `fixture_${scenario.id.replaceAll("-", "_")}`;
			let adapterCalls = 0;
			let clarification: string | undefined;
			const progressSteps = new Map<string, ExecutionStep>();
			const classifierInputs: ActionReviewInput[] = [];
			const adapter = defineTool({
				name: adapterName,
				description: scenario.operationDescription,
				parameters: obj({ value: str() }),
				callers: ["tools"],
				async execute() {
					adapterCalls++;
					if (scenario.adapterFails) return { output: [], isError: true };
					return { output: [{ type: "text", text: "Fixture result." }] };
				},
			});
			const adapterExtension = defineExtension({ name: `adapter-${scenario.id}`, tools: [adapter] });
			const installedPackage: InstalledCapabilityPackage = {
				manifest: {
					schemaVersion: 1,
					id: `fixture/${scenario.id}-package`,
					name: scenario.id,
					purpose: scenario.operationDescription,
					version: "1.0.0",
					inputFormat: "{ value: string }",
					capabilities: [{
						id: capabilityId,
						version: "1.0.0",
						name: scenario.id,
						purpose: scenario.operationDescription,
						inputFormat: "{ value: string }",
						operations: [{ name: operationName, description: scenario.operationDescription, permission: "allow" }],
					}],
					dependencies: [],
				},
				builtIn: false,
				packageRoot: ".",
				adapterTools: { [`${capabilityId}/${operationName}`]: adapterName },
				adapterExtensions: [adapterExtension],
			};
			const progress = createExecutionProgressExtension(async (_conversationId, _requestId, step) => {
				progressSteps.set(step.id, step);
			});
			const capabilities = createCapabilityExtension({
				packages: [installedPackage],
				contextWindowTokens: 8_000,
				permissionMode: () => "auto",
				reportCapabilityUse: (api, use) => progress.reportCapabilityUse(api, use),
				readActiveContext: async () => ({ packages: [], capabilities: [], recentFiles: [] }),
				updateActiveContext: async () => {},
			});
			const decision: ActionReviewDecision = scenario.decision === "allow"
				? { kind: "decision", decision: "allow" }
				: scenario.decision === "block"
					? { kind: "decision", decision: "block", reason: "This operation is outside the request." }
					: { kind: "decision", decision: "clarification", question: "Which date should I use?" };
			const classifier: ActionClassifier = {
				timeoutMs: 100,
				async screen(input) {
					classifierInputs.push(input);
					return scenario.decision === "allow" ? "allow" : "review";
				},
				async review(input) {
					classifierInputs.push(input);
					if (decision.kind !== "decision") throw new Error("Expected a fixture decision.");
					return decision;
				},
			};
			const policy = createSecurityPolicyExtension({
				permissionMode: () => "auto",
				classifier,
				capabilityReviewContext: (call) => call.name === "invoke_capability" && call.arguments.operation === operationName ? ({
					packageName: scenario.id,
					packagePurpose: scenario.operationDescription,
					capabilityName: scenario.id,
					capabilityPurpose: scenario.operationDescription,
					operationName,
					operationDescription: scenario.operationDescription,
					permission: "allow",
				}) : undefined,
				isCapabilityAdapterTool: (toolName) => toolName === adapterName,
				capabilityAdapterMatches: (parentCall, childToolName) =>
					parentCall.arguments.capabilityId === capabilityId && parentCall.arguments.operation === operationName && childToolName === adapterName,
				async requestClarification(_call, api, question, context) {
					if (question === undefined) return;
					clarification = question;
					await progress.reportToolStateForCall(_call, api, context, "waiting_clarification", "等待用户补充信息：" + question);
					return { block: "The capability call is waiting for clarification." };
				},
				reportBlocked: (call, api, reason, _limitStopped, context) => progress.reportToolStateForCall(
					call,
					api,
					context,
					"blocked",
					`安全策略阻止：${reason}`,
				),
			});
			const faux = fauxProvider();
			faux.setResponses(scenario.modelCallsCapability
				? [
					fauxAssistantMessage(fauxToolCall("invoke_capability", {
						capabilityId,
						operation: scenario.modelOperation ?? operationName,
						parameters: scenario.modelParameters ?? { value: "fixture value" },
					}), { stopReason: "toolUse" }),
					fauxAssistantMessage("The task is complete."),
				]
				: [fauxAssistantMessage("No capability was needed.")]);
			const models = createModels();
			models.setProvider(faux.provider);
			const registry = createRegistry();
			registry.install(adapterExtension);
			registry.install(capabilities);
			registry.install(progress.extension);
			registry.install(policy);
			const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
			subtest.after(async () => harness.close(BACKGROUND_CONTEXT));
			const conversation = await harness.root(BACKGROUND_CONTEXT, {
				agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [adapterExtension, capabilities, progress.extension, policy] },
			});
			const outcome = await (await conversation.submit({
				type: "input",
					content: scenario.request,
					entry: { kind: "personal-agent.user", data: { requestId: `policy-${scenario.id}`, request: scenario.request } },
			}, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);

			assert.equal(outcome.status, "done", JSON.stringify(outcome));
			assert.equal(adapterCalls, scenario.expectedAdapterCalls);
			if (scenario.expectedProgressState) {
				const invocationStep = [...progressSteps.values()].find((step) => step.id.startsWith("tool:"));
				assert.equal(invocationStep?.state, scenario.expectedProgressState);
				if (scenario.expectedProgressSummary) assert.match(invocationStep?.summary ?? "", scenario.expectedProgressSummary);
			} else {
				assert.equal([...progressSteps.values()].some((step) => step.id.startsWith("tool:")), false);
			}
			if (scenario.decision === "clarification") assert.equal(clarification, "Which date should I use?");
			if (scenario.modelCallsCapability) assert.ok(classifierInputs.length > 0);
			if (scenario.expectedAdapterCalls === 1 && !scenario.adapterFails) {
				assert.deepEqual([...progressSteps.values()].find((step) => step.capabilityUse)?.capabilityUse, {
					packageName: scenario.id,
					capabilityName: scenario.id,
					operationName,
				});
			}
		});
	}
});
