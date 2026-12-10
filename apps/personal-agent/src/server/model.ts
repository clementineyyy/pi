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

const MODEL_KEY_ENV = "AGENT_MODEL_API_KEY";

export type ModelRuntime = {
	readonly model: Model<"openai-completions">;
	readonly models: Models;
	readonly streamFn: StreamFn;
	readonly configuration: RuntimeConfiguration;
	readonly sanitizeError: (message: string) => string;
	updateModelSettings(modelId: string, endpoint: string, apiKey?: string): void;
	updateSearchSettings(endpoint: string, token?: string): void;
};

/** Creates a pi model runtime whose current provider can be replaced without restarting the service. */
export function createModelRuntime(
	env: NodeJS.ProcessEnv = process.env,
	options: { readonly streamFn?: StreamFn } = {},
): ModelRuntime {
	const models = createModels({
		authContext: {
			env: async (name) => envValues.get(name),
			fileExists: async () => false,
		},
	});
	const envValues = new Map<string, string | undefined>(Object.entries(env));
	const versions: { endpoint: string; key: string; searchEndpoint: string; searchToken: string }[] = [];
	let generation = 0;
	let currentSearchEndpoint = env.AGENT_SEARCH_MCP_URL?.trim() ?? "";
	let currentSearchToken = env.AGENT_SEARCH_MCP_TOKEN?.trim() ?? "";
	let currentModel: Model<"openai-completions">;
	let currentConfiguration: RuntimeConfiguration;
	const installModel = (modelId: string, endpoint: string, key: string): Model<"openai-completions"> => {
		const providerId = `personal-agent-${++generation}`;
		const keyEnv = `${MODEL_KEY_ENV}_${generation}`;
		envValues.set(keyEnv, key);
		versions.push({ endpoint, key, searchEndpoint: currentSearchEndpoint, searchToken: currentSearchToken });
		const model: Model<"openai-completions"> = {
			id: modelId || "unconfigured",
			name: modelId || "Unconfigured model",
			api: "openai-completions",
			provider: providerId,
			baseUrl: endpoint,
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 32_000,
			maxTokens: 4_000,
		};
		models.setProvider(createProvider<"openai-completions">({
			id: providerId,
			name: "Configured personal agent model",
			baseUrl: endpoint,
			auth: { apiKey: envApiKeyAuth("Personal agent model API key", [keyEnv]) },
			models: [model],
			api: openAICompletionsApi(),
		}));
		return model;
	};
	const initialEndpoint = env.AGENT_MODEL_ENDPOINT?.trim() ?? "";
	const initialId = env.AGENT_MODEL_ID?.trim() ?? "";
	const initialKey = env[MODEL_KEY_ENV]?.trim() ?? "";
	currentModel = installModel(initialId, initialEndpoint, initialKey);
	const readConfiguration = (): RuntimeConfiguration => ({
		modelEndpoint: publicEndpoint(currentModel.baseUrl),
		modelId: currentModel.id === "unconfigured" ? "" : currentModel.id,
		modelCredentialConfigured: Boolean(envValues.get(`${MODEL_KEY_ENV}_${generation}`)),
		searchEndpoint: publicEndpoint(currentSearchEndpoint),
		searchCredentialConfigured: currentSearchToken.length > 0,
	});
	currentConfiguration = readConfiguration();
	const streamFn = options.streamFn ?? ((activeModel, context, requestOptions) =>
		models.streamSimple(activeModel, context, requestOptions)
	);
	return {
		get model() { return currentModel; },
		models,
		streamFn,
		get configuration() { return currentConfiguration; },
		updateModelSettings: (modelId, endpoint, apiKey) => {
			const key = apiKey?.trim() || envValues.get(`${MODEL_KEY_ENV}_${generation}`) || "";
			currentModel = installModel(modelId, endpoint, key);
			currentConfiguration = {
				...currentConfiguration,
				modelId,
				modelEndpoint: publicEndpoint(endpoint),
				modelCredentialConfigured: key.length > 0,
			};
		},
		updateSearchSettings: (endpoint, token) => {
			currentSearchEndpoint = endpoint;
			if (token !== undefined) currentSearchToken = token;
			versions.push({
				endpoint: currentModel.baseUrl,
				key: envValues.get(`${MODEL_KEY_ENV}_${generation}`) ?? "",
				searchEndpoint: currentSearchEndpoint,
				searchToken: currentSearchToken,
			});
			currentConfiguration = {
				...currentConfiguration,
				searchEndpoint: publicEndpoint(currentSearchEndpoint),
				searchCredentialConfigured: currentSearchToken.length > 0,
			};
		},
		sanitizeError: (message) => {
			let safe = message;
			for (const version of versions) {
				if (version.endpoint) safe = safe.replaceAll(version.endpoint, publicEndpoint(version.endpoint));
				if (version.searchEndpoint) safe = safe.replaceAll(version.searchEndpoint, publicEndpoint(version.searchEndpoint));
				for (const secret of [version.key, version.searchToken, ...endpointCredentials(version.endpoint), ...endpointCredentials(version.searchEndpoint)])
					if (secret) safe = safe.replaceAll(secret, "[redacted]");
			}
			return safe;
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
