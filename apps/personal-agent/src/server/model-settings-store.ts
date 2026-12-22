// Updates only the model connection keys in the server's private environment file.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export type RuntimeEnvironmentUpdate = {
	readonly modelId?: string;
	readonly modelEndpoint?: string;
	readonly modelApiKey?: string;
	readonly searchEndpoint?: string;
	readonly searchToken?: string;
	readonly permissionMode?: "auto" | "approval";
	readonly permissionModelId?: string;
	readonly permissionModelEndpoint?: string;
	readonly permissionModelApiKey?: string;
};

const pendingWrites = new Map<string, Promise<void>>();
const personalSettingNames = [
	"AGENT_MODEL_ID",
	"AGENT_MODEL_ENDPOINT",
	"AGENT_MODEL_API_KEY",
	"AGENT_SEARCH_MCP_URL",
	"AGENT_SEARCH_MCP_TOKEN",
	"AGENT_PERMISSION_MODE",
	"AGENT_PERMISSION_MODEL_ID",
	"AGENT_PERMISSION_MODEL_ENDPOINT",
	"AGENT_PERMISSION_MODEL_API_KEY",
] as const;

/** Persists connection settings atomically while preserving unrelated environment variables. */
export function writeRuntimeEnvironmentSettings(path: string, update: RuntimeEnvironmentUpdate): Promise<void> {
	const target = resolve(path);
	const previousWrite = pendingWrites.get(target) ?? Promise.resolve();
	const write = previousWrite.catch(() => {}).then(() => persistRuntimeEnvironmentSettings(target, update));
	pendingWrites.set(target, write);
	return write.finally(() => {
		if (pendingWrites.get(target) === write) pendingWrites.delete(target);
	});
}

/** Removes only the user-editable model, search, and permission settings from the private environment file. */
export function clearRuntimeEnvironmentSettings(path: string): Promise<void> {
	const target = resolve(path);
	const previousWrite = pendingWrites.get(target) ?? Promise.resolve();
	const write = previousWrite.catch(() => {}).then(async () => {
		let contents: string;
		try { contents = await readFile(target, "utf8"); }
		catch (error) {
			if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
			throw error;
		}
		const declaration = new RegExp(`^\\s*(?:export\\s+)?(?:${personalSettingNames.join("|")})\\s*=`, "u");
		const lines = contents.split(/\r?\n/u).filter((line) => !declaration.test(line));
		const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
		try {
			await writeFile(temporary, lines.join(contents.includes("\r\n") ? "\r\n" : "\n"), { encoding: "utf8", flag: "wx", mode: 0o600 });
			await rename(temporary, target);
		} catch (error) {
			await rm(temporary, { force: true });
			throw error;
		}
	});
	pendingWrites.set(target, write);
	return write.finally(() => {
		if (pendingWrites.get(target) === write) pendingWrites.delete(target);
	});
}

/** Blanks user-editable settings so child workers cannot inherit values from the parent environment. */
export function clearRuntimeEnvironmentValues(env: NodeJS.ProcessEnv): void {
	for (const name of personalSettingNames) env[name] = "";
}

async function persistRuntimeEnvironmentSettings(target: string, update: RuntimeEnvironmentUpdate): Promise<void> {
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
	if (update.modelId !== undefined) setEnvironmentValue(lines, "AGENT_MODEL_ID", update.modelId);
	if (update.modelEndpoint !== undefined) setEnvironmentValue(lines, "AGENT_MODEL_ENDPOINT", update.modelEndpoint);
	if (update.modelApiKey !== undefined) setEnvironmentValue(lines, "AGENT_MODEL_API_KEY", update.modelApiKey);
	if (update.searchEndpoint !== undefined) setEnvironmentValue(lines, "AGENT_SEARCH_MCP_URL", update.searchEndpoint);
	if (update.searchToken !== undefined) setEnvironmentValue(lines, "AGENT_SEARCH_MCP_TOKEN", update.searchToken);
	if (update.permissionMode !== undefined) setEnvironmentValue(lines, "AGENT_PERMISSION_MODE", update.permissionMode);
	if (update.permissionModelId !== undefined) setEnvironmentValue(lines, "AGENT_PERMISSION_MODEL_ID", update.permissionModelId);
	if (update.permissionModelEndpoint !== undefined) setEnvironmentValue(lines, "AGENT_PERMISSION_MODEL_ENDPOINT", update.permissionModelEndpoint);
	if (update.permissionModelApiKey !== undefined) setEnvironmentValue(lines, "AGENT_PERMISSION_MODEL_API_KEY", update.permissionModelApiKey);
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
