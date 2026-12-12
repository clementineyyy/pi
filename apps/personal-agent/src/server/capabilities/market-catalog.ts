// Loads maintainer-selected GitHub capability markets without hiding source-specific errors.

export type CapabilityMarketPackage = {
	readonly name: string;
	readonly description: string;
	readonly repositoryUrl: string;
	readonly signature?: string;
	readonly marketReview?: string;
};

export type CapabilityMarket = {
	readonly id: string;
	readonly name: string;
	readonly sourceUrl: string;
	readonly packages: readonly CapabilityMarketPackage[];
};

export type CapabilityMarketError = {
	readonly source: string;
	readonly error: string;
};

export type CapabilityMarketCatalog = {
	readonly markets: readonly CapabilityMarket[];
	readonly errors: readonly CapabilityMarketError[];
};

type GitHubRepository = {
	readonly owner: string;
	readonly name: string;
};

type MarketSource = {
	readonly original: string;
	readonly id: string;
	readonly marketJsonUrl?: string;
	readonly repository?: GitHubRepository;
};

const MAXIMUM_MARKET_JSON_BYTES = 512 * 1024;

/** Loads each configured GitHub market independently so an unavailable source does not hide other markets. */
export async function loadCapabilityMarkets(
	configuration: string | undefined,
	fetcher: typeof fetch = fetch,
): Promise<CapabilityMarketCatalog> {
	if (!configuration?.trim()) return { markets: [], errors: [] };
	let configured: unknown;
	try {
		configured = JSON.parse(configuration);
	} catch {
		return { markets: [], errors: [{ source: "AGENT_CAPABILITY_MARKETS", error: "Market configuration must be a JSON array of GitHub URLs." }] };
	}
	if (!Array.isArray(configured))
		return { markets: [], errors: [{ source: "AGENT_CAPABILITY_MARKETS", error: "Market configuration must be a JSON array of GitHub URLs." }] };

	const sources: MarketSource[] = [];
	const errors: CapabilityMarketError[] = [];
	for (let index = 0; index < configured.length; index++) {
		const value: unknown = configured[index];
		if (typeof value !== "string" || value.trim().length === 0) {
			errors.push({ source: `AGENT_CAPABILITY_MARKETS[${index}]`, error: "Market source must be a non-empty GitHub URL." });
			continue;
		}
		const source = parseMarketSource(value.trim());
		if (source.ok) sources.push(source.source);
		else errors.push({ source: value.trim(), error: source.error });
	}

	const loaded = await Promise.all(sources.map(async (source) => {
		try {
			const market = await loadMarket(source, fetcher);
			return { kind: "market" as const, market };
		} catch (error) {
			return { kind: "error" as const, error: { source: source.original, error: error instanceof Error ? error.message : "Could not load this market." } };
		}
	}));
	const markets: CapabilityMarket[] = [];
	for (const result of loaded) {
		if (result.kind === "market") markets.push(result.market);
		else errors.push(result.error);
	}
	return { markets, errors };
}

async function loadMarket(source: MarketSource, fetcher: typeof fetch): Promise<CapabilityMarket> {
	const marketJsonUrl = source.marketJsonUrl ?? await marketJsonUrlFromRepository(source.repository!, fetcher);
	const response = await fetcher(marketJsonUrl, { headers: { Accept: "application/json", "User-Agent": "pi-personal-agent" } });
	if (!response.ok) throw new Error(`Market request failed with HTTP ${response.status}.`);
	const contents = await readLimitedText(response);
	let value: unknown;
	try {
		value = JSON.parse(contents);
	} catch {
		throw new Error("Market file is not valid JSON.");
	}
	if (!isRecord(value) || value.schemaVersion !== 1 || !isNonEmptyString(value.name) || !Array.isArray(value.packages))
		throw new Error("Market file must contain schemaVersion 1, a name, and a packages array.");
	const packages: CapabilityMarketPackage[] = [];
	const seenRepositories = new Set<string>();
	for (const entry of value.packages) {
		if (!isRecord(entry) || !isNonEmptyString(entry.name) || !isNonEmptyString(entry.description) || typeof entry.repositoryUrl !== "string" ||
			(entry.signature !== undefined && !isMarketMetadata(entry.signature)) ||
			(entry.marketReview !== undefined && !isMarketMetadata(entry.marketReview)))
			throw new Error("Every market package must have a name, description, and GitHub repository URL.");
		const repository = parseRepositoryUrl(entry.repositoryUrl);
		if (!repository.ok) throw new Error(`Market package ${entry.name.trim()}: ${repository.error}`);
		const key = `${repository.repository.owner}/${repository.repository.name}`.toLocaleLowerCase("en-US");
		if (seenRepositories.has(key)) continue;
		seenRepositories.add(key);
		packages.push({
			name: entry.name.trim(),
			description: entry.description.trim(),
			repositoryUrl: `https://github.com/${repository.repository.owner}/${repository.repository.name}`,
			...(typeof entry.signature === "string" ? { signature: entry.signature.trim() } : {}),
			...(typeof entry.marketReview === "string" ? { marketReview: entry.marketReview.trim() } : {}),
		});
	}
	return { id: source.id, name: value.name.trim(), sourceUrl: source.original, packages };
}

