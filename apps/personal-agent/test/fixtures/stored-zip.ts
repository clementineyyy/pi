// Builds small uncompressed ZIP archives for package import tests.

/** Creates a ZIP archive containing the supplied files without compression. */
export function createStoredZip(files: Readonly<Record<string, Buffer>>): Buffer {
	const localRecords: Buffer[] = [];
	const centralRecords: Buffer[] = [];
	let localOffset = 0;
	for (const [path, contents] of Object.entries(files)) {
		const name = Buffer.from(path, "utf8");
		const checksum = crc32(contents);
		const local = Buffer.alloc(30 + name.byteLength);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt32LE(checksum, 14);
		local.writeUInt32LE(contents.byteLength, 18);
		local.writeUInt32LE(contents.byteLength, 22);
		local.writeUInt16LE(name.byteLength, 26);
		name.copy(local, 30);
		localRecords.push(local, contents);

		const central = Buffer.alloc(46 + name.byteLength);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt32LE(checksum, 16);
		central.writeUInt32LE(contents.byteLength, 20);
		central.writeUInt32LE(contents.byteLength, 24);
		central.writeUInt16LE(name.byteLength, 28);
		central.writeUInt32LE(localOffset, 42);
		name.copy(central, 46);
		centralRecords.push(central);
		localOffset += local.byteLength + contents.byteLength;
	}
	const centralDirectory = Buffer.concat(centralRecords);
	const footer = Buffer.alloc(22);
	footer.writeUInt32LE(0x06054b50, 0);
	footer.writeUInt16LE(Object.keys(files).length, 8);
	footer.writeUInt16LE(Object.keys(files).length, 10);
	footer.writeUInt32LE(centralDirectory.byteLength, 12);
	footer.writeUInt32LE(localOffset, 16);
	return Buffer.concat([...localRecords, centralDirectory, footer]);
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
	}
	return (crc ^ 0xffffffff) >>> 0;
}
