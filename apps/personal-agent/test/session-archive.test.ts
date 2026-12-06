// Public behavior of per-conversation JSONL session archives.

import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { openPersonalAgentSessionArchive } from "../src/server/session-archive.ts";

// Regression coverage for GitHub issue #9.
test("a conversation archive reopens its accepted submission from one coding-agent JSONL file", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-session-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const options = { cwd: directory, sessionDir: join(directory, "sessions"), conversationId: "conversation-42" };
	const archive = openPersonalAgentSessionArchive(options);
	const event = {
		type: "submission.accepted",
		eventId: "request-1",
		requestId: "request-1",
		mode: "chat",
		request: "Keep this accepted request in its conversation archive.",
		submittedAt: "2026-12-05T00:00:00.000Z",
	} as const;

	archive.append(event);

	const reopened = openPersonalAgentSessionArchive(options);
	assert.deepEqual(reopened.events(), [event]);
	const sessionFiles = await readdir(options.sessionDir);
	assert.equal(sessionFiles.length, 1);
	const lines = (await readFile(join(options.sessionDir, sessionFiles[0]!), "utf8")).trim().split("\n");
	const entries = lines.map((line) => JSON.parse(line) as { type: string; customType?: string; data?: unknown; message?: { role: string; content: string } });
	assert.equal(entries[0]?.type, "session");
	assert.ok(entries.some((entry) => entry.type === "message" && entry.message?.role === "user" && entry.message.content === event.request));
	assert.ok(entries.some((entry) => entry.type === "custom" && entry.customType === "personal-agent.state.v1"));
});

// Regression coverage for GitHub issue #9.
test("a migrated proactive document retains its full recovery state after reopening", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-migration-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const options = { cwd: directory, sessionDir: join(directory, "sessions"), conversationId: "conversation-legacy" };
	const archive = openPersonalAgentSessionArchive(options);
	const accepted = {
		type: "submission.accepted",
		eventId: "legacy-submission",
		requestId: "legacy-submission",
		mode: "chat",
		request: "Keep this task's recovery state.",
		submittedAt: "2026-12-05T00:00:00.000Z",
	} as const;
	const document = {
		type: "migration.document" as const,
		eventId: "migration:task:task-1",
		documentKind: "personal-agent.proactive-task" as const,
		documentKey: "task-1",
		document: {
			id: "task-1",
			request: "Keep this task's recovery state.",
			state: "queued",
			createdAt: "2026-12-05T00:00:00.000Z",
			updatedAt: "2026-12-05T00:01:00.000Z",
			retryCount: 2,
			currentOccurrenceRequestId: "occurrence-2:repair:2",
		pendingNotificationSummaries: ["A pending result"],
		notifications: [{ id: "notice-1", occurrenceIds: ["occurrence-1"] }],
		},
		migratedAt: "2026-12-05T00:01:00.000Z",
	};
	const occurrence = {
		type: "migration.document" as const,
		eventId: "migration:occurrence:occurrence-2",
		documentKind: "personal-agent.proactive-occurrence" as const,
		documentKey: "occurrence-2",
		document: { taskId: "task-1", id: "occurrence-2", state: "failed", failure: "A retry is pending." },
		migratedAt: "2026-12-05T00:01:30.000Z",
	};
	const monitorEvent = {
		type: "migration.document" as const,
		eventId: "migration:monitor-event:event-2",
		documentKind: "personal-agent.proactive-monitor-event" as const,
		documentKey: "event-2",
		document: { taskId: "task-1", key: "event-2", state: "pending", content: "Full event content." },
		migratedAt: "2026-12-05T00:01:45.000Z",
	};

	archive.append(accepted);
	archive.append(document);
	archive.append(occurrence);
	archive.append(monitorEvent);

	const reopened = openPersonalAgentSessionArchive(options);
	assert.deepEqual(reopened.events(), [accepted, document, occurrence, monitorEvent]);
	assert.deepEqual(reopened.snapshot().tasks, [{
		taskId: "legacy-submission",
		kind: "submission",
		request: "Keep this task's recovery state.",
		acceptedAt: "2026-12-05T00:00:00.000Z",
		updatedAt: "2026-12-05T00:00:00.000Z",
	}, {
		taskId: "task-1",
		kind: "proactive",
		request: "Keep this task's recovery state.",
		acceptedAt: "2026-12-05T00:00:00.000Z",
		state: "queued",
		updatedAt: "2026-12-05T00:01:00.000Z",
	}]);
});

