// Stores user-owned long-term memories and pending confirmations as local Markdown files.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

export type MemoryProposal = {
	readonly id: string;
	readonly category: string;
	readonly content: string;
	readonly source: string;
	readonly createdAt: string;
};

export type UserMemory = {
	readonly id: string;
	readonly category: string;
	readonly content: string;
	readonly createdAt: string;
	readonly path: string;
	readonly markdown: string;
};

type StoredProposal = MemoryProposal & { readonly existingContent?: string; readonly change?: { readonly memoryId: string; readonly replacement?: string } };
type MemoryUpdate = { readonly category?: string; readonly content?: string; readonly createdAt?: string; readonly markdown?: string };
type ParsedMarkdown = { readonly content: string; readonly createdAt?: string };

/** Opens a Markdown memory directory with a durable, ordered confirmation queue. */
export async function openMemoryStore(directory: string) {
	const root = resolve(directory);
	const pendingPath = join(root, "pending.json");
	await mkdir(root, { recursive: true });
	let proposals = await readProposals(pendingPath);

	return {
		async propose(input: Omit<MemoryProposal, "id" | "createdAt">) {
			const category = safeSlug(input.category);
			if (!category || !input.content.trim()) throw new Error("Memory proposals require a valid category and non-empty content.");
			const proposal: StoredProposal = { ...input, category, id: randomUUID(), createdAt: new Date().toISOString() };
			proposals = [...proposals, proposal];
			await persistProposals(pendingPath, proposals);
			return proposal;
		},
		async proposeChange(input: { readonly memoryId: string; readonly replacement?: string }) {
			const memory = await this.get(input.memoryId);
			if (!memory) return undefined;
			const proposal: StoredProposal = {
				id: randomUUID(), category: memory.category, content: input.replacement ?? "Delete this memory", source: "Agent-proposed change", existingContent: memory.content,
				createdAt: new Date().toISOString(), change: { memoryId: memory.id, ...(input.replacement === undefined ? {} : { replacement: input.replacement }) },
			};
			proposals = [...proposals, proposal];
			await persistProposals(pendingPath, proposals);
			return proposal;
		},
		pending: async (): Promise<readonly StoredProposal[]> => proposals,
		async confirm(id: string, clarification: string) {
			const proposal = proposals.find((item) => item.id === id);
			if (!proposal) return false;
			if (proposal.change) {
				if (proposal.change.replacement === undefined) await this.delete(proposal.change.memoryId);
				else await this.edit(proposal.change.memoryId, proposal.change.replacement);
			} else {
				const clarificationText = clarification.trim();
				const content = clarificationText ? `${proposal.content}\n\nClarification: ${clarificationText}` : proposal.content;
				await writeMemory(root, proposal.category, content, proposal.createdAt);
			}
			proposals = proposals.filter((item) => item.id !== id);
			await persistProposals(pendingPath, proposals);
			return true;
		},
		async reject(id: string) {
			const next = proposals.filter((item) => item.id !== id);
			if (next.length === proposals.length) return false;
			proposals = next;
			await persistProposals(pendingPath, proposals);
			return true;
		},
		list: async (): Promise<readonly UserMemory[]> => listMemories(root),
		get: async (id: string): Promise<UserMemory | undefined> => (await listMemories(root)).find((memory) => memory.id === id),
		async create(input: { readonly category: string; readonly content: string; readonly createdAt?: string }) {
			const category = safeSlug(input.category);
			const content = input.content.trim();
			const createdAt = input.createdAt ?? new Date().toISOString();
			validateMemory(category, content, createdAt);
			return writeMemory(root, category, content, createdAt);
		},
		async edit(id: string, content: string) {
			const memory = await this.get(id);
			if (!memory) return false;
			await this.update(id, { content });
			return true;
		},
		async update(id: string, input: MemoryUpdate) {
			const memory = await this.get(id);
			if (!memory) return undefined;
			const category = safeSlug(input.category ?? memory.category);
			const parsed = input.markdown === undefined ? undefined : parseMarkdown(input.markdown);
			const content = (parsed?.content ?? input.content ?? memory.content).trim();
			const createdAt = input.createdAt ?? parsed?.createdAt ?? memory.createdAt;
			validateMemory(category, content, createdAt);
			const oldPath = join(root, memory.path);
			const folder = join(root, category);
			await mkdir(folder, { recursive: true });
			const fileName = await availableFileName(folder, memory.id, oldPath);
			const newPath = join(folder, fileName);
			const nextMarkdown = input.markdown === undefined
				? formatMarkdown(basename(fileName, ".md"), createdAt, content)
				: updateMarkdownDate(input.markdown, createdAt);
			if (oldPath === newPath) await writeFile(newPath, nextMarkdown, "utf8");
			else {
				await writeFile(newPath, nextMarkdown, { encoding: "utf8", flag: "wx" });
				await rm(oldPath);
			}
			await updateIndex(root, memory.category);
			if (category !== memory.category) await updateIndex(root, category);
			return { id: basename(fileName, ".md"), category, content, createdAt, path: `${category}/${fileName}`, markdown: nextMarkdown } satisfies UserMemory;
		},
		async delete(id: string) {
			const memory = await this.get(id);
			if (!memory) return false;
			await rm(join(root, memory.path));
			await updateIndex(root, memory.category);
			return true;
		},
		async clear() {
			for (const category of await categoryDirectories(root)) await rm(join(root, category), { recursive: true, force: true });
			proposals = [];
			await rm(pendingPath, { force: true });
		},
		async summary() {
			const categories = new Set(await categoryDirectories(root));
			const summaries = await Promise.all(["preferences", "about-user"].filter((category) => categories.has(category)).map(async (category) =>
				(await readFile(join(root, category, "index.md"), "utf8")).trim()));
			return summaries.length === 0 ? "No confirmed user preferences or personal traits are stored." : `User preferences and traits\n${summaries.join("\n")}`.slice(0, 2_000);
		},
		async indexes() {
			const categories = await categoryDirectories(root);
			return Promise.all(categories.map(async (category) => ({ category, content: await readFile(join(root, category, "index.md"), "utf8") })));
		},
		categories: async () => categoryDirectories(root),
		async readIndex(category: string) {
			if (!(await categoryDirectories(root)).includes(category)) return undefined;
			return readFile(join(root, category, "index.md"), "utf8");
		},
		async exportFiles() {
			const files: { readonly path: string; readonly content: string }[] = [];
			for (const category of await categoryDirectories(root)) {
				for (const name of (await readdir(join(root, category))).sort()) {
					if (!name.endsWith(".md")) continue;
					files.push({ path: `${category}/${name}`, content: await readFile(join(root, category, name), "utf8") });
				}
			}
			return files;
		},
		async read(id: string) {
			const memory = await this.get(id);
			return memory?.content;
		},
	};
}

