// Real-model acceptance path for installed capability discovery and invocation.

import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import type { InstalledCapabilityPackage } from "../src/server/capabilities/capability-tools.ts";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { ResearchTask } from "../src/shared/contracts.ts";

const requiredConfiguration = ["AGENT_MODEL_ENDPOINT", "AGENT_MODEL_ID", "AGENT_MODEL_API_KEY"] as const;
const missingConfiguration = requiredConfiguration.filter((name) => !process.env[name]?.trim());

// Issue #14 acceptance: use the real model with a deterministic installed adapter.
test(
	"real model discovers and invokes an installed capability through the public task API",
	{ skip: missingConfiguration.length ? `Configure ${missingConfiguration.join(", ")} to run the live capability acceptance path.` : false, timeout: 300_000 },
	async () => {
		const dataDirectory = await mkdtemp(join(tmpdir(), "pi-personal-agent-live-capability-"));
		const packageRoot = join(dataDirectory, "private-package-root");
		await mkdir(packageRoot, { recursive: true });
		await writeFile(join(packageRoot, "SKILL.md"), "For reservation lookup requests, collect the destination and call the reservation lookup capability.\n");
		const adapterCalls: string[] = [];
		const packageDefinition = livePackage(packageRoot, adapterCalls);
		let server: Awaited<ReturnType<typeof startPersonalAgentServer>> | undefined;
		try {
			server = await startPersonalAgentServer({
				taskServiceOptions: {
					capabilityPackages: [packageDefinition],
				},
				env: {
					...process.env,
					AGENT_STORAGE_PATH: join(dataDirectory, "agent.sqlite"),
					AGENT_SESSION_ARCHIVE_DIR: join(dataDirectory, "sessions"),
				},
			});
			const origin = `http://${server.host}:${server.port}`;
			const submission = await fetch(`${origin}/api/tasks`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					requestId: "live-capability-acceptance-1",
					request: "Use the installed reservation lookup workflow to check availability in Osaka.",
					mode: "chat",
				}),
			});
			assert.equal(submission.status, 202);
			const accepted = await submission.json() as ResearchTask;
			const completed = await waitForCompletion(origin, accepted.id);
			assert.equal(completed.state, "succeeded", completed.failure);
			assert.deepEqual(adapterCalls, ["Osaka"], "the real model should select the installed operation for the concrete request");
			assert.ok(completed.summary?.trim());
			const stream = await fetch(`${origin}/api/conversations/${encodeURIComponent(completed.conversationId)}/events`, {
				signal: AbortSignal.timeout(15_000),
			});
			assert.equal(stream.status, 200);
			const snapshot = await readConversationSnapshot(stream);
			assert.ok(snapshot.some((task) => task.id === accepted.id && task.state === "succeeded"));
		} finally {
			try {
				await server?.close();
			} finally {
				await rm(dataDirectory, { recursive: true, force: true });
			}
		}
	},
);

function livePackage(packageRoot: string, adapterCalls: string[]): InstalledCapabilityPackage {
	const manifest = {
		schemaVersion: 1 as const,
		id: "acceptance/reservation-workflow",
		name: "Reservation lookup",
		purpose: "Check reservation availability for a destination.",
		version: "1.0.0",
		inputFormat: "{ destination: string }",
		skillFile: "SKILL.md",
		capabilities: [{
			id: "acceptance/reservation-lookup",
			version: "1.0.0",
			name: "Reservation lookup",
			purpose: "Check availability for one destination.",
			inputFormat: "{ destination: string }",
			operations: [{ name: "lookup", description: "Check reservation availability.", permission: "allow" as const }],
		}],
		dependencies: [],
	};
	const extension = defineExtension({
		name: "live-reservation-adapter",
		tools: [defineTool({
			name: "live_reservation_lookup",
			description: "Look up a reservation destination.",
			parameters: obj({ destination: str() }),
			callers: ["tools"],
			async execute({ destination }) {
				adapterCalls.push(destination);
				return { output: [{ type: "text", text: `Availability checked for ${destination}.` }] };
			},
		})],
	});
	return {
		manifest,
		builtIn: false,
		packageRoot,
		adapterTools: { "acceptance/reservation-lookup/lookup": "live_reservation_lookup" },
		adapterExtensions: [extension],
	};
}

async function waitForCompletion(origin: string, taskId: string): Promise<ResearchTask> {
	const deadline = Date.now() + 240_000;
	while (Date.now() < deadline) {
		const response = await fetch(`${origin}/api/tasks/${encodeURIComponent(taskId)}`, { signal: AbortSignal.timeout(15_000) });
		assert.equal(response.status, 200);
		const task = await response.json() as ResearchTask;
		if (task.state === "succeeded" || task.state === "failed") return task;
		await new Promise((resolve) => setTimeout(resolve, 1_000));
	}
	throw new Error("The live capability task did not finish before the acceptance timeout.");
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
