// Reads bounded capability package ZIP archives into safe package-relative files.

import { inflateRawSync } from "node:zlib";

const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_COUNT = 500;
const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const crcTable = createCrcTable();

/** Reads stored or deflated package files and strips a single GitHub archive root folder. */
export function readCapabilityPackageArchive(archive: Uint8Array): ReadonlyMap<string, Uint8Array> {
	if (archive.byteLength > MAX_ARCHIVE_BYTES) throw new Error("Package archive exceeds the 16 MiB compressed size limit.");
	const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
	const eocdOffset = findEndOfCentralDirectory(bytes);
	const eocd = readEndOfCentralDirectory(bytes, eocdOffset);
	const entries = readCentralDirectory(bytes, eocdOffset, eocd);
	const ranges: { readonly start: number; readonly end: number }[] = [];
	const files = new Map<string, Uint8Array>();
	for (const entry of entries) {
		const file = readFileEntry(bytes, entry, eocd.centralDirectoryOffset);
		ranges.push(file.range);
		if (file.contents === undefined) continue;
		if (file.contents.byteLength > MAX_FILE_BYTES) throw new Error(`Package file ${file.path} exceeds the 8 MiB size limit.`);
		if (files.has(file.path)) throw new Error(`Package archive contains duplicate file path ${file.path}.`);
		files.set(file.path, file.contents);
	}
	assertNonOverlappingRanges(ranges);
	return stripSingleRootFolder(files);
}

type EndOfCentralDirectory = {
	readonly entryCount: number;
	readonly centralDirectorySize: number;
	readonly centralDirectoryOffset: number;
};

type CentralEntry = {
	readonly path: string;
	readonly directory: boolean;
	readonly flags: number;
	readonly method: number;
	readonly crc: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localHeaderOffset: number;
	readonly rawName: Buffer;
};

type ReadFile = {
	readonly path: string;
	readonly contents: Uint8Array | undefined;
	readonly range: { readonly start: number; readonly end: number };
};

function findEndOfCentralDirectory(bytes: Buffer): number {
	if (bytes.byteLength < 22) throw new Error("Package archive is not a valid ZIP file.");
	const lowerBound = Math.max(0, bytes.byteLength - 65_557);
	for (let offset = bytes.byteLength - 22; offset >= lowerBound; offset--) {
		if (bytes.readUInt32LE(offset) !== EOCD_SIGNATURE) continue;
		const commentLength = bytes.readUInt16LE(offset + 20);
		if (offset + 22 + commentLength === bytes.byteLength) return offset;
	}
	throw new Error("Package archive is missing a valid ZIP directory footer.");
}

function readEndOfCentralDirectory(bytes: Buffer, offset: number): EndOfCentralDirectory {
	if (offset >= 20 && bytes.readUInt32LE(offset - 20) === ZIP64_LOCATOR_SIGNATURE)
		throw new Error("ZIP64 package archives are not supported.");
	const diskNumber = bytes.readUInt16LE(offset + 4);
	const centralDirectoryDisk = bytes.readUInt16LE(offset + 6);
	const diskEntryCount = bytes.readUInt16LE(offset + 8);
	const entryCount = bytes.readUInt16LE(offset + 10);
	const centralDirectorySize = bytes.readUInt32LE(offset + 12);
	const centralDirectoryOffset = bytes.readUInt32LE(offset + 16);
	if (diskNumber !== 0 || centralDirectoryDisk !== 0 || diskEntryCount !== entryCount)
		throw new Error("Multi-disk ZIP archives are not supported.");
	if (entryCount === 0xffff || centralDirectorySize === 0xffffffff || centralDirectoryOffset === 0xffffffff)
		throw new Error("ZIP64 package archives are not supported.");
	if (entryCount > MAX_ENTRY_COUNT) throw new Error(`Package archive has more than ${MAX_ENTRY_COUNT} entries.`);
	if (centralDirectoryOffset + centralDirectorySize !== offset)
		throw new Error("Package archive has an invalid central directory range.");
	return { entryCount, centralDirectorySize, centralDirectoryOffset };
}

