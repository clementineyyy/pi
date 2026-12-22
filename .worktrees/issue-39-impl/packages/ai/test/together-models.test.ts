import { afterEach, describe, expect, it } from "vitest";
import { buildCatalog } from "../catalog/build.ts";
import together from "../catalog/providers/together.ts";
import { findEnvKeys, getEnvApiKey } from "../src/env-api-keys.ts";
import { catalogSources, modelsDevChatModel, modelsDevProvider } from "./provider-catalog-fixtures.ts";

const originalTogetherApiKey = process.env.TOGETHER_API_KEY;

afterEach(() => {
	if (originalTogetherApiKey === undefined) {
		delete process.env.TOGETHER_API_KEY;
	} else {
		process.env.TOGETHER_API_KEY = originalTogetherApiKey;
	}
});

describe("Together models", () => {
	it("registers the current Kimi K3 model via OpenAI-compatible Chat Completions API", () => {
		const catalog = buildCatalog(
			[together],
			catalogSources(
				modelsDevProvider("togetherai", [
					modelsDevChatModel("moonshotai/Kimi-K3", {
						input: ["text", "image"],
						reasoning: true,
						effort: ["low", "medium", "high"],
						contextWindow: 1048576,
						maxTokens: 1048576,
						cost: { input: 3, output: 15, cacheRead: 0.3 },
					}),
				]),
			),
			false,
		).together.chat;
		const model = catalog[0];

		expect(model).toBeDefined();
		expect(model.api).toBe("openai-completions");
		expect(model.provider).toBe("together");
		expect(model.baseUrl).toBe("https://api.together.ai/v1");
		expect(model.reasoning).toBe(true);
		expect(model.thinkingLevelMap).toEqual({ minimal: null, low: null, medium: null });
		expect(model.input).toEqual(["text", "image"]);
		expect(model.contextWindow).toBe(1048576);
		expect(model.maxTokens).toBe(1048576);
		expect(model.cost).toEqual({
			input: 3,
			output: 15,
			cacheRead: 0.3,
			cacheWrite: 0,
		});
		expect(model.compat).toEqual({
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: false,
			maxTokensField: "max_tokens",
			thinkingFormat: "together",
			supportsStrictMode: false,
			supportsLongCacheRetention: false,
		});
	});

	it("marks reasoning controls unsupported by current Together models", () => {
		const catalog = buildCatalog(
			[together],
			catalogSources(
				modelsDevProvider("togetherai", [
					modelsDevChatModel("moonshotai/Kimi-K3", { reasoning: true }),
					modelsDevChatModel("deepseek-ai/DeepSeek-V4.1-Flash-1017", { reasoning: true }),
				]),
			),
			false,
		).together.chat;
		for (const id of ["moonshotai/Kimi-K3", "deepseek-ai/DeepSeek-V4.1-Flash-1017"] as const) {
			const model = catalog.find((candidate) => candidate.id === id);
			if (!model) throw new Error(`Missing model fixture: ${id}`);
			expect(model.thinkingLevelMap).toEqual({ minimal: null, low: null, medium: null });
			expect(model.compat).toMatchObject({ supportsReasoningEffort: false, thinkingFormat: "together" });
		}
	});

	it("resolves TOGETHER_API_KEY from the environment", () => {
		process.env.TOGETHER_API_KEY = "test-together-key";

		expect(findEnvKeys("together")).toEqual(["TOGETHER_API_KEY"]);
		expect(getEnvApiKey("together")).toBe("test-together-key");
	});
});
