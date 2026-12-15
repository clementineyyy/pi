// Verifies the system instructions sent by the durable task path to the model.

import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LATEST_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { startPersonalAgentServer } from "../src/server/server.ts";

test("sends runtime date and time in chat system instructions", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-date-prompt-"));
	let resolveModelRequest: (body: string) => void = () => {};
	const modelRequest = new Promise<string>((resolve) => {
		resolveModelRequest = resolve;
	});
	const endpoint = createServer((request, response) => {
		void (async () => {
			if (request.method !== "POST" || request.url !== "/chat/completions") {
				response.writeHead(404).end();
				return;
			}
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			resolveModelRequest(body);
			writeCompletion(response);
		})();
	});
	await listen(endpoint);

	const address = endpoint.address() as AddressInfo;
	const server = await startPersonalAgentServer({
		port: 0,
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "date-prompt-test-model",
			AGENT_MODEL_API_KEY: "date-prompt-test-key",
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
	});
	t.after(async () => {
		await server.close();
		await close(endpoint);
		await rm(directory, { recursive: true, force: true });
	});

	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const dateInTimeZone = (date: Date): string => new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(date);
	const dateBeforeRequest = dateInTimeZone(new Date());
	const submission = await fetch(`http://${server.host}:${server.port}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "date-prompt-test", request: "今天日期？", mode: "chat" }),
	});
	assert.equal(submission.status, 202);
	const body = await modelRequest;
	const payload = JSON.parse(body) as {
		readonly messages: readonly { readonly role: string; readonly content: string | null }[];
	};
	const systemMessage = payload.messages.find((message) => message.role === "system");
	const systemContent = systemMessage?.content;
	assert.ok(systemContent);
	const dateAfterRequest = dateInTimeZone(new Date());
	assert.ok(
		[dateBeforeRequest, dateAfterRequest].some((date) => systemContent.includes(`Current date: ${date}.`)),
	);
	const dateTimeContext = systemContent.match(/Current date and time: (.+) \(([^)]+)\)\./u);
	assert.ok(dateTimeContext?.[1]);
	assert.equal(dateTimeContext[2], timeZone);
	assert.ok(systemContent.includes("This runtime-provided date and time is authoritative."));
	assert.ok(systemContent.includes("The powershell tool connects to the user's PC."));
	assert.ok(systemContent.includes("use powershell even when the requested path is relative."));
	assert.ok(systemContent.includes("Never use cloud read, edit, or write tools to attempt that PC operation."));
});

test("research instructions leave the source section to the runtime", { timeout: 20_000 }, async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-search-source-prompt-"));
	const searchEndpoint = createServer((request, response) => {
		void (async () => {
			if (request.method === "DELETE") {
				response.writeHead(200).end();
				return;
			}
			if (request.method !== "POST") {
				response.writeHead(405).end();
				return;
			}
			let rawBody = "";
			for await (const chunk of request) rawBody += chunk.toString();
			const message = JSON.parse(rawBody) as { readonly id?: number; readonly method?: string };
			if (message.id === undefined) {
				response.writeHead(202).end();
				return;
			}
			const result = message.method === "initialize"
				? { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: "search-prompt-fixture", version: "1.0.0" } }
			: message.method === "tools/list"
				? { tools: [{ name: "search", inputSchema: { type: "object", properties: { query: { type: "string" } } } }] }
				: undefined;
			response.writeHead(200, {
				"Content-Type": "application/json",
				...(message.method === "initialize" ? { "mcp-session-id": "search-prompt-test" } : {}),
			});
			response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
		})();
	});
	await listen(searchEndpoint);
	let resolveModelRequest: (body: string) => void = () => {};
	const modelRequest = new Promise<string>((resolve) => {
		resolveModelRequest = resolve;
	});
	const endpoint = createServer((request, response) => {
		void (async () => {
			if (request.method !== "POST" || request.url !== "/chat/completions") {
				response.writeHead(404).end();
				return;
			}
			let body = "";
			for await (const chunk of request) body += chunk.toString();
			resolveModelRequest(body);
			writeCompletion(response);
		})();
	});
	await listen(endpoint);
	const address = endpoint.address() as AddressInfo;
	const searchAddress = searchEndpoint.address() as AddressInfo;
	const server = await startPersonalAgentServer({
		port: 0,
		env: {
			AGENT_MODEL_ENDPOINT: `http://127.0.0.1:${address.port}`,
			AGENT_MODEL_ID: "search-source-prompt-test-model",
			AGENT_MODEL_API_KEY: "search-source-prompt-test-key",
			AGENT_SEARCH_MCP_URL: `http://127.0.0.1:${searchAddress.port}/mcp`,
			AGENT_STORAGE_PATH: join(directory, "agent.sqlite"),
			AGENT_SESSION_ARCHIVE_DIR: join(directory, "sessions"),
		},
	});
	t.after(async () => {
		await server.close();
		await close(endpoint);
		await close(searchEndpoint);
		await rm(directory, { recursive: true, force: true });
	});

	const submission = await fetch(`http://${server.host}:${server.port}/api/tasks`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ requestId: "search-source-prompt-test", request: "Search the web and summarize the results.", mode: "research" }),
	});
	assert.equal(submission.status, 202);
	const body = await modelRequest;
	const payload = JSON.parse(body) as {
		readonly messages: readonly { readonly role: string; readonly content: string | null }[];
	};
	const systemContent = payload.messages.find((message) => message.role === "system")?.content;
	assert.ok(systemContent);
	assert.ok(systemContent.includes("Do not add a separate Sources section; the interface lists returned sources separately."));
});

function writeCompletion(response: ServerResponse): void {
	response.writeHead(200, {
		"Content-Type": "text/event-stream",
		"Cache-Control": "no-cache",
		Connection: "keep-alive",
	});
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-date-prompt",
		object: "chat.completion.chunk",
		created: 0,
		model: "date-prompt-test-model",
		choices: [{ index: 0, delta: { role: "assistant", content: "Date context captured." }, finish_reason: null }],
	})}\n\n`);
	response.write(`data: ${JSON.stringify({
		id: "chatcmpl-personal-agent-date-prompt",
		object: "chat.completion.chunk",
		created: 0,
		model: "date-prompt-test-model",
		choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
	})}\n\n`);
	response.end("data: [DONE]\n\n");
}

async function listen(server: Server): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
		server.closeAllConnections();
	});
}
