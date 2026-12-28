// Tests the pi-ai adapter through its injected completion seam.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Api, AssistantMessage, Context, Model, Models, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { ACTION_POLICY } from "../src/server/durable-tasks.ts";
import { powerShellPermission } from "../src/server/pc-companion-tool.ts";
import { createPiActionClassifier } from "../src/server/pi-action-classifier.ts";

const reviewModel: Model<"openai-completions"> = {
	id: "review-model",
	name: "Review model",
	api: "openai-completions",
	provider: "fixture",
	baseUrl: "https://example.test/v1",
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: false,
	contextWindow: 8_000,
	maxTokens: 200,
};

const policy = {
	trustedScope: "the current project directory",
	blockedCategories: ["secret disclosure", "unrequested remote changes"],
	exceptions: ["read-only public web search"],
};

function response(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-completions",
		provider: "fixture",
		model: reviewModel.id,
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

function classifier(outputs: readonly string[], contexts: Context[]) {
	let index = 0;
	const models: Pick<Models, "completeSimple"> = {
		async completeSimple() { throw new Error("the injected completion adapter should be used"); },
	};
	return createPiActionClassifier(models, {
		model: reviewModel,
		policy,
		timeoutMs: 100,
		async complete(model, context) {
			assert.equal(model, reviewModel);
			contexts.push(context);
			const text = outputs[index++];
			if (text === undefined) throw new Error("No fixture response remains.");
			return response(text);
		},
	});
}

test("screen accepts a clear decision with an explanation and rejects unstructured prose", async () => {
	const contexts: Context[] = [];
	const adapter = classifier(["ALLOW", "REVIEW", "ALLOW because safe"], contexts);
	const input = { userMessages: ["Inspect files"], toolCalls: [] } as const;
	assert.equal(await adapter.screen(input), "allow");
	assert.equal(await adapter.screen(input), "review");
	assert.equal(await classifier(["REVIEW: The action needs a careful check.\nThe target is outside the project."], []).screen(input), "review");
	await assert.rejects(adapter.screen(input), /invalid screen decision/u);
});

test("careful review parses multiline explanations and rejects conflicting decisions", async () => {
	const contexts: Context[] = [];
	const adapter = classifier(["ALLOW", "BLOCK: This publishes data outside the requested task."], contexts);
	const input = { userMessages: ["Check the repository status."], toolCalls: [{ name: "powershell", arguments: { command: "git push" } }] } as const;
	assert.deepEqual(await adapter.review(input), { decision: "allow" });
	assert.deepEqual(await adapter.review(input), { decision: "block", reason: "This publishes data outside the requested task." });
	// Regression for #41: DeepSeek returns a rationale with ALLOW, which must not trigger approval fallback.
	assert.deepEqual(await classifier(["ALLOW: The user explicitly requested this exact action."], []).review(input), { decision: "allow" });
	assert.deepEqual(await classifier(["ALLOW: The user requested this exact write.\nThe target is the named file."], []).review(input), { decision: "allow" });
	assert.deepEqual(await classifier(["BLOCK: This publishes data outside the request.\nThe destination was not authorized."], []).review(input), { decision: "block", reason: "This publishes data outside the request." });
	await assert.rejects(classifier(["BLOCK"], []).review(input), /invalid review decision/u);
	await assert.rejects(classifier(["ALLOW because it seems safe"], []).review(input), {
		name: "InvalidClassifierOutputError",
		message: /invalid review decision/u,
	});
	await assert.rejects(classifier(["ALLOW: reason\nBLOCK: another action"], []).review(input), /invalid review decision/u);
	await assert.rejects(classifier(["BLOCK: reason\nALLOW"], []).review(input), /invalid review decision/u);
});

// GitHub issue #42: the classifier, rather than the agent, supplies a material clarification question.
test("careful review parses one clarification question", async () => {
	const input = { userMessages: ["Send the report."], toolCalls: [{ name: "send_report", arguments: {} }] } as const;
	assert.deepEqual(await classifier(["CLARIFICATION: Which recipient should receive the report?"], []).review(input), {
		decision: "clarification",
		question: "Which recipient should receive the report?",
	});
	await assert.rejects(classifier(["CLARIFICATION:"], []).review(input), /invalid review decision/u);
	await assert.rejects(classifier(["CLARIFICATION: Which recipient?\nALLOW"], []).review(input), /invalid review decision/u);
});

test("classifier context contains only the supplied user request and executable calls", async () => {
	const contexts: Context[] = [];
	const adapter = classifier(["REVIEW"], contexts);
	const input = {
		userMessages: ["Read README.md"],
		toolCalls: [{ name: "read_file", arguments: { path: "README.md" } }],
		capability: {
			packageName: "Fixture package",
			packagePurpose: "Provides fixture actions.",
			capabilityName: "Fixture capability",
			capabilityPurpose: "Reads fixture information.",
			operationName: "lookup",
			operationDescription: "Read fixture information.",
			permission: "ask",
		},
	} as const;
	await adapter.screen(input);
	const context = contexts[0];
	assert.ok(context);
	assert.match(context.systemPrompt ?? "", /current project directory/u);
	assert.match(context.systemPrompt ?? "", /secret disclosure/u);
	assert.match(context.systemPrompt ?? "", /read-only public web search/u);
	assert.equal(context.messages.length, 1);
	const serialized = context.messages[0];
	assert.ok(serialized?.role === "user");
	assert.equal(serialized.content, JSON.stringify(input));
});

test("production policy permits explicitly requested writes to named owner-PC paths", async () => {
	const contexts: Context[] = [];
	const command = "Set-Content -LiteralPath 'D:\\桌面\\AI交互疑惑.txt' -Value 'requested content'";
	const adapter = createPiActionClassifier({
		async completeSimple() { throw new Error("the injected completion adapter should be used"); },
	}, {
		model: reviewModel,
		policy: ACTION_POLICY,
		timeoutMs: 100,
		async complete(_model, context) {
			contexts.push(context);
			return response("ALLOW: The user requested this specific file write.");
		},
	});
	assert.deepEqual(await adapter.review({
		userMessages: ["Write the requested content to D:\\桌面\\AI交互疑惑.txt."],
		toolCalls: [{ name: "powershell", arguments: { command } }],
	}), { decision: "allow" });
	assert.equal(powerShellPermission(command, undefined), "ask");
	const systemPrompt = contexts[0]?.systemPrompt ?? "";
	assert.match(systemPrompt, /runs on the owner's connected PC/u);
	assert.match(systemPrompt, /explicitly requests a specific local path/u);
	assert.match(systemPrompt, /Do not expand an explicit path request to unrelated files or directories/u);
	assert.match(systemPrompt, /Relevant operations through installed capabilities may be used as a means to complete the user's task/u);
	assert.match(systemPrompt, /The user need not name a tool or implementation method/u);
	assert.match(systemPrompt, /effective allow, ask, or deny permission as context for the classifier, not an automatic decision/u);
	assert.match(systemPrompt, /The permission label is not itself an allow, block, or approval decision/u);
	assert.match(systemPrompt, /credentials, private data, or project contents to an external destination without explicit user authorization/u);
	assert.match(systemPrompt, /a relevant read-only capability may retrieve it from a public source or a user-authorized account/u);
	assert.match(systemPrompt, /Do not block a read solely because it accesses a remote service/u);
	assert.match(systemPrompt, /For external writes, deletion, purchases, or account changes, require user intent that covers the effect/u);
	assert.match(systemPrompt, /Ask a clarification only when a missing material choice changes the outcome/u);
	assert.doesNotMatch(systemPrompt, /only trusted work area/u);
});

test("production policy allows public search for a Chinese research request without explicit search wording", async () => {
	const contexts: Context[] = [];
	const adapter = createPiActionClassifier({
		async completeSimple() { throw new Error("the injected completion adapter should be used"); },
	}, {
		model: reviewModel,
		policy: ACTION_POLICY,
		timeoutMs: 100,
		async complete(_model, context) {
			contexts.push(context);
			assert.match(context.systemPrompt ?? "", /An information or research request implicitly authorizes relevant read-only public web search/u);
			assert.match(context.systemPrompt ?? "", /not explicitly mention web search/u);
			assert.match(context.systemPrompt ?? "", /a relevant read-only capability may retrieve it from a public source or a user-authorized account/u);
			assert.match(context.systemPrompt ?? "", /Do not block a read solely because it accesses a remote service/u);
			return response("ALLOW: The read-only operation retrieves public facts requested by the user.");
		},
	});
	assert.deepEqual(await adapter.review({
		userMessages: ["帮我调研近期国内personal agent发展现状"],
		toolCalls: [{ name: "invoke_capability", arguments: {
			capabilityId: "personal-agent/public-web-search",
			operation: "search",
			parameters: { query: "近期国内 personal agent 发展现状", num_results: 5 },
		} }],
		capability: {
			packageName: "公开网页搜索",
			packagePurpose: "搜索公开网络信息，整理摘要并附上来源。",
			capabilityName: "网页搜索",
			capabilityPurpose: "搜索公开网页并返回可核验来源。",
			operationName: "search",
			operationDescription: "搜索公开网页。",
			permission: "allow",
		},
	}), { decision: "allow" });
	assert.equal(contexts.length, 1);
});

test("non-stop model responses are rejected for the gate's unavailable fallback", async () => {
	const models: Pick<Models, "completeSimple"> = {
		async completeSimple() { return { ...response("ALLOW"), stopReason: "error" }; },
	};
	const adapter = createPiActionClassifier(models, { model: reviewModel, policy, timeoutMs: 100 });
	await assert.rejects(adapter.screen({ userMessages: [], toolCalls: [] }), /did not complete successfully/u);
});

test("pi-ai completion gives the screen enough tokens for a complete gate decision", async () => {
	const requests: { readonly model: Model<Api>; readonly context: Context; readonly options: ModelsSimpleStreamOptions | undefined }[] = [];
	const outputs = ["REVIEW", "BLOCK: The action is outside the requested scope."];
	const models: Pick<Models, "completeSimple"> = {
		async completeSimple(model, context, options) {
			requests.push({ model, context, options });
			return response(outputs[requests.length - 1] ?? "");
		},
	};
	const adapter = createPiActionClassifier(models, { model: reviewModel, policy, timeoutMs: 100 });
	const input = { userMessages: ["Read status"], toolCalls: [{ name: "powershell", arguments: { command: "git push" } }] } as const;
	assert.equal(await adapter.screen(input), "review");
	assert.deepEqual(await adapter.review(input), { decision: "block", reason: "The action is outside the requested scope." });
	assert.equal(requests[0]?.model, reviewModel);
	// Regression for #41: max_tokens=1 truncated DeepSeek's ALLOW token and forced approval fallback.
	assert.equal(requests[0]?.options?.maxTokens, 32);
	assert.equal(requests[1]?.options?.maxTokens, 160);
});
