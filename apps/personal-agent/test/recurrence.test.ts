// UTC calendar recurrence arithmetic for proactive task schedules (issue #2).

import assert from "node:assert/strict";
import { test } from "node:test";
import { nextOccurrenceAt } from "../src/server/recurrence.ts";

test("advances each fixed cadence unit in UTC", () => {
	assert.equal(nextOccurrenceAt("2026-12-02T10:15:30.250Z", { unit: "hours", interval: 3 }), "2026-12-02T13:15:30.250Z");
	assert.equal(nextOccurrenceAt("2026-12-02T10:15:30.250Z", { unit: "days", interval: 2 }), "2026-12-04T10:15:30.250Z");
	assert.equal(nextOccurrenceAt("2026-12-02T10:15:30.250Z", { unit: "weeks", interval: 2 }), "2026-12-16T10:15:30.250Z");
});

test("advances month and year cadences with end-of-month clamping", () => {
	assert.equal(nextOccurrenceAt("2025-01-31T08:00:00.000Z", { unit: "months", interval: 1 }), "2025-02-28T08:00:00.000Z");
	assert.equal(nextOccurrenceAt("2024-01-31T08:00:00.000Z", { unit: "months", interval: 1 }), "2024-02-29T08:00:00.000Z");
	assert.equal(nextOccurrenceAt("2024-02-29T08:00:00.000Z", { unit: "years", interval: 1 }), "2025-02-28T08:00:00.000Z");
	assert.equal(nextOccurrenceAt("2024-02-29T08:00:00.000Z", { unit: "years", interval: 4 }), "2028-02-29T08:00:00.000Z");
});

test("uses the UTC instant when input has a numeric offset", () => {
	assert.equal(nextOccurrenceAt("2026-12-02T10:00:00+02:00", { unit: "days", interval: 1 }), "2026-12-03T08:00:00.000Z");
});

test("preserves New York wall time across spring-forward except when the target time is missing", () => {
	assert.equal(
		nextOccurrenceAt("2026-03-07T08:30:15.250Z", { unit: "days", interval: 1 }, "America/New_York"),
		"2026-03-08T07:30:15.250Z",
	);
	assert.equal(
		nextOccurrenceAt("2026-03-07T07:30:15.250Z", { unit: "days", interval: 1 }, "America/New_York"),
		"2026-03-08T07:00:15.250Z",
	);
});

test("chooses the earlier instant for an ambiguous New York fall-back wall time", () => {
	assert.equal(
		nextOccurrenceAt("2026-10-31T05:30:00.000Z", { unit: "days", interval: 1 }, "America/New_York"),
		"2026-11-01T05:30:00.000Z",
	);
});

test("keeps hour cadence as elapsed UTC time across DST", () => {
	assert.equal(
		nextOccurrenceAt("2026-03-08T06:30:00.000Z", { unit: "hours", interval: 1 }, "America/New_York"),
		"2026-03-08T07:30:00.000Z",
	);
});

test("rejects invalid timestamps and cadence intervals", () => {
	assert.throws(() => nextOccurrenceAt("not-a-date", { unit: "days", interval: 1 }), RangeError);
	assert.throws(() => nextOccurrenceAt("2025-02-31T10:00:00Z", { unit: "days", interval: 1 }), RangeError);
	assert.throws(() => nextOccurrenceAt("2026-12-02T10:00:00Z", { unit: "days", interval: 0 }), RangeError);
	assert.throws(() => nextOccurrenceAt("2026-12-02T10:00:00Z", { unit: "days", interval: 1.5 }), RangeError);
});
