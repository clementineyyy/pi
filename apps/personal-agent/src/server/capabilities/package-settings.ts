// Persists user settings submitted by an installed capability package UI.

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { JsonObject } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";

/** Reads a package's saved settings, returning an empty object when no settings exist yet. */
export async function readCapabilityPackageSettings(directory: string, packageId: string): Promise<JsonObject> {
	const path = settingsPath(directory, packageId);
	let contents: string;
	try {
		contents = await readFile(path, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
		throw error;
	}
	let value: unknown;
	try {
		value = JSON.parse(contents);
	} catch {
		throw new Error("The capability package settings store contains invalid JSON.");
	}
	if (!isJsonObject(value)) throw new Error("The capability package settings store has an invalid format.");
	return value;
}

/** Atomically saves a JSON object for one installed package. */
export async function writeCapabilityPackageSettings(directory: string, packageId: string, settings: JsonObject): Promise<void> {
	const path = settingsPath(directory, packageId);
	await mkdir(directory, { recursive: true });
	const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, `${JSON.stringify(settings)}\n`, { encoding: "utf8", flag: "wx" });
		await rename(temporary, path);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
}

/** Removes saved settings after the owning package is uninstalled. */
export async function deleteCapabilityPackageSettings(directory: string, packageId: string): Promise<void> {
	await rm(settingsPath(directory, packageId), { force: true });
}

/** Checks that a settings request is a JSON object at the API trust boundary. */
export function isCapabilityPackageSettings(value: unknown): value is JsonObject {
	return isJsonObject(value);
}

function settingsPath(directory: string, packageId: string): string {
	const fileName = createHash("sha256").update(packageId).digest("hex");
	return resolve(directory, `${fileName}.json`);
}

function isJsonObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value) && Object.values(value).every(isJsonValue);
}

function isJsonValue(value: unknown): value is JsonValue {
	if (value === null || typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(isJsonValue);
	return isJsonObject(value);
}
