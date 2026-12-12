// Defines and validates the serializable pi capability package manifest.

export type CapabilityId = string;
export type PackageId = string;

export type CapabilityReference = {
	readonly id: CapabilityId;
	readonly version: string;
};

export type CapabilityOperation = {
	readonly name: string;
	readonly description: string;
	readonly permission: "allow" | "ask" | "deny";
	readonly adapter?: { readonly kind: "mcp"; readonly serverId: string; readonly toolName: string };
};

export type CapabilityMcpServer = {
	readonly id: string;
	readonly url: string;
};

export type CapabilityInstallStep = {
	readonly kind: "register-skill";
	readonly capabilityId: CapabilityId;
	readonly file: string;
};

export type CapabilityVerificationStep = {
	readonly kind: "mcp-tool";
	readonly serverId: string;
	readonly toolName: string;
};

export type CapabilityDefinition = CapabilityReference & {
	readonly name: string;
	readonly purpose: string;
	readonly inputFormat: string;
	readonly operations: readonly CapabilityOperation[];
	readonly skillFile?: string;
};

export type CapabilityPackageManifest = {
	readonly schemaVersion: 1;
	readonly id: PackageId;
	readonly name: string;
	readonly purpose: string;
	readonly version: string;
	readonly inputFormat: string;
	readonly capabilities: readonly CapabilityDefinition[];
	readonly dependencies: readonly CapabilityReference[];
	readonly mcpServers?: readonly CapabilityMcpServer[];
	readonly skillFile?: string;
	readonly settingsPageFile?: string;
	readonly installSteps?: readonly CapabilityInstallStep[];
	readonly verificationSteps?: readonly CapabilityVerificationStep[];
};

export type ManifestValidation =
	| { readonly ok: true; readonly manifest: CapabilityPackageManifest }
	| { readonly ok: false; readonly error: string };

const STABLE_ID = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/u;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

/** Validates a package manifest read from an untrusted package source. */
export function validateCapabilityPackageManifest(value: unknown): ManifestValidation {
	if (!isRecord(value)) return invalid("Manifest must be an object.");
	if (value.schemaVersion !== 1) return invalid("Manifest schemaVersion must be 1.");
	if (!isStableId(value.id)) return invalid("Package id must be a publisher-namespaced stable id.");
	if (!isNonEmptyString(value.name)) return invalid("Package name must be a non-empty string.");
	if (!isNonEmptyString(value.purpose)) return invalid("Package purpose must be a non-empty string.");
	if (!isExactVersion(value.version)) return invalid("Package version must be an exact numeric version.");
	if (!isNonEmptyString(value.inputFormat)) return invalid("Package inputFormat must be a non-empty string.");
	if (!Array.isArray(value.capabilities) || !value.capabilities.every(isCapabilityDefinition))
		return invalid("Manifest capabilities must contain valid capability definitions.");
	if (!Array.isArray(value.dependencies) || !value.dependencies.every(isCapabilityReference))
		return invalid("Manifest dependencies must contain valid capability references.");
	if (value.mcpServers !== undefined && (!Array.isArray(value.mcpServers) || !value.mcpServers.every(isCapabilityMcpServer)))
		return invalid("Manifest mcpServers must contain valid HTTPS server declarations.");
	const mcpServerIds = new Set((value.mcpServers ?? []).map((server) => server.id));
	if (mcpServerIds.size !== (value.mcpServers ?? []).length) return invalid("Manifest contains duplicate MCP server IDs.");
	const capabilityIds = new Set(value.capabilities.map((capability) => capability.id));
	if (capabilityIds.size !== value.capabilities.length) return invalid("Manifest contains duplicate capability ids.");
	for (const capability of value.capabilities) {
		const operationNames = new Set(capability.operations.map((operation) => operation.name));
		if (operationNames.size !== capability.operations.length)
			return invalid(`Capability ${capability.id} contains duplicate operation names.`);
		for (const operation of capability.operations) {
			if (operation.adapter && !mcpServerIds.has(operation.adapter.serverId))
				return invalid(`Operation ${capability.id}/${operation.name} references an undeclared MCP server.`);
		}
	}
	const dependencyIds = new Set(value.dependencies.map((dependency) => dependency.id));
	if (dependencyIds.size !== value.dependencies.length) return invalid("Manifest contains duplicate dependencies.");
	if (value.dependencies.some((dependency) => capabilityIds.has(dependency.id)))
		return invalid("A package cannot depend on a capability it defines.");
	if (value.skillFile !== undefined && !isSafeRelativeFile(value.skillFile))
		return invalid("skillFile must be a safe package-relative path.");
	if (value.settingsPageFile !== undefined && (!isSafeRelativeFile(value.settingsPageFile) || !/\.html?$/iu.test(value.settingsPageFile)))
		return invalid("settingsPageFile must be a safe package-relative HTML file path.");
	if (value.installSteps !== undefined && (!Array.isArray(value.installSteps) || !value.installSteps.every(isCapabilityInstallStep)))
		return invalid("Manifest installSteps must contain supported declarative steps.");
	if (value.verificationSteps !== undefined && (!Array.isArray(value.verificationSteps) || !value.verificationSteps.every(isCapabilityVerificationStep)))
		return invalid("Manifest verificationSteps must contain supported declarative steps.");
	for (const step of value.installSteps ?? []) {
		const capability = value.capabilities.find((candidate) => candidate.id === step.capabilityId);
		if (!capability || (capability.skillFile !== step.file && value.skillFile !== step.file))
			return invalid(`Install step references undeclared skill file ${step.file} for ${step.capabilityId}.`);
	}
	for (const step of value.verificationSteps ?? []) {
		if (!mcpServerIds.has(step.serverId)) return invalid(`Verification step references undeclared MCP server ${step.serverId}.`);
		if (!value.capabilities.some((capability) => capability.operations.some((operation) =>
			operation.adapter?.serverId === step.serverId && operation.adapter.toolName === step.toolName)))
			return invalid(`Verification step references undeclared MCP tool ${step.toolName} on ${step.serverId}.`);
	}
	return { ok: true, manifest: value as unknown as CapabilityPackageManifest };
}

