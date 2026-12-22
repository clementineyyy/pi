// Persists first-use names and language preferences for the main conversation.

import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export type CoordinatorOnboarding = {
	readonly agentName: string;
	readonly userName: string;
	readonly languages: readonly string[];
	readonly greeting: string;
	readonly createdAt: string;
};

export type CoordinatorOnboardingInput = Omit<CoordinatorOnboarding, "greeting" | "createdAt">;

type SavedCoordinatorOnboarding = Omit<CoordinatorOnboarding, "createdAt"> & { readonly createdAt?: string };

/** Opens the persistent first-use settings for the main conversation. */
export class CoordinatorOnboardingStore {
	readonly #path: string;
	#value: CoordinatorOnboarding | undefined;
	#saveTail: Promise<void> = Promise.resolve();

	private constructor(stateDirectory: string) {
		this.#path = join(resolve(stateDirectory), "coordinator-onboarding.json");
	}

	/** Loads saved first-use settings, creating the parent directory when needed. */
	static async open(stateDirectory: string): Promise<CoordinatorOnboardingStore> {
		const store = new CoordinatorOnboardingStore(stateDirectory);
		await mkdir(resolve(stateDirectory), { recursive: true });
		try {
			const value: unknown = JSON.parse(await readFile(store.#path, "utf8")) as unknown;
			if (!isSavedCoordinatorOnboarding(value)) throw new Error("The main conversation preferences are invalid.");
			const createdAt = value.createdAt ?? new Date((await stat(store.#path)).mtimeMs).toISOString();
			store.#value = { ...value, createdAt };
			if (!value.createdAt) await store.save(store.#value);
		} catch (error) {
			if (!isMissingFile(error)) throw error;
		}
		return store;
	}

	/** Returns the saved preferences, if first-use setup has been completed. */
	current(): CoordinatorOnboarding | undefined {
		return this.#value;
	}

	/** Removes the saved first-use profile so the next main conversation starts onboarding again. */
	async clear(): Promise<void> {
		await this.#saveTail.catch(() => {});
		this.#value = undefined;
		await rm(this.#path, { force: true });
	}

	/** Saves first-use settings once and returns the persisted greeting. */
	async complete(input: CoordinatorOnboardingInput): Promise<CoordinatorOnboarding> {
		if (this.#value) return this.#value;
		const agentName = input.agentName.trim() || "Cooky";
		const userName = input.userName.trim();
		const languages = input.languages.map((language) => language.trim()).filter(Boolean);
		const languageText = languages.length > 0 ? languages.join("、") : "使用中文交流";
		const greeting = `好，以后我叫 ${agentName}${userName ? `，称呼你为 ${userName}` : ""}。我会按“${languageText}”和你交流。这些偏好已经保存在主对话里，之后会继续沿用。第一次想从什么开始？可以聊聊手头的项目、要整理的事情，也可以先随便聊聊。`;
		const onboarding = { agentName, userName, languages, greeting, createdAt: new Date().toISOString() };
		this.#value = onboarding;
		await this.save(onboarding);
		return onboarding;
	}

	private save(value: CoordinatorOnboarding): Promise<void> {
		this.#saveTail = this.#saveTail.catch(() => {}).then(async () => {
			const temporaryPath = `${this.#path}.${process.pid}.tmp`;
			await writeFile(temporaryPath, JSON.stringify(value), "utf8");
			await rename(temporaryPath, this.#path);
		});
		return this.#saveTail;
	}
}

function isSavedCoordinatorOnboarding(value: unknown): value is SavedCoordinatorOnboarding {
	return isRecord(value) && typeof value.agentName === "string" && typeof value.userName === "string" &&
		Array.isArray(value.languages) && value.languages.every((language) => typeof language === "string") && typeof value.greeting === "string" &&
		(value.createdAt === undefined || typeof value.createdAt === "string" && Number.isFinite(Date.parse(value.createdAt)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
	return isRecord(error) && error.code === "ENOENT";
}
