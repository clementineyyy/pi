// Reject direct property access through nullable sibling elements in the browser UI.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const unsafeSiblingAccess = /\b(?:next|previous)ElementSibling\s*(?:\.(?!\?)|\[)/u;
for (const source of ["item.nextElementSibling.hidden", "item.previousElementSibling[0]"]) {
	if (!unsafeSiblingAccess.test(source)) throw new Error(`DOM access check missed unsafe example: ${source}`);
}
for (const source of ["item.nextElementSibling?.hidden"]) {
	if (unsafeSiblingAccess.test(source)) throw new Error(`DOM access check rejected safe example: ${source}`);
}

const appPath = fileURLToPath(new URL("../public/app.js", import.meta.url));
const source = await readFile(appPath, "utf8");
const unsafeSiblingMatch = unsafeSiblingAccess.exec(source);

if (unsafeSiblingMatch) {
	const line = source.slice(0, unsafeSiblingMatch.index).split("\n").length;
	throw new Error(`Unsafe nullable DOM sibling property access in public/app.js:${line}. Use optional chaining before reading its properties.`);
}

process.stdout.write("Browser DOM sibling access is null-safe.\n");