/** Checks whether an id has a stable publisher/name form. */
export function isStableId(value: unknown): value is string {
	return typeof value === "string" && STABLE_ID.test(value);
}

function isCapabilityDefinition(value: unknown): value is CapabilityDefinition {
	return isRecord(value) && isStableId(value.id) && isExactVersion(value.version) &&
		isNonEmptyString(value.name) && isNonEmptyString(value.purpose) && isNonEmptyString(value.inputFormat) &&
		Array.isArray(value.operations) && value.operations.every(isCapabilityOperation) &&
		(value.skillFile === undefined || isSafeRelativeFile(value.skillFile));
}

function isCapabilityReference(value: unknown): value is CapabilityReference {
	return isRecord(value) && isStableId(value.id) && isExactVersion(value.version);
}

function isCapabilityOperation(value: unknown): value is CapabilityOperation {
	return isRecord(value) && isNonEmptyString(value.name) && isNonEmptyString(value.description) &&
		(value.permission === "allow" || value.permission === "ask" || value.permission === "deny") &&
		(value.adapter === undefined || (isRecord(value.adapter) && value.adapter.kind === "mcp" &&
			isStableId(value.adapter.serverId) && isNonEmptyString(value.adapter.toolName)));
}

function isCapabilityMcpServer(value: unknown): value is CapabilityMcpServer {
	if (!isRecord(value) || !isStableId(value.id) || !isNonEmptyString(value.url)) return false;
	try {
		const url = new URL(value.url);
		return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "";
	} catch {
		return false;
	}
}

function isCapabilityInstallStep(value: unknown): value is CapabilityInstallStep {
	return isRecord(value) && hasOnlyKeys(value, ["kind", "capabilityId", "file"]) &&
		value.kind === "register-skill" && isStableId(value.capabilityId) && isSafeRelativeFile(value.file);
}

function isCapabilityVerificationStep(value: unknown): value is CapabilityVerificationStep {
	return isRecord(value) && hasOnlyKeys(value, ["kind", "serverId", "toolName"]) &&
		value.kind === "mcp-tool" && isStableId(value.serverId) && isNonEmptyString(value.toolName);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key)) && Object.keys(value).length === keys.length;
}

function isExactVersion(value: unknown): value is string {
	return typeof value === "string" && EXACT_VERSION.test(value);
}

function isSafeRelativeFile(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && !value.includes("\\") && !value.includes("\0") &&
		!value.startsWith("/") && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid(error: string): ManifestValidation {
	return { ok: false, error };
}
