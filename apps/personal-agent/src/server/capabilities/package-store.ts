// Persists the stable IDs of capability packages enabled in this personal-agent installation.

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { isStableId, type PackageId } from "./manifest.ts";

const STORE_VERSION = 1;

type InstalledPackageStore = {
	readonly schemaVersion: 1;
	readonly packageIds: readonly PackageId[];
};

/** Loads installed package IDs, returning an empty set when the store has not been created yet. */
export async function readInstalledPackageIds(path: string): Promise<ReadonlySet<PackageId>> {
	let contents: string;
	try {
		contents = await readFile(resolve(path), "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Set();
		throw error;
	}
	let value: unknown;
	try {
		value = JSON.parse(contents);
	} catch {
		throw new Error("The installed capability package store contains invalid JSON.");
	}
	if (!isInstalledPackageStore(value)) throw new Error("The installed capability package store has an invalid format.");
	return new Set(value.packageIds);
}

/** Loads package IDs explicitly disabled by the user. */
export async function readDisabledCapabilityPackageIds(path: string): Promise<ReadonlySet<PackageId>> {
	return readInstalledPackageIds(path);
}

/** Atomically replaces the installed package ID set after an approved package change. */
export async function writeInstalledPackageIds(path: string, packageIds: readonly PackageId[]): Promise<void> {
	const target = resolve(path);
	const directory = dirname(target);
	await mkdir(directory, { recursive: true });
	const store: InstalledPackageStore = { schemaVersion: STORE_VERSION, packageIds: [...new Set(packageIds)].sort() };
	const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, `${JSON.stringify(store)}\n`, { encoding: "utf8", flag: "wx" });
		await rename(temporary, target);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
}

/** Atomically persists the user's disabled built-in capability packages. */
export async function writeDisabledCapabilityPackageIds(path: string, packageIds: readonly PackageId[]): Promise<void> {
	return writeInstalledPackageIds(path, packageIds);
}

function isInstalledPackageStore(value: unknown): value is InstalledPackageStore {
	return value !== null && typeof value === "object" && !Array.isArray(value) &&
		"schemaVersion" in value && value.schemaVersion === STORE_VERSION &&
		"packageIds" in value && Array.isArray(value.packageIds) && value.packageIds.every(isStableId) &&
		new Set(value.packageIds).size === value.packageIds.length;
}
