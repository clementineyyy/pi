// Fetches a public GitHub package repository at an immutable commit revision.

const MAXIMUM_PACKAGE_ARCHIVE_BYTES = 16 * 1024 * 1024;

export type GitHubPackageSource = {
	readonly repositoryUrl: string;
	readonly commit: string;
	readonly archive: Uint8Array;
};

export type GitHubPackageRevision = {
	readonly repositoryUrl: string;
	readonly commit: string;
};

type GitHubRepository = {
	readonly owner: string;
	readonly name: string;
};

/** Downloads a public repository ZIP after resolving its default branch to an immutable commit SHA. */
export async function fetchGitHubCapabilityPackage(
	input: string,
	fetcher: typeof fetch = fetch,
): Promise<GitHubPackageSource> {
	const revision = await resolveGitHubCapabilityPackageRevision(input, fetcher);
	const archive = await fetchGitHubCapabilityPackageArchive(revision, fetcher);
	return { ...revision, archive };
}

/** Resolves a GitHub package repository's default branch to an immutable commit SHA. */
export async function resolveGitHubCapabilityPackageRevision(
	input: string,
	fetcher: typeof fetch = fetch,
): Promise<GitHubPackageRevision> {
	const repository = parseRepositoryUrl(input);
	const origin = `https://api.github.com/repos/${repository.owner}/${repository.name}`;
	const repositoryResponse = await fetcher(`${origin}`, requestOptions());
	if (!repositoryResponse.ok) throw new Error(`GitHub repository lookup failed with HTTP ${repositoryResponse.status}.`);
	const repositoryData: unknown = await readJson(repositoryResponse);
	if (!isRecord(repositoryData) || typeof repositoryData.default_branch !== "string" || repositoryData.default_branch.trim() === "")
		throw new Error("GitHub repository metadata does not include a default branch.");
	const branch = repositoryData.default_branch;
	const commitResponse = await fetcher(`${origin}/commits/${encodeURIComponent(branch)}`, requestOptions());
	if (!commitResponse.ok) throw new Error(`GitHub commit lookup failed with HTTP ${commitResponse.status}.`);
	const commitData: unknown = await readJson(commitResponse);
	if (!isRecord(commitData) || !isRecord(commitData.commit) || !isRecord(commitData.commit.tree) || typeof commitData.sha !== "string" || !/^[0-9a-f]{40}$/iu.test(commitData.sha))
		throw new Error("GitHub did not return an immutable commit SHA.");
	const commit = commitData.sha;
	return { repositoryUrl: `https://github.com/${repository.owner}/${repository.name}`, commit };
}

/** Downloads a previously resolved immutable GitHub package revision. */
export async function fetchGitHubCapabilityPackageArchive(
	revision: GitHubPackageRevision,
	fetcher: typeof fetch = fetch,
): Promise<Uint8Array> {
	if (!/^[0-9a-f]{40}$/iu.test(revision.commit)) throw new Error("GitHub package revision must be an immutable commit SHA.");
	const repository = parseRepositoryUrl(revision.repositoryUrl);
	const origin = `https://api.github.com/repos/${repository.owner}/${repository.name}`;
	const archiveResponse = await fetcher(`${origin}/zipball/${revision.commit}`, { ...requestOptions(), redirect: "follow" });
	if (!archiveResponse.ok) throw new Error(`GitHub package download failed with HTTP ${archiveResponse.status}.`);
	if (archiveResponse.url) {
		const finalUrl = new URL(archiveResponse.url);
		if (finalUrl.protocol !== "https:" || !["github.com", "codeload.github.com"].includes(finalUrl.hostname))
			throw new Error("GitHub package download redirected outside GitHub.");
	}
	const archive = await readLimitedBytes(archiveResponse);
	return archive;
}

function parseRepositoryUrl(value: string): GitHubRepository {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error("Enter a valid GitHub repository URL.");
	}
	if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port || url.username || url.password || url.search || url.hash)
		throw new Error("Package repository must be an HTTPS github.com URL without credentials, query, or fragment.");
	const path = url.pathname.split("/").filter(Boolean);
	if (path.length !== 2 || !path[0] || !path[1]) throw new Error("Package URL must point to a GitHub repository root.");
	const repositoryName = path[1]!.replace(/\.git$/iu, "");
	if (!/^[A-Za-z0-9_.-]+$/u.test(path[0]!) || !/^[A-Za-z0-9_.-]+$/u.test(repositoryName))
		throw new Error("GitHub repository URL contains an invalid owner or repository name.");
	return { owner: path[0]!, name: repositoryName };
}

function requestOptions(): RequestInit {
	return {
		headers: { Accept: "application/vnd.github+json", "User-Agent": "pi-personal-agent" },
		signal: AbortSignal.timeout(20_000),
		redirect: "error",
	};
}

async function readJson(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		throw new Error("GitHub returned invalid JSON.");
	}
}

async function readLimitedBytes(response: Response): Promise<Uint8Array> {
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > MAXIMUM_PACKAGE_ARCHIVE_BYTES)
		throw new Error("GitHub package archive exceeds the 16 MiB compressed size limit.");
	if (!response.body) throw new Error("GitHub package download has no response body.");
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const part = await reader.read();
			if (part.done) break;
			totalBytes += part.value.byteLength;
			if (totalBytes > MAXIMUM_PACKAGE_ARCHIVE_BYTES) {
				await reader.cancel();
				throw new Error("GitHub package archive exceeds the 16 MiB compressed size limit.");
			}
			chunks.push(part.value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
