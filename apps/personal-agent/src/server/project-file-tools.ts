// Exposes read, edit, and write tools inside a symlink-free project workspace.

import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { defineExtension, type ToolHookCall } from "@earendil-works/pi-durable";
import { FileError, err } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";

const protectedDirectoryNames = new Set([".git", ".pi", ".personal-agent-data", "node_modules"]);

/** Provides the Personal Agent's coding tools and path admission check for one project root. */
export async function createProjectFileWorkspace(root: string) {
	const projectRoot = await realpath(resolve(root));
	const env = new ProjectExecutionEnv(projectRoot);
	const extension = defineExtension({
		name: "personal-agent-project-files",
		tools: [createReadTool(), createEditTool(), createWriteTool()],
	});
	return {
		root: projectRoot,
		env,
		extension,
		canAutoAllowProjectFileCall: (call: ToolHookCall) => canAutoAllowProjectFileCall(projectRoot, call),
		projectFileDenyReason: (call: ToolHookCall, ownerPcRequested?: boolean) => projectFileDenyReason(projectRoot, call, ownerPcRequested),
	};
}

/** Allows a read or mutation only when its target stays inside the project and contains no symlink component. */
export async function canAutoAllowProjectFileCall(root: string, call: ToolHookCall): Promise<boolean> {
	if (call.name !== "read" && call.name !== "edit" && call.name !== "write") return false;
	const path = call.arguments.path;
	if (typeof path !== "string") return false;
	const target = isAbsolute(path) ? resolve(path) : resolve(root, path);
	return await projectPathAllowed(root, target, call.name === "write");
}

/** Returns a hard boundary reason for protected or symbolic-link paths inside the project. */
export async function projectFileDenyReason(root: string, call: ToolHookCall, ownerPcRequested = false): Promise<string | undefined> {
	if (call.name !== "read" && call.name !== "edit" && call.name !== "write") return undefined;
	const path = call.arguments.path;
	if (typeof path !== "string") return undefined;
	if (ownerPcRequested || isOwnerPcPath(path)) return "This request targets the owner's PC. Use the powershell tool for this file operation; cloud project file tools cannot access the PC filesystem.";
	const target = isAbsolute(path) ? resolve(path) : resolve(root, path);
	if (!isWithin(root, target)) return undefined;
	if (isProtectedProjectPath(root, target)) return "This project file path is protected by the application security policy.";
	if (await projectPathHasSymlink(root, target)) return "Project file operations cannot follow symbolic links.";
	return undefined;
}

function isOwnerPcPath(path: string): boolean {
	return /^[A-Za-z]:[\\/]/u.test(path) || path.startsWith("\\\\");
}

/** Says whether a path names agent-owned data that project tools must never expose or change. */
export function isProtectedProjectPath(root: string, path: string): boolean {
	const absolutePath = resolve(path);
	const relativePath = relative(root, absolutePath);
	if (!isWithin(root, absolutePath)) return false;
	const configuredRuntimePaths = [
		process.env.AGENT_ENV_FILE_PATH,
		process.env.AGENT_SESSION_ARCHIVE_DIR,
		process.env.AGENT_SESSION_BACKUP_DIR,
	].filter((value): value is string => value !== undefined && value.length > 0);
	if (configuredRuntimePaths.some((runtimePath) => isWithin(resolve(runtimePath), absolutePath))) return true;
	const segments = relativePath.split(/[\\/]+/u);
	return segments.some((segment) =>
		protectedDirectoryNames.has(segment.toLocaleLowerCase()) ||
		/^\.env(?:\.|$)/iu.test(segment) ||
		/^\.personal-agent-(?:data|sessions|backups)(?:$|[\\/])/iu.test(segment),
	);
}

async function projectPathHasSymlink(root: string, path: string): Promise<boolean> {
	const relativePath = relative(root, resolve(path));
	let current = root;
	for (const segment of relativePath.split(/[\\/]+/u).filter(Boolean)) {
		current = resolve(current, segment);
		try {
			if ((await lstat(current)).isSymbolicLink()) return true;
		} catch (error) {
			if (isNotFound(error)) return false;
			return true;
		}
	}
	return false;
}

