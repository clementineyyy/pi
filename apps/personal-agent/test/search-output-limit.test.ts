// Regression coverage for GitHub issue #9.

import assert from "node:assert/strict";
import { MCP_OUTPUT_MAX_BYTES } from "@earendil-works/pi-mcp";
import { test } from "node:test";
import { limitSearchResult } from "../src/server/search.ts";

test("public search tool results use pi's explicit bounded representation", async () => {
	const original = `begin:${"x".repeat(MCP_OUTPUT_MAX_BYTES)}:end`;
	const limited = await limitSearchResult(original);
	assert.equal(limited.length, 1);
	const output = limited[0]?.text;
	assert.ok(output);
	assert.match(output, /^Warning: truncated output/u);
	assert.ok(output.includes("begin:"));
	assert.ok(output.includes("chars truncated"));
	assert.ok(output.endsWith(":end"));
	assert.ok(Buffer.byteLength(output) < MCP_OUTPUT_MAX_BYTES + 1_024);
});

test("public search results within the pi limit are preserved exactly", async () => {
	const text = "Short result with https://example.com/source";
	assert.deepEqual(await limitSearchResult(text), [{ type: "text", text }]);
});