async function writeMemory(root: string, category: string, content: string, createdAt: string): Promise<UserMemory> {
	validateMemory(category, content, createdAt);
	const directory = join(root, category);
	await mkdir(directory, { recursive: true });
	const baseName = safeSlug(content).slice(0, 64) || "memory";
	const name = await availableFileName(directory, baseName);
	const markdown = formatMarkdown(basename(name, ".md"), createdAt, content);
	await writeFile(join(directory, name), markdown, { encoding: "utf8", flag: "wx" });
	await updateIndex(root, category);
	return { id: basename(name, ".md"), category, content, createdAt, path: `${category}/${name}`, markdown };
}

async function listMemories(root: string): Promise<readonly UserMemory[]> {
	const result: UserMemory[] = [];
	for (const category of await categoryDirectories(root)) {
		for (const name of (await readdir(join(root, category))).filter((item) => item.endsWith(".md") && item !== "index.md")) {
			const path = join(root, category, name);
			const [markdown, metadata] = await Promise.all([readFile(path, "utf8"), stat(path)]);
			const parsed = parseMarkdown(markdown);
			const createdAt = parsed.createdAt ?? (metadata.birthtimeMs > 0 ? metadata.birthtime : metadata.mtime).toISOString();
			result.push({ id: basename(name, ".md"), category, content: parsed.content, createdAt, path: `${category}/${name}`, markdown });
		}
	}
	return result.sort((left, right) => left.category.localeCompare(right.category) || left.id.localeCompare(right.id));
}

