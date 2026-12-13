import assert from "node:assert/strict";
import { test } from "node:test";
import { createModelRuntime } from "../src/server/model.ts";

// GitHub issue #41: the action classifier uses a separately configured model.
test("classifier model settings stay separate from the task model and can be updated", () => {
	const runtime = createModelRuntime({
		AGENT_MODEL_ID: "task-model",
		AGENT_MODEL_ENDPOINT: "https://task.example/v1",
		AGENT_MODEL_API_KEY: "task-secret",
		AGENT_PERMISSION_MODEL_ID: "review-model",
		AGENT_PERMISSION_MODEL_ENDPOINT: "https://review.example/v1",
		AGENT_PERMISSION_MODEL_API_KEY: "review-secret",
	});
	assert.equal(runtime.configuration.permissionClassifierModelId, "review-model");
	assert.equal(runtime.permissionClassifierModel?.id, "review-model");
	assert.notEqual(runtime.permissionClassifierModel?.provider, runtime.model.provider);
	assert.equal(runtime.configuration.permissionClassifierCredentialConfigured, true);
	assert.equal(runtime.configuration.modelCredentialConfigured, true);
	runtime.updatePermissionClassifierSettings("next-review-model", "https://review.example/v2");
	assert.equal(runtime.configuration.modelCredentialConfigured, true);
	runtime.updateModelSettings("next-task-model", "https://task.example/v2");
	assert.equal(runtime.configuration.modelCredentialConfigured, true);
});
