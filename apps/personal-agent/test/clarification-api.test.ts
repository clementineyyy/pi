// Verifies authenticated clarification listing and reply delivery over the public HTTP API.

import assert from "node:assert/strict";
import { test } from "node:test";
import { startPersonalAgentServer } from "../src/server/server.ts";
import type { DurableTaskService } from "../src/server/durable-tasks.ts";

// GitHub issue #41: the clarification reply endpoint must target only the pending conversation and call.
test("the clarification API lists pending requests and forwards a reply", { timeout: 10_000 }, async (t) => {
	const pending = [{
		conversationId: "conversation-1",
		requestId: "request-1",
		callId: "call-1",
		taskId: 1,
		question: "Which folder should contain the report?",
		createdAt: "2026-12-13T00:00:00.000Z",
	}];
	const replies: { readonly conversationId: string; readonly callId: string; readonly reply: string }[] = [];
	const tasks = {
		listPendingClarifications: () => pending,
		replyToClarification: async (conversationId: string, _requestId: string, callId: string, _taskId: number, reply: string) => {
			replies.push({ conversationId, callId, reply });
			return "accepted" as const;
		},
	};
	// The route uses this small structural surface; no Durable task lifecycle is needed for this HTTP contract test.
	const server = await startPersonalAgentServer({ taskService: tasks as unknown as DurableTaskService, authorize: () => true });
	t.after(() => server.close());
	const origin = `http://${server.host}:${server.port}`;

	const list = await fetch(`${origin}/api/clarifications`);
	assert.equal(list.status, 200);
	assert.deepEqual(await list.json(), pending);

	const reply = await fetch(`${origin}/api/clarifications/call-1`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversationId: "conversation-1", requestId: "request-1", taskId: 1, reply: "Use reports/." }),
	});
	assert.equal(reply.status, 202);
	assert.deepEqual(replies, [{ conversationId: "conversation-1", callId: "call-1", reply: "Use reports/." }]);
});

test("the clarification API rejects empty replies", { timeout: 10_000 }, async (t) => {
	const tasks = {
		listPendingClarifications: () => [],
		replyToClarification: async () => "accepted" as const,
	};
	const server = await startPersonalAgentServer({ taskService: tasks as unknown as DurableTaskService, authorize: () => true });
	t.after(() => server.close());
	const response = await fetch(`http://${server.host}:${server.port}/api/clarifications/call-1`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ conversationId: "conversation-1", requestId: "request-1", taskId: 1, reply: "  " }),
	});
	assert.equal(response.status, 400);
});
