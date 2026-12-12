import assert from "node:assert/strict";
import test from "node:test";
import { loadCapabilityMarkets } from "../src/server/capabilities/market-catalog.ts";

test("loads a GitHub market from its repository default branch and deduplicates package repositories", async () => {
	const requests: string[] = [];
	const catalog = await loadCapabilityMarkets(JSON.stringify(["https://github.com/acme/market"]), async (input) => {
		const url = String(input);
		requests.push(url);
		if (url === "https://api.github.com/repos/acme/market")
			return Response.json({ default_branch: "release/v1" });
		return Response.json({
			schemaVersion: 1,
			name: "Acme capabilities",
			packages: [
				{ name: "Search", description: "Public search.", repositoryUrl: "https://github.com/acme/search", signature: "key-id: acme-2026", marketReview: "Reviewed by Acme on 2026-12-01." },
				{ name: "Search duplicate", description: "Another entry.", repositoryUrl: "https://github.com/ACME/search.git" },
			],
		});
	});

	assert.deepEqual(requests, [
		"https://api.github.com/repos/acme/market",
		"https://raw.githubusercontent.com/acme/market/release/v1/market.json",
	]);
	assert.deepEqual(catalog.errors, []);
	assert.equal(catalog.markets[0]?.name, "Acme capabilities");
	assert.deepEqual(catalog.markets[0]?.packages, [{
		name: "Search",
		description: "Public search.",
		repositoryUrl: "https://github.com/acme/search",
		signature: "key-id: acme-2026",
		marketReview: "Reviewed by Acme on 2026-12-01.",
	}]);
});

test("loads a raw GitHub market URL without repository metadata lookup", async () => {
	const requested: string[] = [];
	const catalog = await loadCapabilityMarkets(JSON.stringify([
		"https://raw.githubusercontent.com/acme/market/main/market.json",
	]), async (input) => {
		requested.push(String(input));
		return Response.json({ schemaVersion: 1, name: "Acme", packages: [] });
	});

	assert.deepEqual(requested, ["https://raw.githubusercontent.com/acme/market/main/market.json"]);
	assert.equal(catalog.markets[0]?.packages.length, 0);
});

test("keeps per-market failures while loading valid markets", async () => {
	const catalog = await loadCapabilityMarkets(JSON.stringify([
		"https://github.com/acme/good-market",
		"https://github.com/acme/down-market",
		"https://invalid.example/market",
	]), async (input) => {
		const url = String(input);
		if (url === "https://api.github.com/repos/acme/good-market") return Response.json({ default_branch: "main" });
		if (url === "https://api.github.com/repos/acme/down-market") return new Response("", { status: 503 });
		return Response.json({ schemaVersion: 1, name: "Good", packages: [] });
	});

	assert.equal(catalog.markets.length, 1);
	assert.equal(catalog.errors.length, 2);
	assert.ok(catalog.errors.some((item) => item.source === "https://github.com/acme/down-market" && /HTTP 503/u.test(item.error)));
	assert.ok(catalog.errors.some((item) => item.source === "https://invalid.example/market"));
});

test("rejects invalid market manifests instead of returning a partial catalog", async () => {
	const catalog = await loadCapabilityMarkets(JSON.stringify([
		"https://raw.githubusercontent.com/acme/market/main/market.json",
	]), async () => Response.json({ schemaVersion: 1, name: "Acme", packages: [{ name: "Broken", description: "Missing repository." }] }));

	assert.deepEqual(catalog.markets, []);
	assert.match(catalog.errors[0]?.error ?? "", /repository URL/u);
});

test("reports malformed configuration and rejects credentials or non-GitHub sources", async () => {
	const malformed = await loadCapabilityMarkets("{");
	assert.match(malformed.errors[0]?.error ?? "", /JSON array/u);
	const invalid = await loadCapabilityMarkets(JSON.stringify([
		"https://user:token@github.com/acme/market",
		"https://github.com/acme/market?ref=main",
	]));
	assert.equal(invalid.markets.length, 0);
	assert.equal(invalid.errors.length, 2);
});
