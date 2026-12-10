// Configures pi-ai and pi-agent-core from runtime model settings.

import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
	createModels,
	createProvider,
	type Model,
	type Models,
	envApiKeyAuth,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { RuntimeConfiguration } from "../shared/contracts.ts";

const PROVIDER_ID = "personal-agent";
const MODEL_KEY_ENV = "AGENT_MODEL_API_KEY";

export type ModelRuntime = {
	readonly model: Model<"openai-completions">;
	readonly models: Models;
	readonly streamFn: StreamFn;
	readonly configuration: RuntimeConfiguration;
	readonly sanitizeError: (message: string) => string;
};

/** Creates a pi model runtime for an OpenAI-compatible chat-completions endpoint. */
export function createModelRuntime(
	env: NodeJS.ProcessEnv = process.env,
	options: { readonly streamFn?: StreamFn } = {},
): ModelRuntime {
	const endpoint = env.AGENT_MODEL_ENDPOINT?.trim() ?? "";
	const searchEndpoint = env.AGENT_SEARCH_MCP_URL?.trim() ?? "";
	const modelId = env.AGENT_MODEL_ID?.trim() ?? "";
	const modelKey = env[MODEL_KEY_ENV]?.trim() ?? "";
	const searchToken = env.AGENT_SEARCH_MCP_TOKEN?.trim() ?? "";
	const endpointSecrets = [...endpointCredentials(endpoint), ...endpointCredentials(searchEndpoint)];
	const model: Model<"openai-completions"> = {
		id: modelId || "unconfigured",
		name: modelId || "Unconfigured model",
		api: "openai-completions",
		provider: PROVIDER_ID,
		baseUrl: endpoint,
		input: ["text"],
		reasoning: false,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 32_000,
		maxTokens: 4_000,
	};
	const provider = createProvider<"openai-completions">({
		id: PROVIDER_ID,
		name: "Configured personal agent model",
		baseUrl: endpoint,
		auth: { apiKey: envApiKeyAuth("Personal agent model API key", [MODEL_KEY_ENV]) },
		models: [model],
		api: openAICompletionsApi(),
	});
	const models = createModels({
		authContext: {
			env: async (name) => env[name],
			fileExists: async () => false,
		},
	});
	models.setProvider(provider);
	const streamFn = options.streamFn ?? ((activeModel, context, requestOptions) =>
		models.streamSimple(activeModel, context, requestOptions)
	);
	return {
		model,
		models,
		streamFn,
		sanitizeError: (message) => {
			let safe = message;
			for (const rawEndpoint of [endpoint, searchEndpoint])
				if (rawEndpoint) safe = safe.replaceAll(rawEndpoint, publicEndpoint(rawEndpoint));
			for (const secret of [modelKey, searchToken, ...endpointSecrets].filter(Boolean))
				safe = safe.replaceAll(secret, "[redacted]");
			return safe;
		},
		configuration: {
			modelEndpoint: publicEndpoint(endpoint),
			modelId,
			modelCredentialConfigured: modelKey.length > 0,
			searchEndpoint: publicEndpoint(searchEndpoint),
			searchCredentialConfigured: searchToken.length > 0,
		},
	};
}

/** Removes credential material from a model endpoint before exposing it to the browser. */
export function publicEndpoint(endpoint: string): string {
	try {
		const url = new URL(endpoint);
		url.username = "";
		url.password = "";
		for (const name of [...url.searchParams.keys()])
			if (/token|key|secret|auth|credential|password|signature|sig/i.test(name)) url.searchParams.delete(name);
		return url.toString();
	} catch {
		return "";
	}
}

function endpointCredentials(endpoint: string): string[] {
	try {
		const url = new URL(endpoint);
		const queryValues = [...url.searchParams].flatMap(([name, value]) =>
			/token|key|secret|auth|credential|password|signature|sig/i.test(name) ? [value] : [],
		);
		return [url.username, url.password, url.hash.slice(1), ...queryValues].filter(Boolean);
	} catch {
		return [];
	}
}