function readCentralDirectory(bytes: Buffer, eocdOffset: number, eocd: EndOfCentralDirectory): CentralEntry[] {
	const entries: CentralEntry[] = [];
	const seenPaths = new Set<string>();
	let declaredUncompressedBytes = 0;
	let offset = eocd.centralDirectoryOffset;
	const directoryEnd = eocd.centralDirectoryOffset + eocd.centralDirectorySize;
	for (let index = 0; index < eocd.entryCount; index++) {
		if (offset + 46 > directoryEnd || bytes.readUInt32LE(offset) !== CENTRAL_SIGNATURE)
			throw new Error("Package archive has a malformed central directory entry.");
		const madeBy = bytes.readUInt16LE(offset + 4);
		const flags = bytes.readUInt16LE(offset + 8);
		const method = bytes.readUInt16LE(offset + 10);
		const crc = bytes.readUInt32LE(offset + 16);
		const compressedSize = bytes.readUInt32LE(offset + 20);
		const uncompressedSize = bytes.readUInt32LE(offset + 24);
		const fileNameLength = bytes.readUInt16LE(offset + 28);
		const extraLength = bytes.readUInt16LE(offset + 30);
		const commentLength = bytes.readUInt16LE(offset + 32);
		const diskStart = bytes.readUInt16LE(offset + 34);
		const externalAttributes = bytes.readUInt32LE(offset + 38);
		const localHeaderOffset = bytes.readUInt32LE(offset + 42);
		const recordLength = 46 + fileNameLength + extraLength + commentLength;
		if (offset + recordLength > directoryEnd) throw new Error("Package archive has a truncated central directory entry.");
		if (diskStart !== 0) throw new Error("Multi-disk ZIP archives are not supported.");
		if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff)
			throw new Error("ZIP64 package archives are not supported.");
		if ((flags & 0x2041) !== 0) throw new Error("Encrypted ZIP entries are not supported.");
		if (method !== 0 && method !== 8) throw new Error(`ZIP compression method ${method} is not supported.`);
		const allowedFlags = 0x808 | (method === 8 ? 0x6 : 0);
		if ((flags & ~allowedFlags) !== 0) throw new Error("Package archive uses unsupported ZIP entry flags.");
		if ((madeBy >>> 8) === 3) {
			const unixMode = externalAttributes >>> 16;
			if ((unixMode & 0o170000) === 0o120000) throw new Error("Symbolic links are not allowed in package archives.");
		}
		const rawName = bytes.subarray(offset + 46, offset + 46 + fileNameLength);
		const path = normalizeArchivePath(decodeArchivePath(rawName, flags));
		const duplicateKey = path.endsWith("/") ? path.slice(0, -1) : path;
		if (seenPaths.has(duplicateKey)) throw new Error(`Package archive contains duplicate path ${duplicateKey}.`);
		seenPaths.add(duplicateKey);
		assertNoZip64Extra(bytes.subarray(offset + 46 + fileNameLength, offset + 46 + fileNameLength + extraLength));
		const directory = path.endsWith("/");
		declaredUncompressedBytes += uncompressedSize;
		if (declaredUncompressedBytes > MAX_UNCOMPRESSED_BYTES) throw new Error("Package archive exceeds the 64 MiB uncompressed size limit.");
		if (directory && (compressedSize !== 0 || uncompressedSize !== 0 || crc !== 0))
			throw new Error(`Package directory ${path} contains unexpected file data.`);
		if (!directory && uncompressedSize > MAX_FILE_BYTES) throw new Error(`Package file ${path} exceeds the 8 MiB size limit.`);
		entries.push({ path, directory, flags, method, crc, compressedSize, uncompressedSize, localHeaderOffset, rawName });
		offset += recordLength;
	}
	if (offset !== directoryEnd || directoryEnd > eocdOffset) throw new Error("Package archive has an invalid central directory size.");
	return entries;
}