async function marketJsonUrlFromRepository(repository: GitHubRepository, fetcher: typeof fetch): Promise<string> {
	const apiUrl = `https://api.github.com/repos/${repository.owner}/${repository.name}`;
	const response = await fetcher(apiUrl, { headers: { Accept: "application/vnd.github+json", "User-Agent": "pi-personal-agent" } });
	if (!response.ok) throw new Error(`GitHub repository lookup failed with HTTP ${response.status}.`);
	let value: unknown;
	try {
		value = await response.json();
	} catch {
		throw new Error("GitHub returned invalid repository metadata.");
	}
	if (!isRecord(value) || !isNonEmptyString(value.default_branch))
		throw new Error("GitHub repository metadata does not include a default branch.");
	const branchParts = value.default_branch.split("/");
	if (branchParts.some((part) => part.length === 0 || part === "." || part === ".."))
		throw new Error("GitHub repository metadata contains an invalid default branch.");
	return `https://raw.githubusercontent.com/${repository.owner}/${repository.name}/${branchParts.map(encodeURIComponent).join("/")}/market.json`;
}

async function readLimitedText(response: Response): Promise<string> {
	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > MAXIMUM_MARKET_JSON_BYTES)
		throw new Error("Market file exceeds the 512 KiB limit.");
	if (!response.body) throw new Error("Market response has no body.");
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		totalBytes += chunk.value.byteLength;
		if (totalBytes > MAXIMUM_MARKET_JSON_BYTES) {
			await reader.cancel();
			throw new Error("Market file exceeds the 512 KiB limit.");
		}
		chunks.push(chunk.value);
	}
	const contents = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		contents.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(contents);
}

function parseMarketSource(value: string): { readonly ok: true; readonly source: MarketSource } | { readonly ok: false; readonly error: string } {
	const url = parseHttpsUrl(value);
	if (!url) return { ok: false, error: "Market source must be a GitHub HTTPS URL without credentials, query, or fragment." };
	if (url.hostname === "raw.githubusercontent.com") {
		if (!/^\/[^/]+\/[^/]+\/.+\/market\.json$/u.test(url.pathname))
			return { ok: false, error: "Raw market URL must point to a repository market.json file." };
		return { ok: true, source: { original: value, id: value, marketJsonUrl: url.href } };
	}
	const repository = parseRepositoryUrl(value);
	return repository.ok
		? { ok: true, source: { original: value, id: `https://github.com/${repository.repository.owner}/${repository.repository.name}`, repository: repository.repository } }
		: { ok: false, error: repository.error };
}

function parseRepositoryUrl(value: string): { readonly ok: true; readonly repository: GitHubRepository } | { readonly ok: false; readonly error: string } {
	const url = parseHttpsUrl(value);
	if (!url || url.hostname !== "github.com")
		return { ok: false, error: "Repository URL must use https://github.com/{owner}/{repository}." };
	const parts = url.pathname.split("/").filter(Boolean);
	if (parts.length !== 2 || parts.some((part) => part === "." || part === ".."))
		return { ok: false, error: "Repository URL must point to one GitHub repository." };
	const name = parts[1]!.replace(/\.git$/u, "");
	if (name.length === 0) return { ok: false, error: "Repository URL must include a repository name." };
	return { ok: true, repository: { owner: parts[0]!, name } };
}

function parseHttpsUrl(value: string): URL | undefined {
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port) return undefined;
		return url;
	} catch {
		return undefined;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isMarketMetadata(value: unknown): value is string {
	return isNonEmptyString(value) && value.length <= 2_048;
}
