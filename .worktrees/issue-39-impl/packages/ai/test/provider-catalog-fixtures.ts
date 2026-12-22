// Deterministic upstream catalog fixtures for provider catalog tests.

import type { CatalogSources } from "../catalog/sources/index.ts";
import type { ModelsDevV2Catalog, ModelsDevV2Model } from "../catalog/sources/models-dev.ts";

export function catalogSources(modelsDev: ModelsDevV2Catalog): CatalogSources {
	return {
		modelsDev,
		modelsDevDecisions: {},
		openRouter: { chat: [], images: [], classifiers: [] },
		aiGateway: { chat: [], classifiers: [] },
		nvidiaModelIds: new Map(),
		radius: [],
	};
}

export function modelsDevChatModel(
	id: string,
	options: {
		input?: string[];
		reasoning?: boolean;
		effort?: Array<"none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "default" | null>;
		contextWindow?: number;
		maxTokens?: number;
		cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
	},
): ModelsDevV2Model {
	return {
		id,
		type: "chat",
		name: id,
		modalities: { input: options.input ?? ["text"], output: ["text"] },
		capabilities: {
			tools: { supported: true },
			reasoning: {
				supported: options.reasoning ?? false,
				...(options.effort ? { effort: options.effort } : {}),
			},
		},
		...(options.contextWindow || options.maxTokens
			? { limit: { context: options.contextWindow, output: options.maxTokens } }
			: {}),
		...(options.cost
			? {
					cost: {
						text: {
							input: {
								price: options.cost.input ?? 0,
								cache: { read: options.cost.cacheRead ?? 0, write: options.cost.cacheWrite ?? 0 },
							},
							output: { price: options.cost.output ?? 0 },
						},
					},
				}
			: {}),
		api: { "chat-completions": { base_url: "https://example.test/v1" } },
	};
}

export function modelsDevProvider(provider: string, models: ModelsDevV2Model[]): ModelsDevV2Catalog {
	return { [provider]: { models: Object.fromEntries(models.map((model) => [model.id, model])) } };
}