// Regression coverage for GitHub issue #9.
test("a migrated Durable model message is written as a coding-agent message entry once", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-message-migration-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const options = { cwd: directory, sessionDir: join(directory, "sessions"), conversationId: "conversation-message-legacy" };
	const archive = openPersonalAgentSessionArchive(options);
	const event = {
		type: "migration.message",
		eventId: "migration:message:legacy-entry:0",
		sourceEntryId: "legacy-entry",
		messageIndex: 0,
		message: { role: "user", content: "The exact model-facing message", timestamp: 1_796_438_400_000 },
	} as const;

	archive.appendMigratedMessage(event);
	archive.appendMigratedMessage(event);
	const reopened = openPersonalAgentSessionArchive(options);
	reopened.appendMigratedMessage(event);
	const lines = (await readFile(reopened.getSessionFile()!, "utf8")).trim().split("\n");
	const entries = lines.map((line) => JSON.parse(line) as { type: string; message?: { role: string; content: string } });
	assert.equal(entries.filter((entry) => entry.type === "message" && entry.message?.content === event.message.content).length, 1);
});

// Regression coverage for GitHub issue #9.
test("model transcript archiving preserves assistant and tool-result messages across reopen", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-personal-agent-tool-message-"));
	t.after(async () => rm(directory, { recursive: true, force: true }));
	const options = { cwd: directory, sessionDir: join(directory, "sessions"), conversationId: "conversation-tool-message" };
	const archive = openPersonalAgentSessionArchive(options);
	archive.append({
		type: "submission.accepted",
		eventId: "request-tool-message",
		requestId: "request-tool-message",
		mode: "research",
		request: "Use the tool and retain its result.",
		submittedAt: "2026-12-05T00:00:00.000Z",
	});
	const messages: readonly { readonly sourceEntryId: string; readonly messageIndex: number; readonly message: Message }[] = [
		{
			sourceEntryId: "tool-entry",
			messageIndex: 0,
			message: {
				role: "assistant",
				content: [{ type: "text", text: "Calling search." }],
				api: "openai-completions",
				provider: "test",
				model: "test-model",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: 1_796_438_400_000,
			},
		},
		{
			sourceEntryId: "tool-entry",
			messageIndex: 1,
			message: {
				role: "toolResult",
				toolCallId: "call-search-1",
				toolName: "public_web_search",
				content: [{ type: "text", text: "Exact search result returned to the model." }],
				isError: false,
				timestamp: 1_796_438_400_000,
			},
		},
	];
	for (const item of messages) archive.appendMigratedMessage({ type: "migration.message", eventId: `migration:message:${item.sourceEntryId}:${item.messageIndex}`, ...item });

	const reopened = openPersonalAgentSessionArchive(options);
	for (const item of messages) reopened.appendMigratedMessage({ type: "migration.message", eventId: `migration:message:${item.sourceEntryId}:${item.messageIndex}`, ...item });
	const lines = (await readFile(reopened.getSessionFile()!, "utf8")).trim().split("\n");
	const entries = lines.map((line) => JSON.parse(line) as { type: string; message?: { role: string; content: unknown } });
	assert.equal(entries.filter((entry) => entry.type === "message" && entry.message?.role === "assistant" && JSON.stringify(entry.message.content).includes("Calling search.")).length, 1);
	assert.equal(entries.filter((entry) => entry.type === "message" && entry.message?.role === "toolResult").length, 1);
	assert.ok(lines.some((line) => line.includes("Exact search result returned to the model.")));
});