async function updateIndex(root: string, category: string): Promise<void> {
	const directory = join(root, category);
	const entries = (await readdir(directory)).filter((name) => name.endsWith(".md") && name !== "index.md").sort();
	if (entries.length === 0) {
		await rm(directory, { recursive: true, force: true });
		return;
	}
	const lines = await Promise.all(entries.map(async (name) => {
		const { content } = parseMarkdown(await readFile(join(directory, name), "utf8"));
		const excerpt = (content.replaceAll("\n", " ").split(/(?<=[.!?。！？])\s/u)[0] ?? "").slice(0, 120);
		return `- [${name}](./${name}) — ${excerpt}`;
	}));
	await writeFile(join(directory, "index.md"), `# ${category}\n\n${lines.join("\n")}\n`, "utf8");
}

async function categoryDirectories(root: string): Promise<readonly string[]> {
	return (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

function parseMarkdown(markdown: string): ParsedMarkdown {
	const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
	const createdAtText = frontmatter ? /^createdAt:\s*(.+)\s*$/mu.exec(frontmatter[1]!)?.[1]?.trim() : undefined;
	const createdAt = createdAtText && Number.isFinite(Date.parse(createdAtText)) ? new Date(createdAtText).toISOString() : undefined;
	const body = frontmatter ? markdown.slice(frontmatter[0].length) : markdown;
	const content = body.trimStart().replace(/^#[^\n]*\n\s*/u, "").trim();
	return { content, ...(createdAt ? { createdAt } : {}) };
}

function updateMarkdownDate(markdown: string, createdAt: string): string {
	const normalizedDate = new Date(createdAt).toISOString();
	const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
	if (!frontmatter) return `---\ncreatedAt: ${normalizedDate}\n---\n\n${markdown.trim()}\n`;
	const metadata = frontmatter[1]!.replace(/^createdAt:\s*.+\s*$/mu, "").trim();
	return `---\n${metadata ? `${metadata}\n` : ""}createdAt: ${normalizedDate}\n---${markdown.slice(frontmatter[0].length)}`;
}

function formatMarkdown(id: string, createdAt: string, content: string): string {
	return `---\ncreatedAt: ${new Date(createdAt).toISOString()}\n---\n\n# ${id}\n\n${content.trim()}\n`;
}

function validateMemory(category: string, content: string, createdAt: string): void {
	if (!category || !content.trim() || !Number.isFinite(Date.parse(createdAt))) throw new Error("Memories require a valid category, date, and non-empty content.");
}

async function availableFileName(directory: string, baseName: string, currentPath?: string): Promise<string> {
	let name = `${baseName}.md`;
	let suffix = 2;
	while (name === "index.md" || join(directory, name) !== currentPath && await fileExists(join(directory, name))) name = `${baseName}-${suffix++}.md`;
	return name;
}

async function readProposals(path: string): Promise<StoredProposal[]> {
	try {
		const value: unknown = JSON.parse(await readFile(path, "utf8"));
		if (!Array.isArray(value) || !value.every(isStoredProposal)) throw new Error("The memory proposal queue is invalid.");
		return value;
	} catch (error) {
		if (isMissingFile(error)) return [];
		throw error;
	}
}

function isStoredProposal(value: unknown): value is StoredProposal {
	if (!isRecord(value) || typeof value.id !== "string" || typeof value.category !== "string" || typeof value.content !== "string" ||
		typeof value.source !== "string" || typeof value.createdAt !== "string" ||
		(value.existingContent !== undefined && typeof value.existingContent !== "string")) return false;
	if (value.change === undefined) return true;
	return isRecord(value.change) && typeof value.change.memoryId === "string" &&
		(value.change.replacement === undefined || typeof value.change.replacement === "string");
}

async function persistProposals(path: string, proposals: readonly StoredProposal[]): Promise<void> {
	const temporaryPath = `${path}.${randomUUID()}.tmp`;
	await writeFile(temporaryPath, `${JSON.stringify(proposals, null, 2)}\n`, "utf8");
	await rename(temporaryPath, path);
}

async function fileExists(path: string): Promise<boolean> {
	try {
		await readFile(path);
		return true;
	} catch (error) {
		if (isMissingFile(error)) return false;
		throw error;
	}
}

function safeSlug(value: string): string {
	return value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9\p{L}]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 72);
}

function isMissingFile(error: unknown): boolean {
	return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
