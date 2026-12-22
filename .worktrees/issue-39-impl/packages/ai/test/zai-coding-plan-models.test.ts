import { expect, it } from "vitest";
import { buildCatalog } from "../catalog/build.ts";
import zai from "../catalog/providers/zai.ts";
import zaiCodingCn from "../catalog/providers/zai-coding-cn.ts";
import { catalogSources, modelsDevChatModel, modelsDevProvider } from "./provider-catalog-fixtures.ts";

function codingPlanCatalog() {
	const apiModels = [
		modelsDevChatModel("glm-5.2", { cost: { input: 1.4, output: 4.4, cacheRead: 0.26 } }),
		modelsDevChatModel("glm-5.3", { cost: { input: 1.4, output: 4.4, cacheRead: 0.26 } }),
		modelsDevChatModel("glm-5.4", { cost: { input: 1.4, output: 4.4, cacheRead: 0.26 } }),
	];
	const planModels = [
		modelsDevChatModel("glm-5.2", { reasoning: true, effort: ["low", "high"] }),
		modelsDevChatModel("glm-5.3", { reasoning: true, effort: ["low", "high"] }),
		modelsDevChatModel("glm-5.2-highspeed", { reasoning: true, effort: ["low", "high"] }),
		modelsDevChatModel("glm-5.3-highspeed", { reasoning: true, effort: ["low", "high"] }),
		modelsDevChatModel("glm-5.4", {
			input: ["text", "image"],
			reasoning: true,
			effort: ["low", "high"],
			contextWindow: 1000000,
			maxTokens: 131072,
		}),
	];
	const sources = {
		...modelsDevProvider("zai", apiModels),
		...modelsDevProvider("zai-coding-plan", planModels),
		...modelsDevProvider("zhipuai-coding-plan", planModels),
	};
	return buildCatalog([zai, zaiCodingCn], catalogSources(sources), false);
}

function codingPlanModel(id: string, provider: "zai" | "zai-coding-cn" = "zai-coding-cn") {
	const model = codingPlanCatalog()[provider].chat.find((candidate) => candidate.id === id);
	if (!model) throw new Error(`Missing fixture model: ${id}`);
	return model;
}

it("exposes GLM-5.4 on the China Coding Plan catalog", () => {
	const model = codingPlanModel("glm-5.4");

	expect(model).toMatchObject({
		id: "glm-5.4",
		provider: "zai-coding-cn",
		api: "openai-completions",
		baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
		contextWindow: 1000000,
		maxTokens: 131072,
		compat: {
			supportsStore: false,
			supportsDeveloperRole: false,
			supportsReasoningEffort: true,
			supportsStrictMode: true,
			maxTokensField: "max_tokens",
			thinkingFormat: "zai",
			zaiToolStream: true,
		},
	});
});

it("uses API-equivalent reference costs for Coding Plan models", () => {
	expect(codingPlanModel("glm-5.2", "zai").cost).toEqual({
		input: 1.4,
		output: 4.4,
		cacheRead: 0.26,
		cacheWrite: 0,
	});
	for (const provider of ["zai", "zai-coding-cn"] as const) {
		expect(codingPlanModel("glm-5.3", provider).cost).toEqual({
			input: 1.4,
			output: 4.4,
			cacheRead: 0.26,
			cacheWrite: 0,
		});
	}
});

it("keeps zero costs for Coding Plan models without a matching API price", () => {
	const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

	expect(codingPlanModel("glm-5.2-highspeed").cost).toEqual(zeroCost);

	expect(codingPlanModel("glm-5.3-highspeed").cost).toEqual(zeroCost);
});
