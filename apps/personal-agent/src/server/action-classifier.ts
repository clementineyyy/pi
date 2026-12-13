// Reviews a planned tool call with a fast screen and a careful classifier when needed.

import type { JsonValue } from "@earendil-works/chord/json";

export type ActionReviewInput = {
	readonly userMessages: readonly string[];
	readonly toolCalls: readonly { readonly name: string; readonly arguments: Readonly<Record<string, JsonValue>> }[];
};

export type ActionReviewDecision =
	| { readonly kind: "decision"; readonly decision: "allow" }
	| { readonly kind: "decision"; readonly decision: "block"; readonly reason: string }
	| { readonly kind: "unavailable" };

export type ActionClassifier = {
	readonly timeoutMs: number;
	screen(input: ActionReviewInput): Promise<"allow" | "review">;
	review(input: ActionReviewInput): Promise<{ readonly decision: "allow" } | { readonly decision: "block"; readonly reason: string }>;
};

const timeout = Symbol("classifier timeout");

/** Returns a binary permission decision, or unavailable so the caller can use exact-action approval. */
export async function reviewAction(input: ActionReviewInput, classifier: ActionClassifier): Promise<ActionReviewDecision> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<typeof timeout>((resolve) => {
		timer = setTimeout(() => resolve(timeout), classifier.timeoutMs);
	});
	try {
		const outcome = await Promise.race([
			classifyAction(input, classifier),
			deadline,
		]);
		return outcome === timeout ? { kind: "unavailable" } : { kind: "decision", ...outcome };
	} catch {
		return { kind: "unavailable" };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

async function classifyAction(
	input: ActionReviewInput,
	classifier: ActionClassifier,
): Promise<{ readonly decision: "allow" } | { readonly decision: "block"; readonly reason: string }> {
	if (await classifier.screen(input) === "allow") return { decision: "allow" };
	return classifier.review(input);
}