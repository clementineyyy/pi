// Updates only the model connection keys in the server's private environment file.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type ModelEnvironmentUpdate = {
	readonly modelId: string;
	readonly endpoint: string;
	readonly apiKey?: string;
};

/** Persists model settings atomically while preserving unrelated environment variables. */
export async function writeModelEnvironmentSettings(path: string, update: ModelEnvironmentUpdate): Promise<void> {
	const target = resolve(path);
	const directory = dirname(target);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	let contents = "";
	try {
		contents = await readFile(target, "utf8");
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
	}
	const lineEnding = contents.includes("\r\n") ? "\r\n" : "\n";
	const lines = contents.length === 0 ? [] : contents.split(/\r?\n/u);
	if (lines.at(-1) === "") lines.pop();
	setEnvironmentValue(lines, "AGENT_MODEL_ID", update.modelId);
	setEnvironmentValue(lines, "AGENT_MODEL_ENDPOINT", update.endpoint);
	if (update.apiKey !== undefined) setEnvironmentValue(lines, "AGENT_MODEL_API_KEY", update.apiKey);
	const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, `${lines.join(lineEnding)}${lineEnding}`, { encoding: "utf8", flag: "wx", mode: 0o600 });
		await rename(temporary, target);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
}

function setEnvironmentValue(lines: string[], name: string, value: string): void {
	const declaration = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`, "u");
	const assignment = `${name}=${JSON.stringify(value)}`;
	let found = false;
	for (let index = 0; index < lines.length; index++) {
		if (!declaration.test(lines[index]!)) continue;
		lines[index] = assignment;
		found = true;
	}
	if (!found) lines.push(assignment);
}
