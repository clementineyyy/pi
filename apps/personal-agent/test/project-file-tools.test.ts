// Verifies the scoped project file tool extension and its path admission boundary.

import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { ActionReviewInput } from "../src/server/action-classifier.ts";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import type { ToolHookCall } from "@earendil-works/pi-durable";
import { createSecurityPolicyExtension } from "../src/server/security-policy.ts";
import { createProjectFileWorkspace } from "../src/server/project-file-tools.ts";

// GitHub issue #42: project file tools stay inside the workspace and classify out-of-scope edits.
test("project file tools expose read, edit, and write without bash", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspace = await createProjectFileWorkspace(root);
	assert.deepEqual(workspace.extension.tools?.map((tool) => tool.name), ["read", "edit", "write"]);
});

test("project file admission accepts in-root files and rejects protected or external paths", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, "src"));
	await writeFile(join(root, "src", "index.ts"), "export const answer = 1;\n");
	await writeFile(join(root, ".env"), "API_KEY=secret\n");
	const workspace = await createProjectFileWorkspace(root);
	assert.equal(await workspace.canAutoAllowProjectFileCall(toolCall("read", "src/index.ts")), true);
	assert.equal(await workspace.canAutoAllowProjectFileCall(toolCall("edit", "src/index.ts")), true);
	assert.equal(await workspace.canAutoAllowProjectFileCall(toolCall("write", "src/new.ts")), true);
	assert.equal(await workspace.canAutoAllowProjectFileCall(toolCall("edit", "../outside.ts")), false);
	assert.equal(await workspace.canAutoAllowProjectFileCall(toolCall("read", ".env")), false);
	assert.equal(await workspace.canAutoAllowProjectFileCall(toolCall("write", ".git/config")), false);
});

test("cloud file tools block Windows PC paths and leave the cloud workspace unchanged", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspace = await createProjectFileWorkspace(root);
	const path = "D:\\桌面\\AI交互疑惑.txt";
	assert.match(await workspace.projectFileDenyReason(toolCall("write", path)) ?? "", /Windows PC path/u);
	let classifierCalled = false;
	const policy = createSecurityPolicyExtension({
		permissionMode: () => "auto",
		projectFileOperationAllowed: workspace.canAutoAllowProjectFileCall,
		projectFileDenyReason: workspace.projectFileDenyReason,
		classifier: { timeoutMs: 100, async screen() { classifierCalled = true; return "review"; }, async review() { return { decision: "allow" }; } },
	});
	const registry = createRegistry();
	registry.install(workspace.extension);
	registry.install(policy);
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("write", { path, content: "hello world" }), { stopReason: "toolUse" }),
		fauxAssistantMessage("The Windows PC path was blocked by the cloud file boundary."),
	]);
	const models = createModels();
	models.setProvider(faux.provider);
	const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => workspace.env }, BACKGROUND_CONTEXT);
	t.after(async () => harness.close(BACKGROUND_CONTEXT));
	const conversation = await harness.root(BACKGROUND_CONTEXT, {
		agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [workspace.extension, policy] },
	});
	const outcome = await (await conversation.submit({ type: "input", content: "Write this on my PC: D:\\桌面\\AI交互疑惑.txt" }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
	assert.equal(outcome.status, "done", JSON.stringify(outcome));
	assert.equal(classifierCalled, false);
	assert.deepEqual(await readdir(root), []);
});

test("project file tools reject symlink paths at the environment boundary", async (t) => {
	const parent = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const root = join(parent, "workspace");
	const outside = join(parent, "outside");
	await mkdir(root);
	await mkdir(outside);
	await writeFile(join(outside, "secret.txt"), "outside value\n");
	await symlink(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
	const workspace = await createProjectFileWorkspace(root);
	const call = toolCall("write", "escape/secret.txt");
	assert.equal(await workspace.canAutoAllowProjectFileCall(call), false);
	assert.match(await workspace.projectFileDenyReason(call) ?? "", /symbolic links/u);
	const result = await workspace.env.writeFile(join(root, "escape", "secret.txt"), "changed\n", BACKGROUND_CONTEXT);
	assert.equal(result.ok, false);
	assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "outside value\n");
});

