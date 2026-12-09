// Resolves an approved capability package's exact-version dependency graph.

import type { CapabilityPackageManifest, CapabilityReference } from "./manifest.ts";

export type InstallationPlan =
	| { readonly ok: true; readonly packages: readonly CapabilityPackageManifest[] }
	| { readonly ok: false; readonly error: string };

type ProviderResolution =
	| { readonly ok: true; readonly packageManifest: CapabilityPackageManifest }
	| { readonly ok: false; readonly error: string };

/** Plans dependencies before installation, reusing installed providers and rejecting ambiguous versions. */
export function resolveInstallationPlan(
	target: CapabilityPackageManifest,
	available: readonly CapabilityPackageManifest[],
	installed: readonly CapabilityPackageManifest[],
): InstallationPlan {
	const installedById = new Map<string, CapabilityPackageManifest>();
	const packagesToInstall = new Map<string, CapabilityPackageManifest>();
	const visiting = new Set<string>();
	const visited = new Set<string>();
	const allAvailable = [target, ...available];

	for (const packageManifest of installed) {
		if (installedById.has(packageManifest.id))
			return conflict(`Package ${packageManifest.id} is installed more than once.`);
		installedById.set(packageManifest.id, packageManifest);
	}

	const failure = visit(target);
	return failure ? failure : { ok: true, packages: [...packagesToInstall.values()] };

	function visit(packageManifest: CapabilityPackageManifest): InstallationPlan | undefined {
		const installedPackage = installedById.get(packageManifest.id);
		if (installedPackage) {
			if (installedPackage.version !== packageManifest.version)
				return conflict(`Package ${packageManifest.id} requires ${packageManifest.version}, but ${installedPackage.version} is installed.`);
			return undefined;
		}
		if (visiting.has(packageManifest.id)) return conflict(`Capability dependency cycle reaches package ${packageManifest.id}.`);
		if (visited.has(packageManifest.id)) return undefined;
		visiting.add(packageManifest.id);
		for (const dependency of packageManifest.dependencies) {
			const provider = findProvider(dependency, allAvailable, installed);
			if (!provider.ok) return provider;
			const result = visit(provider.packageManifest);
			if (result) return result;
		}
		visiting.delete(packageManifest.id);
		visited.add(packageManifest.id);
		packagesToInstall.set(packageManifest.id, packageManifest);
		return undefined;
	}
}

/** Counts installed package references to each reusable capability ID. */
export function installedCapabilityReferenceCounts(
	installed: readonly CapabilityPackageManifest[],
): ReadonlyMap<string, number> {
	const counts = new Map<string, number>();
	for (const packageManifest of installed) {
		for (const capability of packageManifest.capabilities) counts.set(capability.id, (counts.get(capability.id) ?? 0) + 1);
		for (const dependency of packageManifest.dependencies) counts.set(dependency.id, (counts.get(dependency.id) ?? 0) + 1);
	}
	return counts;
}

function findProvider(
	reference: CapabilityReference,
	available: readonly CapabilityPackageManifest[],
	installed: readonly CapabilityPackageManifest[],
): ProviderResolution {
	const installedProviders = installed.filter((manifest) => manifest.capabilities.some((capability) => capability.id === reference.id));
	if (installedProviders.length > 0) {
		const provider = installedProviders[0]!;
		if (installedProviders.length > 1)
			return providerConflict(`Capability ${reference.id} is defined by more than one installed package.`);
		const capability = provider.capabilities.find((candidate) => candidate.id === reference.id)!;
		return capability.version === reference.version
			? { ok: true, packageManifest: provider }
			: providerConflict(`Capability ${reference.id} requires ${reference.version}, but ${capability.version} is installed.`);
	}
	const providers = available.filter((manifest) => manifest.capabilities.some((capability) => capability.id === reference.id));
	if (providers.length === 0) return providerConflict(`No package provides required capability ${reference.id}@${reference.version}.`);
	if (providers.length > 1) return providerConflict(`More than one package provides capability ${reference.id}; choose one provider.`);
	const provider = providers[0]!;
	const capability = provider.capabilities.find((candidate) => candidate.id === reference.id)!;
	if (capability.version !== reference.version)
		return providerConflict(`Capability ${reference.id} requires ${reference.version}, but available package ${provider.id} provides ${capability.version}.`);
	return { ok: true, packageManifest: provider };
}

function providerConflict(error: string): ProviderResolution {
	return { ok: false, error };
}

function conflict(error: string): InstallationPlan {
	return { ok: false, error };
}