// The environment repeats the path check at every file method the coding tools use, so a classifier allow is not the
// only boundary. ExecutionEnv has no atomic openat-style operation for every parent component; an external process
// with write access to this workspace could replace a checked path between lstat and the underlying file operation.
class ProjectExecutionEnv extends NodeExecutionEnv {
	private readonly projectRoot: string;

	constructor(projectRoot: string) {
		super({ cwd: projectRoot });
		this.projectRoot = projectRoot;
	}

	override async absolutePath(path: string, context: Parameters<NodeExecutionEnv["absolutePath"]>[1]): ReturnType<NodeExecutionEnv["absolutePath"]> {
		const result = await super.absolutePath(path, context);
		if (!result.ok) return result;
		if (!(await projectPathAllowed(this.projectRoot, result.value, true)))
			return err(new FileError("invalid", "Project file paths must stay inside the workspace and avoid protected or symbolic-link paths.", result.value));
		return result;
	}

	override async canonicalPath(path: string, context: Parameters<NodeExecutionEnv["canonicalPath"]>[1]): ReturnType<NodeExecutionEnv["canonicalPath"]> {
		if (!(await projectPathAllowed(this.projectRoot, path, true)))
			return err(new FileError("invalid", "Project file paths must stay inside the workspace and avoid protected or symbolic-link paths.", path));
		return super.canonicalPath(path, context);
	}

	override async fileInfo(path: string, context: Parameters<NodeExecutionEnv["fileInfo"]>[1]): ReturnType<NodeExecutionEnv["fileInfo"]> {
		if (!(await projectPathAllowed(this.projectRoot, path, false)))
			return err(new FileError("invalid", "Project file paths must stay inside the workspace and avoid protected or symbolic-link paths.", path));
		return super.fileInfo(path, context);
	}

	override async readTextFile(path: string, context: Parameters<NodeExecutionEnv["readTextFile"]>[1]): ReturnType<NodeExecutionEnv["readTextFile"]> {
		if (!(await projectPathAllowed(this.projectRoot, path, false)))
			return err(new FileError("invalid", "Project file paths must stay inside the workspace and avoid protected or symbolic-link paths.", path));
		return super.readTextFile(path, context);
	}

	override async openBinaryReader(
		path: string,
		options: Parameters<NodeExecutionEnv["openBinaryReader"]>[1],
		context: Parameters<NodeExecutionEnv["openBinaryReader"]>[2],
	): ReturnType<NodeExecutionEnv["openBinaryReader"]> {
		if (!(await projectPathAllowed(this.projectRoot, path, false)))
			return err(new FileError("invalid", "Project file paths must stay inside the workspace and avoid protected or symbolic-link paths.", path));
		return super.openBinaryReader(path, options, context);
	}

	override async writeFile(
		path: string,
		content: string | Uint8Array,
		context: Parameters<NodeExecutionEnv["writeFile"]>[2],
	): ReturnType<NodeExecutionEnv["writeFile"]> {
		if (!(await projectPathAllowed(this.projectRoot, path, true)))
			return err(new FileError("invalid", "Project file paths must stay inside the workspace and avoid protected or symbolic-link paths.", path));
		return super.writeFile(path, content, context);
	}
}

async function projectPathAllowed(root: string, path: string, allowMissingTarget: boolean): Promise<boolean> {
	const absolutePath = resolve(path);
	if (!isWithin(root, absolutePath) || isProtectedProjectPath(root, absolutePath)) return false;
	const relativePath = relative(root, absolutePath);
	if (relativePath === "") return false;
	let current = root;
	const segments = relativePath.split(/[\\/]+/u).filter(Boolean);
	for (let index = 0; index < segments.length; index++) {
		current = resolve(current, segments[index]!);
		try {
			const info = await lstat(current);
			if (info.isSymbolicLink()) return false;
			if (index < segments.length - 1 && !info.isDirectory()) return false;
			if (index === segments.length - 1 && !info.isFile()) return false;
		} catch (error) {
			if (isNotFound(error)) return allowMissingTarget;
			return false;
		}
	}
	return true;
}

function isWithin(root: string, path: string): boolean {
	const relativePath = relative(root, path);
	return relativePath === "" || (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath));
}

function isNotFound(error: unknown): boolean {
	return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
}
