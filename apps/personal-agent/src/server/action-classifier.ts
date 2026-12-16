// Reviews a planned tool call with a fast screen and a careful classifier when needed.

import type { JsonValue } from "@earendil-works/chord/json";

export type CapabilityReviewContext = {
	readonly packageName: string;
	readonly packagePurpose: string;
	readonly capabilityName: string;
	readonly capabilityPurpose: string;
	readonly operationName: string;
	readonly operationDescription: string;
	readonly permission: "allow" | "ask" | "deny";
};

export type ActionReviewInput = {
	readonly userMessages: readonly string[];
	readonly toolCalls: readonly { readonly name: string; readonly arguments: Readonly<Record<string, JsonValue>> }[];
	readonly capability?: CapabilityReviewContext;
};

export type ActionReviewDecision =
	| { readonly kind: "decision"; readonly decision: "allow" }
	| { readonly kind: "decision"; readonly decision: "block"; readonly reason: string }
	| { readonly kind: "decision"; readonly decision: "clarification"; readonly question: string }
	| { readonly kind: "invalid"; readonly stage: ClassifierStage; readonly reason: string }
	| { readonly kind: "unavailable" };

export type ClassifierStage = "screen" | "review";

/** Identifies a classifier response that arrived but did not contain a usable decision. */
export class InvalidClassifierOutputError extends Error {
	readonly stage: ClassifierStage;

	constructor(stage: ClassifierStage, message: string) {
		super(message);
		this.name = "InvalidClassifierOutputError";
		this.stage = stage;
	}
}

export type ActionClassifier = {
	readonly timeoutMs: number;
	screen(input: ActionReviewInput): Promise<"allow" | "review">;
	review(input: ActionReviewInput): Promise<{ readonly decision: "allow" } | { readonly decision: "block"; readonly reason: string } | { readonly decision: "clarification"; readonly question: string }>;
};

const timeout = Symbol("classifier timeout");

/** Returns a permission decision, a distinct invalid-output result, or unavailable when review cannot complete. */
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
	} catch (error) {
		if (error instanceof InvalidClassifierOutputError) return { kind: "invalid", stage: error.stage, reason: error.message };
		return { kind: "unavailable" };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

async function classifyAction(
	input: ActionReviewInput,
	classifier: ActionClassifier,
): Promise<{ readonly decision: "allow" } | { readonly decision: "block"; readonly reason: string } | { readonly decision: "clarification"; readonly question: string }> {
	if (await classifier.screen(input) === "allow") return { decision: "allow" };
	return classifier.review(input);
}
