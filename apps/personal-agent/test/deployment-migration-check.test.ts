import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("deployment verifies migration when the existing app container restarts", async (t) => {
	const workflow = await readFile(new URL("../../../.github/workflows/personal-agent-deploy.yml", import.meta.url), "utf8");
	const step = workflow.split("      - name: Verify MySQL migration marker before source changes\n")[1]?.split("      - name: Sync source\n")[0];
	assert.ok(step, "migration verification step must exist");
	const script = step.split("        run: |\n")[1]?.replace(/^          /gmu, "");
	assert.ok(script, "migration verification script must exist");

	const directory = await mkdtemp(join(tmpdir(), "personal-agent-deploy-check-"));
	t.after(() => rm(directory, { recursive: true, force: true }));
	const deployDirectory = join(directory, "deploy");
	const binDirectory = join(directory, "bin");
	await mkdir(deployDirectory);
	await mkdir(binDirectory);
	await writeFile(join(deployDirectory, ".env"), "placeholder=true\n");
	const callsPath = join(directory, "docker-calls");
	const dockerPath = join(binDirectory, "docker");
	await writeFile(dockerPath, `#!/usr/bin/env bash
printf '%s\\n' "$1" >> "$DOCKER_CALLS"
case "$1" in
  ps) printf 'restarting-container\\n' ;;
  exec) echo 'Error response from daemon: Container restarting-container is restarting, wait until the container is running' >&2; exit 1 ;;
  run) exit 0 ;;
  *) echo "Unexpected Docker command: $1" >&2; exit 2 ;;
esac
`);
	await chmod(dockerPath, 0o755);
	const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
	const deployPath = deployDirectory.replaceAll("\\", "/");
	const result = spawnSync(bash, ["-c", script.replaceAll("/srv/personal-agent/app/apps/personal-agent/deploy/aliyun-ecs", deployPath)], {
		encoding: "utf8",
		env: { ...process.env, PATH: `${binDirectory}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`, DOCKER_CALLS: callsPath },
	});
	assert.equal(result.status, 0, result.stderr || result.error?.message);
	const calls = (await readFile(callsPath, "utf8")).trim().split("\n");
	assert.ok(calls.includes("run"), "verification must use an independent helper container");
	assert.ok(!calls.includes("exec"), "verification must not depend on the restarting app container");
});
