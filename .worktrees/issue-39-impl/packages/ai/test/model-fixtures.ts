// Stable model fixtures for behavior tests that do not exercise the live catalog.

import type { Api, Model } from "../src/types.ts";

const MODEL_APIS = {
	"anthropic/claude-sonnet-4-5": "anthropic-messages",
	"anthropic/claude-opus-5": "anthropic-messages",
	"anthropic/claude-opus-4-6": "anthropic-messages",
	"anthropic/claude-sonnet-5-5": "anthropic-messages",
	"google/gemini-2.5-flash": "google-generative-ai",
	"google-vertex/gemini-2.5-flash": "google-vertex",
	"mistral/devstral-medium-latest": "mistral-conversations",
	"mistral/pixtral-12b": "mistral-conversations",
	"baseten/zai-org/GLM-5.2-Fast": "openai-completions",
	"groq/llama-3.3-70b-versatile": "openai-completions",
	"groq/qwen/qwen3.6-27b": "openai-completions",
	"openrouter/google/gemini-2.5-flash": "openai-completions",
	"cloudflare-workers-ai/@cf/moonshotai/kimi-k2.6": "openai-completions",
	"cloudflare-ai-gateway/workers-ai/@cf/moonshotai/kimi-k2.6": "openai-completions",
	"github-copilot/claude-opus-5": "anthropic-messages",
	"opencode/kimi-k2.6": "openai-completions",
	"opencode/kimi-k2.5": "openai-completions",
	"opencode-go/kimi-k3": "openai-completions",
	"ant-ling/Ring-2.6-1T": "openai-completions",
	"ant-ling/Ling-2.6-flash": "openai-completions",
	"together/openai/gpt-oss-120b": "openai-completions",
	"together/deepseek-ai/DeepSeek-V4-Pro-0813": "openai-completions",
	"zai-coding-cn/glm-4.6v": "openai-completions",
	"zai-coding-cn/glm-5.3-highspeed": "openai-completions",
	"azure/deepseek-v4-pro": "openai-completions",
	"azure/gpt-4o-mini": "azure-openai-responses",
	"openai/gpt-oss-120b": "openai-completions",
	"openai/gpt-5": "openai-completions",
	"together/moonshotai/Kimi-K3": "openai-completions",
	"baseten/zai-org/GLM-5.2": "openai-completions",
	"openrouter/anthropic/claude-haiku-4.5": "anthropic-messages",
	"openrouter/anthropic/claude-fable-5.1": "anthropic-messages",
	"openrouter/anthropic/claude-opus-5": "anthropic-messages",
	"openrouter/anthropic/claude-sonnet-4.5": "anthropic-messages",
	"openrouter/mistralai/mistral-large": "openai-completions",
	"openrouter/deepseek/deepseek-v3.2": "openai-completions",
	"openrouter/meta-llama/llama-4-scout": "openai-completions",
} as const satisfies Record<string, Api>;

type FixtureKey = keyof typeof MODEL_APIS;
type FixtureApi<TKey extends FixtureKey> = (typeof MODEL_APIS)[TKey];

/** Builds a deterministic model for tests of API behavior, independent of catalog membership. */
export function modelFixture<TKey extends FixtureKey>(key: TKey): Model<FixtureApi<TKey>> {
	const [provider, ...idParts] = key.split("/");
	const id = idParts.join("/");
	const api = MODEL_APIS[key];
	const model = {
		id,
		name: id,
		api,
		provider,
		baseUrl: "https://api.example.test/v1",
		reasoning: true,
		input: ["text"] as Array<"text" | "image" | "audio" | "video">,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 200_000,
		maxTokens: 16_000,
	};
	if (key === "anthropic/claude-opus-4-6") {
		return { ...model, compat: { forceAdaptiveThinking: true } } as Model<FixtureApi<TKey>>;
	}
	if (api === "openai-completions" && (provider === "opencode" || provider === "opencode-go")) {
		return {
			...model,
			compat: {
				maxTokensField: "max_tokens",
				...(id.startsWith("kimi-k2.") ? { supportsLongCacheRetention: false } : {}),
				...(id === "kimi-k2.6" ? { thinkingFormat: "deepseek", supportsReasoningEffort: false } : {}),
			},
		} as Model<FixtureApi<TKey>>;
	}
	if (provider === "cloudflare-ai-gateway") {
		return {
			...model,
			baseUrl: "https://gateway.ai.cloudflare.com/v1/account-id/gateway-id/compat",
			compat: {
				supportsStore: false,
				supportsDeveloperRole: false,
				supportsReasoningEffort: false,
				maxTokensField: "max_tokens",
				supportsLongCacheRetention: false,
				sendSessionAffinityHeaders: true,
			},
		} as Model<FixtureApi<TKey>>;
	}
	if (key === "groq/qwen/qwen3.6-27b") {
		return {
			...model,
			thinkingLevelMap: {
				off: "none",
				minimal: null,
				low: null,
				medium: "default",
				high: "high",
				xhigh: null,
				max: null,
			},
			compat: { supportsReasoningEffort: true, thinkingFormat: "qwen" },
		} as Model<FixtureApi<TKey>>;
	}
	if (key === "ant-ling/Ring-2.6-1T") {
		return {
			...model,
			thinkingLevelMap: { off: null, minimal: null, low: null, medium: null, high: "high", xhigh: "xhigh" },
			compat: {
				supportsStore: false,
				supportsDeveloperRole: false,
				supportsReasoningEffort: false,
				maxTokensField: "max_tokens",
				thinkingFormat: "ant-ling",
				supportsStrictMode: true,
				supportsLongCacheRetention: false,
			},
		} as Model<FixtureApi<TKey>>;
	}
	if (key === "azure/deepseek-v4-pro") {
		return {
			...model,
			compat: {
				supportsDeveloperRole: false,
				supportsMidConvoSystemMessages: true,
				requiresReasoningContentOnAssistantMessages: true,
				supportsLongCacheRetention: false,
				thinkingFormat: "openai",
				supportsReasoningEffort: true,
			},
			thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
		} as Model<FixtureApi<TKey>>;
	}
	return model as Model<FixtureApi<TKey>>;
}
