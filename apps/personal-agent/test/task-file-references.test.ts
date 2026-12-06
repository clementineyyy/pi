// Public trust-boundary and prompt behavior for task file references (#9).

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTaskRequestForModel, isTaskFileReferences } from "../src/server/task-file-references.ts";

test("file references require an absolute cloud or PC path and retain both copies", () => {
	const references = [{ cloudPath: "/srv/files/report.pdf", pcPath: "C:\\Users\\owner\\report.pdf" }];
	assert.equal(isTaskFileReferences(references), true);
	assert.equal(isTaskFileReferences([{ cloudPath: "relative/report.pdf" }]), false);
	assert.equal(isTaskFileReferences([{ pcPath: "Users\\owner\\report.pdf" }]), false);
	assert.equal(isTaskFileReferences([{}]), false);
	assert.equal(isTaskFileReferences([]), true);
});

test("model context receives file paths without copying file contents", () => {
	const references = [{ pcPath: "C:\\Users\\owner\\private.txt" }];
	const prompt = formatTaskRequestForModel("Summarize my file.", references);
	assert.match(prompt, /PC copy: C:\\Users\\owner\\private\.txt/u);
	assert.match(prompt, /wait and resume when the PC reconnects/u);
	assert.doesNotMatch(prompt, /private file contents/u);
});