function readFileEntry(bytes: Buffer, entry: CentralEntry, centralDirectoryOffset: number): ReadFile {
	const offset = entry.localHeaderOffset;
	if (offset + 30 > centralDirectoryOffset || bytes.readUInt32LE(offset) !== LOCAL_SIGNATURE)
		throw new Error(`Package file ${entry.path} has a malformed local header.`);
	const flags = bytes.readUInt16LE(offset + 6);
	const method = bytes.readUInt16LE(offset + 8);
	const localCrc = bytes.readUInt32LE(offset + 14);
	const localCompressedSize = bytes.readUInt32LE(offset + 18);
	const localUncompressedSize = bytes.readUInt32LE(offset + 22);
	const localNameLength = bytes.readUInt16LE(offset + 26);
	const localExtraLength = bytes.readUInt16LE(offset + 28);
	const nameOffset = offset + 30;
	const dataOffset = nameOffset + localNameLength + localExtraLength;
	const dataEnd = dataOffset + entry.compressedSize;
	if (dataOffset > centralDirectoryOffset || dataEnd > centralDirectoryOffset)
		throw new Error(`Package file ${entry.path} has data outside the archive file area.`);
	if (flags !== entry.flags || method !== entry.method) throw new Error(`Package file ${entry.path} has mismatched local and central headers.`);
	if ((flags & 0x8) === 0 && (localCrc !== entry.crc || localCompressedSize !== entry.compressedSize || localUncompressedSize !== entry.uncompressedSize))
		throw new Error(`Package file ${entry.path} has mismatched local and central sizes.`);
	const localName = bytes.subarray(nameOffset, nameOffset + localNameLength);
	if (!localName.equals(entry.rawName)) throw new Error(`Package file ${entry.path} has mismatched local and central names.`);
	assertNoZip64Extra(bytes.subarray(nameOffset + localNameLength, dataOffset));
	if (entry.directory) return { path: entry.path, contents: undefined, range: { start: offset, end: dataEnd } };
	const compressed = bytes.subarray(dataOffset, dataEnd);
	const contents = entry.method === 0
		? Buffer.from(compressed)
		: inflateRawSync(compressed, { maxOutputLength: Math.max(entry.uncompressedSize, 1) });
	if (contents.byteLength !== entry.uncompressedSize) throw new Error(`Package file ${entry.path} has an invalid uncompressed size.`);
	if (crc32(contents) !== entry.crc) throw new Error(`Package file ${entry.path} failed its ZIP checksum.`);
	return { path: entry.path, contents, range: { start: offset, end: dataEnd } };
}

function decodeArchivePath(rawName: Buffer, flags: number): string {
	if ((flags & 0x800) === 0 && rawName.some((byte) => byte > 0x7f))
		throw new Error("Package archive paths must use ASCII or UTF-8 encoding.");
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(rawName);
	} catch {
		throw new Error("Package archive contains a file path that is not valid UTF-8.");
	}
}

function normalizeArchivePath(path: string): string {
	if (path.length === 0 || path.startsWith("/") || path.startsWith("\\") || path.includes(":") || path.includes("\\") || path.includes("\0"))
		throw new Error("Package archive contains an unsafe file path.");
	const isDirectory = path.endsWith("/");
	const parts = (isDirectory ? path.slice(0, -1) : path).split("/");
	if (parts.some((part) => part === "" || part === "." || part === ".." || part.endsWith(".") || part.endsWith(" ") ||
		/[\u0000-\u001f\u007f<>"|?*]/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)))
		throw new Error("Package archive contains an unsafe file path.");
	return `${parts.join("/")}${isDirectory ? "/" : ""}`;
}

function assertNoZip64Extra(extra: Buffer): void {
	let offset = 0;
	while (offset < extra.byteLength) {
		if (offset + 4 > extra.byteLength) throw new Error("Package archive has a malformed ZIP extra field.");
		const type = extra.readUInt16LE(offset);
		const size = extra.readUInt16LE(offset + 2);
		if (offset + 4 + size > extra.byteLength) throw new Error("Package archive has a truncated ZIP extra field.");
		if (type === 0x0001) throw new Error("ZIP64 package archives are not supported.");
		offset += 4 + size;
	}
}

function assertNonOverlappingRanges(ranges: readonly { readonly start: number; readonly end: number }[]): void {
	const sorted = [...ranges].sort((left, right) => left.start - right.start);
	for (let index = 1; index < sorted.length; index++) {
		if (sorted[index]!.start < sorted[index - 1]!.end) throw new Error("Package archive has overlapping file entries.");
	}
}

function stripSingleRootFolder(files: Map<string, Uint8Array>): ReadonlyMap<string, Uint8Array> {
	if (files.size === 0) return files;
	const roots = [...files.keys()].map((path) => path.split("/")[0]!);
	if (!roots.every((root) => root === roots[0]) || [...files.keys()].some((path) => !path.includes("/"))) return files;
	const rootPrefix = `${roots[0]}/`;
	return new Map([...files].map(([path, contents]) => [path.slice(rootPrefix.length), contents]));
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
	return (crc ^ 0xffffffff) >>> 0;
}

function createCrcTable(): Uint32Array {
	const table = new Uint32Array(256);
	for (let index = 0; index < table.length; index++) {
		let value = index;
		for (let bit = 0; bit < 8; bit++) value = (value & 1) === 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
		table[index] = value >>> 0;
	}
	return table;
}
