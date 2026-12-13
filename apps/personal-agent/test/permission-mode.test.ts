import assert from "node:assert/strict";
import { test } from "node:test";
import { createModelRuntime } from "../src/server/model.ts";

// GitHub issue #41: auto mode is the default and the existing approval mode remains selectable.
test("the runtime defaults to auto permission mode and applies mode changes immediately", () => {
	const runtime = createModelRuntime({});
	assert.equal(runtime.configuration.permissionMode, "auto");
	assert.equal(runtime.updatePermissionMode("approval").permissionMode, "approval");
	assert.equal(runtime.updatePermissionMode("auto").permissionMode, "auto");
});
