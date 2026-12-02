// Live acceptance path through the PC page, task API, pi Agent, MCP search, and saved result.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import { openDurableTaskService } from "../src/server/durable-tasks.ts";
import { createModelRuntime } from "../src/server/model.ts";
import { readMcpSearchConfiguration } from "../src/server/search.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

const requiredConfiguration = [
	"AGENT_MODEL_ENDPOINT",
	"AGENT_MODEL_ID",
	"AGENT_MODEL_API_KEY",
	"AGENT_SEARCH_MCP_URL",
] as const;
const missingConfiguration = requiredConfiguration.filter((name) => !process.env[name]?.trim());

test(
	"cloud research continues without a client stream and reconnect snapshot catches up",
	{ skip: missingConfiguration.length ? `Configure ${missingConfiguration.join(", ")} to run the live acceptance path.` : false, timeout: 300_000 },
	async () => {
		const staticAssets = {
			"index.html": await readFile(new URL("../public/index.html", import.meta.url), "utf8"),
			"app.js": await readFile(new URL("../public/app.js", import.meta.url), "utf8"),
			"style.css": await readFile(new URL("../public/style.css", import.meta.url), "utf8"),
		};
		const dataDirectory = await mkdtemp(join(tmpdir(), "pi-personal-agent-live-"));
		let taskService: Awaited<ReturnType<typeof openDurableTaskService>> | undefined;
		let server: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
		try {
			const modelRuntime = createModelRuntime(process.env);
			taskService = await openDurableTaskService(modelRuntime, readMcpSearchConfiguration(process.env), {
				storagePath: join(dataDirectory, "personal-agent.sqlite"),
			});
			server = await startPersonalAgentServer({ port: 0, staticAssets, taskService, modelRuntime });
			const origin = `http://${server.host}:${server.port}`;

			const page = await fetch(origin);
			assert.equal(page.status, 200);
			assert.match(await page.text(), /今天有什么想做的/u);

			const configurationResponse = await fetch(`${origin}/api/config`);
			assert.equal(configurationResponse.status, 200);
			const configuration = await configurationResponse.text();
			assert.equal(configuration.includes(process.env.AGENT_MODEL_API_KEY ?? ""), false);
			const searchToken = process.env.AGENT_SEARCH_MCP_TOKEN?.trim();
			if (searchToken) assert.equal(configuration.includes(searchToken), false);

			const submission = await fetch(`${origin}/api/tasks`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					requestId: "live-acceptance-research-1",
					request: "Research pi agent core and summarize its main capabilities with source links.",
					mode: "research",
				}),
			});
			assert.equal(submission.status, 202);
			const accepted = (await submission.json()) as ResearchTask;
			assert.ok(accepted.id);

			// Poll the task resource only: no client event stream is attached while cloud work runs.
			const completed = await waitForCompletion(origin, accepted.id);
			assert.equal(completed.state, "succeeded", completed.failure);
			assert.ok(completed.summary?.trim());
			assert.ok(completed.sources.length > 0, "The real search provider returned no source URLs.");
			assert.ok(completed.sources.every((source) => /^https?:\/\//u.test(source.url)));

			// First event-stream connection arrives after the work finished and catches up from its snapshot.
			const reconnected = await fetch(
				`${origin}/api/conversations/${encodeURIComponent(completed.conversationId)}/events`,
				{ signal: AbortSignal.timeout(15_000) },
			);
			assert.equal(reconnected.status, 200);
			const snapshot = await readConversationSnapshot(reconnected);
			const restored = snapshot.find((task) => task.id === accepted.id);
			assert.ok(restored, "The conversation snapshot omitted the task completed while no event stream was attached.");
			assert.equal(restored.state, "succeeded");
			assert.equal(restored.summary, completed.summary);
			assert.deepEqual(restored.sources, completed.sources);
		} finally {
			try {
				await server?.close();
			} finally {
				try {
					await taskService?.close();
				} finally {
					await rm(dataDirectory, { recursive: true, force: true });
				}
			}
		}
	},
);

async function waitForCompletion(origin: string, taskId: string): Promise<ResearchTask> {
	const deadline = Date.now() + 240_000;
	while (Date.now() < deadline) {
		const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(taskId)}`, {
			signal: AbortSignal.timeout(15_000),
		});
		assert.equal(response.status, 200);
		const task = (await response.json()) as ResearchTask;
		if (task.state === "succeeded" || task.state === "failed") return task;
		await new Promise((resolve) => setTimeout(resolve, 1_000));
	}
	throw new Error("The cloud task did not finish before the live acceptance timeout.");
}

async function readConversationSnapshot(response: Response): Promise<readonly ResearchTask[]> {
	const reader = response.body?.getReader();
	assert.ok(reader, "The conversation event stream has no response body.");
	const decoder = new TextDecoder();
	let buffered = "";
	for (;;) {
		const { done, value } = await reader.read();
		if (done) throw new Error("Conversation event stream ended before its initial snapshot.");
		buffered += decoder.decode(value, { stream: true });
		const blocks = buffered.split("\n\n");
		buffered = blocks.pop() ?? "";
		for (const block of blocks) {
			if (!block.startsWith("event: snapshot\n")) continue;
			const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length);
			if (!data) continue;
			await reader.cancel();
			return JSON.parse(data) as readonly ResearchTask[];
		}
	}
}
