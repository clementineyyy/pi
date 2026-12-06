// Regression coverage for GitHub issue #9.

import assert from "node:assert/strict";
import { MCP_OUTPUT_MAX_BYTES } from "@earendil-works/pi-mcp";
import { test } from "node:test";
import { commandToolResult } from "../src/server/pc-companion-tool.ts";
import type { PcCommandResult } from "../src/server/pc-companion.ts";

test("short PC command results are returned unchanged", async () => {
	const result: PcCommandResult = { state: "exited", stdout: "ready", stderr: "", exitCode: 0 };
	assert.deepEqual(await commandToolResult(result), { output: [{ type: "text", text: "stdout:\nready\nstderr:\n\nexit code: 0" }] });
});

test("oversized PC command results use pi's marked head-and-tail representation", async () => {
	const result: PcCommandResult = { state: "exited", stdout: `start:${"x".repeat(MCP_OUTPUT_MAX_BYTES)}:end`, stderr: "complete", exitCode: 0 };
	const toolResult = await commandToolResult(result);
	assert.equal(toolResult.output.length, 1);
	const output = toolResult.output[0]?.text;
	assert.ok(output);
	assert.match(output, /^Warning: truncated output/u);
	assert.ok(output.includes("start:"));
	assert.ok(output.includes("chars truncated"));
	assert.ok(output.endsWith("stderr:\ncomplete\nexit code: 0"));
	assert.ok(Buffer.byteLength(output) < MCP_OUTPUT_MAX_BYTES + 1_024);
});
