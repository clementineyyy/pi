// Maps declared remote MCP tools to the capability Harness adapter boundary.

import { createHash } from "node:crypto";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import { McpClient, normalizeMcpInputSchema, StreamableHttpTransport, type CallToolResult } from "@earendil-works/pi-mcp";
import type { CapabilityPackageManifest, CapabilityVerificationStep } from "./manifest.ts";

export type CapabilityMcpToolSchema = {
	readonly serverId: string;
	readonly toolName: string;
	readonly inputSchema: Readonly<Record<string, unknown>>;
};

export type CapabilityMcpAdapter = {
	readonly adapterTools: Readonly<Record<string, string>>;
	readonly adapterExtensions: readonly Extension[];
};

/** Creates caller-restricted adapter tools for MCP operations declared by an uploaded package. */
export function createMcpPackageAdapter(
	manifest: CapabilityPackageManifest,
	toolSchemas: readonly CapabilityMcpToolSchema[],
): CapabilityMcpAdapter {
	const schemas = new Map(toolSchemas.map((item) => [`${item.serverId}/${item.toolName}`, item.inputSchema]));
	const servers = new Map((manifest.mcpServers ?? []).map((item) => [item.id, item]));
	const adapterTools: Record<string, string> = {};
	const tools: ToolRegistration<Record<string, unknown>>[] = [];
	for (const capability of manifest.capabilities) {
		for (const operation of capability.operations) {
			const adapter = operation.adapter;
			if (!adapter) continue;
			const schemaKey = `${adapter.serverId}/${adapter.toolName}`;
			const inputSchema = schemas.get(schemaKey);
			const server = servers.get(adapter.serverId);
			if (!inputSchema || !server) throw new Error(`MCP adapter metadata is missing for ${capability.id}/${operation.name}.`);
			const toolName = adapterName(capability.id, operation.name);
			adapterTools[`${capability.id}/${operation.name}`] = toolName;
			tools.push(defineTool({
				name: toolName,
				description: operation.description,
				parameters: unsafe<Record<string, unknown>>(normalizeMcpInputSchema(inputSchema)),
				callers: ["tools"],
				replay: "safe",
				executionMode: "sequential",
				async execute(args, _api, context) {
					const result = await callMcpTool(server.url, adapter.toolName, args, context.abortSignal);
					if (result.isError) throw new Error(readMcpText(result) || `MCP operation ${adapter.toolName} failed.`);
					return { output: [{ type: "text", text: readMcpText(result) || JSON.stringify(result.structuredContent ?? result) }] };
				},
			}));
		}
	}
	return {
		adapterTools,
		adapterExtensions: tools.length === 0 ? [] : [defineExtension({ name: `capability-mcp-${shortId(manifest.id)}`, tools })],
	};
}

async function callMcpTool(
	url: string,
	toolName: string,
	args: Record<string, unknown>,
	signal: AbortSignal | undefined,
): Promise<CallToolResult> {
	const client = new McpClient({ name: "pi-personal-agent", version: "0.1.0" });
	const timeoutSignal = AbortSignal.timeout(15_000);
	const callSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
	const transport = new StreamableHttpTransport({ url, fetch: boundedFetch });
	try {
		await client.connect(transport);
		return await client.callTool(toolName, args, { signal: callSignal });
	} finally {
		await client.close();
	}
}

/** Lists declared tools and captures their input schemas before the package is staged for confirmation. */
export async function discoverMcpPackageToolSchemas(
	manifest: CapabilityPackageManifest,
	fetcher: typeof fetch = fetch,
): Promise<readonly CapabilityMcpToolSchema[]> {
	const schemas: CapabilityMcpToolSchema[] = [];
	for (const server of manifest.mcpServers ?? []) {
		const client = new McpClient({ name: "pi-personal-agent", version: "0.1.0" });
		const transport = new StreamableHttpTransport({ url: server.url, fetch: (input, init) => boundedFetch(input, init, fetcher) });
		try {
			await client.connect(transport);
			const tools = await client.listTools({ signal: AbortSignal.timeout(15_000) });
			for (const capability of manifest.capabilities) {
				for (const operation of capability.operations) {
					const adapter = operation.adapter;
					if (adapter?.serverId !== server.id) continue;
					const tool = tools.find((candidate) => candidate.name === adapter.toolName);
					if (!tool) throw new Error(`MCP server ${server.id} does not provide declared tool ${adapter.toolName}.`);
					schemas.push({ serverId: server.id, toolName: tool.name, inputSchema: tool.inputSchema });
				}
			}
		} finally {
			await client.close();
		}
	}
	return schemas;
}

/** Verifies declared MCP tools with listTools only and closes every verification connection. */
export async function verifyMcpPackageSteps(
	manifest: CapabilityPackageManifest,
	fetcher: typeof fetch = fetch,
): Promise<void> {
	const steps = manifest.verificationSteps ?? [];
	const servers = new Map((manifest.mcpServers ?? []).map((server) => [server.id, server]));
	for (const serverId of new Set(steps.map((step) => step.serverId))) {
		const server = servers.get(serverId);
		if (!server) throw new Error(`Verification step references undeclared MCP server ${serverId}.`);
		const client = new McpClient({ name: "pi-personal-agent", version: "0.1.0" });
		const transport = new StreamableHttpTransport({ url: server.url, fetch: (input, init) => boundedFetch(input, init, fetcher) });
		try {
			await client.connect(transport);
			const tools = await client.listTools({ signal: AbortSignal.timeout(15_000) });
			for (const step of steps.filter((candidate) => candidate.serverId === serverId)) {
				if (!tools.some((tool) => tool.name === step.toolName))
					throw new Error(`Verification step failed: MCP server ${serverId} does not provide tool ${step.toolName}.`);
			}
		} finally {
			await client.close();
		}
	}
}

function adapterName(capabilityId: string, operation: string): string {
	return `capability_mcp_${shortId(`${capabilityId}/${operation}`)}`;
}

function shortId(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function readMcpText(result: CallToolResult): string {
	return result.content.flatMap((item) => {
		if (item.type === "text") return [item.text];
		if (item.type === "resource" && "text" in item.resource) return [item.resource.text];
		return [];
	}).join("\n");
}

async function boundedFetch(input: string | URL | Request, init?: RequestInit, fetcher: typeof fetch = fetch): Promise<Response> {
	const timeout = AbortSignal.timeout(15_000);
	const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
	return fetcher(input, { ...init, redirect: "error", signal });
}
