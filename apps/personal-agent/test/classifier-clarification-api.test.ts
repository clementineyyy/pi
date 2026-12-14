// Verifies classifier clarification identity over the browser-facing HTTP API.

import assert from "node:assert/strict";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { DurableTaskService } from "../src/server/durable-tasks.ts";

// GitHub issue #42: the card identifies the task and operation, and a reply cannot target another conversation.
test("classifier clarification API preserves its task and operation binding", { timeout: 10_000 }, async (t) => {
	const clarification = {
		conversationId: "conversation-a",
		requestId: "request-a",
		callId: "call-a",
		taskId: 12,
		actionName: "fixture_write",
		question: "Which value should I write?",
		createdAt: "2026-12-14T00:00:00.000Z",
	};
	const delivered: string[] = [];
	const tasks = {
		listPendingClarifications: () => [clarification],
		replyToClarification: async (conversationId: string, requestId: string, callId: string, taskId: number, reply: string) => {
			if (conversationId !== clarification.conversationId || requestId !== clarification.requestId ||
				callId !== clarification.callId || taskId !== clarification.taskId) return "not_found" as const;
			delivered.push(reply);
			return "accepted" as const;
		},
	};
	const server = await startPersonalAgentServer({ taskService: tasks as unknown as DurableTaskService, authorize: () => true });
	t.after(() => server.close());
	const origin = `http://${server.host}:${server.port}`;

	const list = await fetch(`${origin}/api/clarifications`);
	assert.equal(list.status, 200);
	assert.deepEqual(await list.json(), [clarification]);

	const misplaced = await fetch(`${origin}/api/clarifications/call-a`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversationId: "conversation-b", requestId: "request-a", taskId: 12, reply: "Use blue" }),
	});
	assert.equal(misplaced.status, 404);
	assert.deepEqual(delivered, []);

	const misplacedTask = await fetch(`${origin}/api/clarifications/call-a`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversationId: "conversation-a", requestId: "request-a", taskId: 13, reply: "Use blue" }),
	});
	assert.equal(misplacedTask.status, 404);
	assert.deepEqual(delivered, []);

	const secret = await fetch(`${origin}/api/clarifications/call-a`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversationId: "conversation-a", requestId: "request-a", taskId: 12, reply: "password: secret-value" }),
	});
	assert.equal(secret.status, 400);
	assert.deepEqual(delivered, []);

	const reply = await fetch(`${origin}/api/clarifications/call-a`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversationId: "conversation-a", requestId: "request-a", taskId: 12, reply: "Use blue" }),
	});
	assert.equal(reply.status, 202);
	assert.deepEqual(delivered, ["Use blue"]);
});