test("Harness auto mode directly allows project edits and classifies external edits", async (t) => {
	const parent = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const root = join(parent, "workspace");
	const outside = join(parent, "outside.txt");
	await mkdir(root);
	await writeFile(join(root, "file.txt"), "old value\n");
	await writeFile(outside, "outside value\n");
	for (const scenario of [
		{ path: "file.txt", classifierDecision: "allow" as const, expectedClassifierCalls: 0, expectedRootContent: "new value\n", expectedOutsideContent: "outside value\n" },
		{ path: "../outside.txt", classifierDecision: "block" as const, expectedClassifierCalls: 1, expectedRootContent: "old value\n", expectedOutsideContent: "outside value\n" },
	]) {
		await writeFile(join(root, "file.txt"), "old value\n");
		const workspace = await createProjectFileWorkspace(root);
		const classifierInputs: ActionReviewInput[] = [];
		const policy = createSecurityPolicyExtension({
			permissionMode: () => "auto",
			projectFileOperationAllowed: workspace.canAutoAllowProjectFileCall,
			projectFileDenyReason: workspace.projectFileDenyReason,
			classifier: {
				timeoutMs: 100,
				async screen(input) { classifierInputs.push(input); return "review"; },
				async review() { return scenario.classifierDecision === "allow" ? { decision: "allow" } : { decision: "block", reason: "External file edits need review." }; },
			},
		});
		const registry = createRegistry();
		registry.install(workspace.extension);
		registry.install(policy);
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("edit", {
				path: scenario.path,
				edits: [{ oldText: scenario.path === "file.txt" ? "old value" : "outside value", newText: "new value" }],
			}), { stopReason: "toolUse" }),
			fauxAssistantMessage("The edit completed or was blocked.")
		]);
		const models = createModels();
		models.setProvider(faux.provider);
		const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => workspace.env }, BACKGROUND_CONTEXT);
		t.after(async () => harness.close(BACKGROUND_CONTEXT));
		const conversation = await harness.root(BACKGROUND_CONTEXT, {
			agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [workspace.extension, policy] },
		});
		const outcome = await (await conversation.submit({ type: "input", content: "Change the requested file." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
		assert.equal(outcome.status, "done", JSON.stringify(outcome));
		assert.equal(classifierInputs.length, scenario.expectedClassifierCalls);
		assert.equal(await readFile(join(root, "file.txt"), "utf8"), scenario.expectedRootContent);
		assert.equal(await readFile(outside, "utf8"), scenario.expectedOutsideContent);
	}
});

test("a classifier allow cannot use an in-project symlink to write outside the workspace", async (t) => {
	const parent = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const root = join(parent, "workspace");
	const outside = join(parent, "outside");
	await mkdir(root);
	await mkdir(outside);
	await writeFile(join(outside, "secret.txt"), "outside value\n");
	await symlink(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
	const workspace = await createProjectFileWorkspace(root);
	const policy = createSecurityPolicyExtension({
		permissionMode: () => "auto",
		projectFileOperationAllowed: workspace.canAutoAllowProjectFileCall,
		projectFileDenyReason: workspace.projectFileDenyReason,
		classifier: { timeoutMs: 100, async screen() { return "review"; }, async review() { return { decision: "allow" }; } },
	});
	const registry = createRegistry();
	registry.install(workspace.extension);
	registry.install(policy);
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("write", { path: "escape/secret.txt", content: "changed\n" }), { stopReason: "toolUse" }),
		fauxAssistantMessage("The unsafe path was blocked by the project filesystem boundary."),
	]);
	const models = createModels();
	models.setProvider(faux.provider);
	const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => workspace.env }, BACKGROUND_CONTEXT);
	t.after(async () => harness.close(BACKGROUND_CONTEXT));
	const conversation = await harness.root(BACKGROUND_CONTEXT, {
		agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [workspace.extension, policy] },
	});
	const outcome = await (await conversation.submit({ type: "input", content: "Write the file through the project link." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
	assert.equal(outcome.status, "done", JSON.stringify(outcome));
	assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "outside value\n");
});

test("approval mode still gates project edits with the exact edit call", async (t) => {
	const parent = await mkdtemp(join(tmpdir(), "pi-project-tools-"));
	t.after(() => rm(parent, { recursive: true, force: true }));
	const root = join(parent, "workspace");
	await mkdir(root);
	for (const approved of [false, true]) {
		await writeFile(join(root, "file.txt"), "old value\n");
		const workspace = await createProjectFileWorkspace(root);
		let classifierCalled = false;
		let approvalCall: ToolHookCall | undefined;
		const policy = createSecurityPolicyExtension({
			permissionMode: () => "approval",
			async requestApproval(call) { approvalCall = call; return approved; },
			projectFileOperationAllowed: workspace.canAutoAllowProjectFileCall,
			projectFileDenyReason: workspace.projectFileDenyReason,
			classifier: { timeoutMs: 100, async screen() { classifierCalled = true; return "review"; }, async review() { return { decision: "allow" }; } },
		});
		const registry = createRegistry();
		registry.install(workspace.extension);
		registry.install(policy);
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(fauxToolCall("edit", {
				path: "file.txt",
				edits: [{ oldText: "old value", newText: "new value" }],
			}), { stopReason: "toolUse" }),
			fauxAssistantMessage("The requested file change was handled.")
		]);
		const models = createModels();
		models.setProvider(faux.provider);
		const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => workspace.env }, BACKGROUND_CONTEXT);
		t.after(async () => harness.close(BACKGROUND_CONTEXT));
		const conversation = await harness.root(BACKGROUND_CONTEXT, {
			agent: { model: { provider: "faux", modelId: "faux-1" }, extensions: [workspace.extension, policy] },
		});
		const outcome = await (await conversation.submit({ type: "input", content: "Update the file." }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
		assert.equal(outcome.status, "done", JSON.stringify(outcome));
		assert.equal(approvalCall?.name, "edit");
		assert.deepEqual(approvalCall?.arguments, { path: "file.txt", edits: [{ oldText: "old value", newText: "new value" }] });
		assert.equal(classifierCalled, false);
		assert.equal(await readFile(join(root, "file.txt"), "utf8"), approved ? "new value\n" : "old value\n");
	}
});

function toolCall(name: string, path: string): ToolHookCall {
	return { type: "toolCall", id: "fixture-call", name, arguments: { path } };
}
