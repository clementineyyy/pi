import assert from "node:assert/strict";
import { test } from "node:test";
import { nextWorkerAssignment, type WorkerAssignment } from "../src/server/worker-scheduling.ts";

test("an idle worker receives the earliest urgent assignment matching its domain", () => {
	const assignments: WorkerAssignment[] = [
		{ id: "normal-old", domain: "research", urgency: "normal", acceptedAt: "2026-12-21T10:00:00.000Z" },
		{ id: "urgent-other", domain: "coding", urgency: "urgent", acceptedAt: "2026-12-21T10:01:00.000Z" },
		{ id: "urgent-late", domain: "research", urgency: "urgent", acceptedAt: "2026-12-21T10:02:00.000Z" },
		{ id: "urgent-first", domain: "research", urgency: "urgent", acceptedAt: "2026-12-21T10:01:00.000Z" },
	];

	assert.equal(nextWorkerAssignment(assignments, "research")?.id, "urgent-first");
});

test("a worker with no matching domain leaves the queue untouched", () => {
	const assignment: WorkerAssignment = {
		id: "coding-task",
		domain: "coding",
		urgency: "normal",
		acceptedAt: "2026-12-21T10:00:00.000Z",
	};

	assert.equal(nextWorkerAssignment([assignment], "research"), undefined);
});
