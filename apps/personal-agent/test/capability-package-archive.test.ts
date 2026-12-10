// Regression coverage for safe capability package archive imports.

import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import test from "node:test";
import { readCapabilityPackageArchive } from "../src/server/capabilities/package-archive.ts";

test("reads UTF-8 stored and deflated files and strips a GitHub archive root folder", () => {
	const archive = createZip([
		{ path: "pi-main/", contents: Buffer.alloc(0), method: 0 },
		{ path: "pi-main/manifest.json", contents: Buffer.from("{}"), method: 0 },
		{ path: "pi-main/SKILL.md", contents: Buffer.from("你好，能力包"), method: 8 },
	]);
	const files = readCapabilityPackageArchive(archive);
	assert.equal(Buffer.from(files.get("manifest.json") ?? []).toString(), "{}");
	assert.equal(Buffer.from(files.get("SKILL.md") ?? []).toString(), "你好，能力包");
});

test("rejects traversal paths, duplicate names, symlinks, ZIP64, encryption, and corrupt checksums", () => {
	assert.throws(() => readCapabilityPackageArchive(createZip([{ path: "../outside.txt", contents: Buffer.from("x"), method: 0 }])), /unsafe file path/u);
	assert.throws(() => readCapabilityPackageArchive(createZip([
		{ path: "root/file.txt", contents: Buffer.from("x"), method: 0 },
		{ path: "root/file.txt", contents: Buffer.from("y"), method: 0 },
	])), /duplicate path/u);
	assert.throws(() => readCapabilityPackageArchive(createZip([{ path: "root/link", contents: Buffer.from("target"), method: 0, unixMode: 0o120777 }])), /Symbolic links/u);
	assert.throws(() => readCapabilityPackageArchive(createZip([{ path: "root/file.txt", contents: Buffer.from("x"), method: 0, zip64: true }])), /ZIP64/u);
	assert.throws(() => readCapabilityPackageArchive(createZip([{ path: "root/file.txt", contents: Buffer.from("x"), method: 0, flags: 1 }])), /Encrypted/u);
	assert.throws(() => readCapabilityPackageArchive(createZip([{ path: "root/file.txt", contents: Buffer.from("x"), method: 0, flags: 0x20 }])), /unsupported ZIP entry flags/u);
	const corrupt = createZip([{ path: "root/file.txt", contents: Buffer.from("x"), method: 0 }]);
	corrupt[30 + Buffer.byteLength("root/file.txt")] ^= 1;
	assert.throws(() => readCapabilityPackageArchive(corrupt), /checksum/u);
});

type ZipEntry = {
	readonly path: string;
	readonly contents: Buffer;
	readonly method: 0 | 8;
	readonly flags?: number;
	readonly unixMode?: number;
	readonly zip64?: boolean;
};

function createZip(entries: readonly ZipEntry[]): Buffer {
	const localRecords: Buffer[] = [];
	const centralRecords: Buffer[] = [];
	let localOffset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.path, "utf8");
		const compressed = entry.method === 0 ? entry.contents : deflateRawSync(entry.contents);
		const flags = entry.flags ?? (/[\u0080-\uffff]/u.test(entry.path) ? 0x800 : 0);
		const checksum = crc32(entry.contents);
		const local = Buffer.alloc(30 + name.byteLength);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(flags, 6);
		local.writeUInt16LE(entry.method, 8);
		local.writeUInt32LE(checksum, 14);
		local.writeUInt32LE(compressed.byteLength, 18);
		local.writeUInt32LE(entry.contents.byteLength, 22);
		local.writeUInt16LE(name.byteLength, 26);
		name.copy(local, 30);
		localRecords.push(local, compressed);

		const extra = entry.zip64 ? Buffer.from([1, 0, 0, 0]) : Buffer.alloc(0);
		const central = Buffer.alloc(46 + name.byteLength + extra.byteLength);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(entry.unixMode === undefined ? 20 : 0x0314, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(flags, 8);
		central.writeUInt16LE(entry.method, 10);
		central.writeUInt32LE(checksum, 16);
		central.writeUInt32LE(compressed.byteLength, 20);
		central.writeUInt32LE(entry.contents.byteLength, 24);
		central.writeUInt16LE(name.byteLength, 28);
		central.writeUInt16LE(extra.byteLength, 30);
		central.writeUInt32LE(entry.unixMode === undefined ? 0 : (entry.unixMode << 16) >>> 0, 38);
		central.writeUInt32LE(localOffset, 42);
		name.copy(central, 46);
		extra.copy(central, 46 + name.byteLength);
		centralRecords.push(central);
		localOffset += local.byteLength + compressed.byteLength;
	}
	const centralBytes = Buffer.concat(centralRecords);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralBytes.byteLength, 12);
	eocd.writeUInt32LE(localOffset, 16);
	return Buffer.concat([...localRecords, centralBytes, eocd]);
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}
