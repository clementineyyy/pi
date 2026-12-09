// Renders installed package metadata within the agent prompt budget.

export type CapabilityCatalogPackage = {
	readonly id: string;
	readonly name: string;
	readonly purpose: string;
	readonly inputFormat: string;
	readonly builtIn: boolean;
};

export type CapabilityCatalogTruncationRecord = {
	readonly type: "capability-catalog.truncated";
	readonly contextWindowTokens: number;
	readonly budgetTokens: number;
	readonly originalEstimatedTokens: number;
	readonly includedEstimatedTokens: number;
	readonly shortenedPackageIds: readonly string[];
	readonly namesOnlyPackageIds: readonly string[];
};

export type CapabilityCatalogPrompt = {
	readonly prompt: string;
	readonly truncationRecord?: CapabilityCatalogTruncationRecord;
};

const DESCRIPTION_LIMIT = 250;
const CHARS_PER_TOKEN = 4;

/** Renders installed package metadata and reports any prompt-budget truncation for durable logging. */
export function buildCapabilityCatalogPrompt(
	packages: readonly CapabilityCatalogPackage[],
	contextWindowTokens: number,
): CapabilityCatalogPrompt {
	const budgetTokens = Math.ceil(contextWindowTokens * 0.01);
	const budgetCharacters = budgetTokens * CHARS_PER_TOKEN;
	const descriptions = packages.map((item) => item.builtIn ? item.purpose : item.purpose.slice(0, DESCRIPTION_LIMIT));
	const shortenedPackageIds = new Set<string>();
	for (let index = 0; index < packages.length; index++) {
		if (descriptions[index] !== packages[index]!.purpose) shortenedPackageIds.add(packages[index]!.id);
	}
	const originalEstimatedTokens = estimateTokens(renderCatalog(packages, packages.map((item) => item.purpose)));
	let prompt = renderCatalog(packages, descriptions);
	if (prompt.length > budgetCharacters) {
		const fixedLength = renderCatalog(packages, packages.map((item) => item.builtIn ? item.purpose : "")).length;
		const availableDescriptionCharacters = Math.max(0, budgetCharacters - fixedLength);
		const thirdPartyIndexes = packages.flatMap((item, index) => item.builtIn ? [] : [index]);
		const currentDescriptionLength = thirdPartyIndexes.reduce((total, index) => total + descriptions[index]!.length, 0);
		if (currentDescriptionLength > availableDescriptionCharacters) {
			for (const index of thirdPartyIndexes) {
				const current = descriptions[index]!;
				const retainedLength = currentDescriptionLength === 0
					? 0
					: Math.floor((current.length * availableDescriptionCharacters) / currentDescriptionLength);
				if (retainedLength !== current.length) shortenedPackageIds.add(packages[index]!.id);
				descriptions[index] = current.slice(0, retainedLength);
			}
		}
		prompt = renderCatalog(packages, descriptions);
		if (prompt.length > budgetCharacters) {
			for (const index of thirdPartyIndexes) {
				if (descriptions[index]!.length > 0) shortenedPackageIds.add(packages[index]!.id);
				descriptions[index] = "";
			}
			prompt = renderCatalog(packages, descriptions);
		}
	}
	if (shortenedPackageIds.size === 0 && prompt.length <= budgetCharacters) return { prompt };
	const namesOnlyPackageIds = packages.flatMap((item, index) => !item.builtIn && descriptions[index] === "" ? [item.id] : []);
	return {
		prompt,
		truncationRecord: {
			type: "capability-catalog.truncated",
			contextWindowTokens,
			budgetTokens,
			originalEstimatedTokens,
			includedEstimatedTokens: estimateTokens(prompt),
			shortenedPackageIds: [...shortenedPackageIds],
			namesOnlyPackageIds,
		},
	};
}

function renderCatalog(packages: readonly CapabilityCatalogPackage[], descriptions: readonly string[]): string {
	if (packages.length === 0) return "Installed capability packages: none.";
	return [
		"Installed capability packages:",
		...packages.map((item, index) => {
			const purpose = descriptions[index];
			return `- ${item.name} (${item.id})${purpose ? `: ${purpose}` : ""}; input format: ${item.inputFormat}`;
		}),
	].join("\n");
}

function estimateTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN);
}
