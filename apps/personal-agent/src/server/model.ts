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
import type { ExecutionPermissionMode, RuntimeConfiguration } from "../shared/contracts.ts";

const MODEL_KEY_ENV = "AGENT_MODEL_API_KEY";

export type ModelRuntime = {
	readonly model: Model<"openai-completions">;
	readonly permissionClassifierModel: Model<"openai-completions"> | undefined;
	readonly models: Models;
	readonly streamFn: StreamFn;
	readonly configuration: RuntimeConfiguration;
	readonly sanitizeError: (message: string) => string;
	updateModelSettings(modelId: string, endpoint: string, apiKey?: string): void;
	updateSearchSettings(endpoint: string, token?: string): void;
	updatePermissionMode(mode: ExecutionPermissionMode): RuntimeConfiguration;
	updatePermissionClassifierSettings(modelId: string, endpoint: string, apiKey?: string): RuntimeConfiguration;
	clearPersonalSettings(): RuntimeConfiguration;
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
	const classifierVersions: { endpoint: string; key: string }[] = [];
	let modelGeneration = 0;
	let classifierGeneration = 0;
	let currentSearchEndpoint = env.AGENT_SEARCH_MCP_URL?.trim() ?? "";
	let currentSearchToken = env.AGENT_SEARCH_MCP_TOKEN?.trim() ?? "";
	let currentModel: Model<"openai-completions">;
	let currentModelApiKey = "";
	let currentPermissionClassifierModel: Model<"openai-completions"> | undefined;
	let currentPermissionClassifierApiKey = "";
	let currentPermissionMode: ExecutionPermissionMode = env.AGENT_PERMISSION_MODE === "approval" ? "approval" : "auto";
	let currentConfiguration: RuntimeConfiguration;
	const installModel = (modelId: string, endpoint: string, key: string): Model<"openai-completions"> => {
		const providerId = `personal-agent-model-${++modelGeneration}`;
		const keyEnv = `${MODEL_KEY_ENV}_${modelGeneration}`;
		currentModelApiKey = key;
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
	const installPermissionClassifierModel = (modelId: string, endpoint: string, key: string): Model<"openai-completions"> | undefined => {
		if (!modelId || !endpoint) return undefined;
		const providerId = `personal-agent-permission-${++classifierGeneration}`;
		const keyEnv = `AGENT_PERMISSION_MODEL_API_KEY_${classifierGeneration}`;
		currentPermissionClassifierApiKey = key;
		envValues.set(keyEnv, key);
		classifierVersions.push({ endpoint, key });
		const model: Model<"openai-completions"> = {
			id: modelId,
			name: modelId,
			api: "openai-completions",
			provider: providerId,
			baseUrl: endpoint,
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 8_000,
			maxTokens: 256,
		};
		models.setProvider(createProvider<"openai-completions">({
			id: providerId,
			name: "Configured permission classifier model",
			baseUrl: endpoint,
			auth: { apiKey: envApiKeyAuth("Permission classifier model API key", [keyEnv]) },
			models: [model],
			api: openAICompletionsApi(),
		}));
		return model;
	};
	currentPermissionClassifierModel = installPermissionClassifierModel(
		env.AGENT_PERMISSION_MODEL_ID?.trim() ?? "",
		env.AGENT_PERMISSION_MODEL_ENDPOINT?.trim() ?? "",
		env.AGENT_PERMISSION_MODEL_API_KEY?.trim() ?? "",
	);
	const readConfiguration = (): RuntimeConfiguration => ({
		modelEndpoint: publicEndpoint(currentModel.baseUrl),
		modelId: currentModel.id === "unconfigured" ? "" : currentModel.id,
		modelCredentialConfigured: Boolean(currentModelApiKey),
		searchEndpoint: publicEndpoint(currentSearchEndpoint),
		searchCredentialConfigured: currentSearchToken.length > 0,
		permissionMode: currentPermissionMode,
		permissionClassifierModelId: currentPermissionClassifierModel?.id ?? "",
		permissionClassifierModelEndpoint: publicEndpoint(currentPermissionClassifierModel?.baseUrl ?? ""),
		permissionClassifierCredentialConfigured: Boolean(currentPermissionClassifierModel && currentPermissionClassifierApiKey),
	});
	currentConfiguration = readConfiguration();
	const streamFn = options.streamFn ?? ((activeModel, context, requestOptions) =>
		models.streamSimple(activeModel, context, requestOptions)
	);
	return {
		get model() { return currentModel; },
		get permissionClassifierModel() { return currentPermissionClassifierModel; },
		models,
		streamFn,
		get configuration() { return currentConfiguration; },
		updateModelSettings: (modelId, endpoint, apiKey) => {
			const key = apiKey?.trim() || currentModelApiKey;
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
				key: currentModelApiKey,
				searchEndpoint: currentSearchEndpoint,
				searchToken: currentSearchToken,
			});
			currentConfiguration = {
				...currentConfiguration,
				searchEndpoint: publicEndpoint(currentSearchEndpoint),
				searchCredentialConfigured: currentSearchToken.length > 0,
			};
		},
		updatePermissionMode: (mode) => {
			currentPermissionMode = mode;
			currentConfiguration = { ...currentConfiguration, permissionMode: mode };
			return currentConfiguration;
		},
		updatePermissionClassifierSettings: (modelId, endpoint, apiKey) => {
			const key = apiKey?.trim() || currentPermissionClassifierApiKey;
			currentPermissionClassifierModel = installPermissionClassifierModel(modelId, endpoint, key);
			currentConfiguration = {
				...currentConfiguration,
				permissionClassifierModelId: currentPermissionClassifierModel?.id ?? "",
				permissionClassifierModelEndpoint: publicEndpoint(currentPermissionClassifierModel?.baseUrl ?? ""),
				permissionClassifierCredentialConfigured: Boolean(currentPermissionClassifierModel && key),
			};
			return currentConfiguration;
		},
		clearPersonalSettings: () => {
			envValues.clear();
			versions.length = 0;
			classifierVersions.length = 0;
			currentSearchEndpoint = "";
			currentSearchToken = "";
			currentPermissionMode = "auto";
			currentModel = installModel("", "", "");
			currentPermissionClassifierModel = undefined;
			currentPermissionClassifierApiKey = "";
			currentConfiguration = readConfiguration();
			return currentConfiguration;
		},
		sanitizeError: (message) => {
			let safe = message;
			for (const version of versions) {
				if (version.endpoint) safe = safe.replaceAll(version.endpoint, publicEndpoint(version.endpoint));
				if (version.searchEndpoint) safe = safe.replaceAll(version.searchEndpoint, publicEndpoint(version.searchEndpoint));
				for (const secret of [version.key, version.searchToken, ...endpointCredentials(version.endpoint), ...endpointCredentials(version.searchEndpoint)])
					if (secret) safe = safe.replaceAll(secret, "[redacted]");
			}
			for (const version of classifierVersions) {
				if (version.endpoint) safe = safe.replaceAll(version.endpoint, publicEndpoint(version.endpoint));
				for (const secret of [version.key, ...endpointCredentials(version.endpoint)]) if (secret) safe = safe.replaceAll(secret, "[redacted]");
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
