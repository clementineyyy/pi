// Local executable host for the personal agent UI and task API.

import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { IncomingMessage } from "node:http";
import { startPersonalAgentServer } from "./server.ts";

const port = readPort(process.env.PORT);
const hostname = process.env.AGENT_HOST?.trim() || "127.0.0.1";
const require = createRequire(import.meta.url);
const markdownItEntry = require.resolve("markdown-it");
const staticAssets = {
	"index.html": await readFile(new URL("../../public/index.html", import.meta.url), "utf8"),
	"app.js": await readFile(new URL("../../public/app.js", import.meta.url), "utf8"),
	"markdown-it.min.js": await readFile(resolve(markdownItEntry, "../markdown-it.min.js"), "utf8"),
	"style.css": await readFile(new URL("../../public/style.css", import.meta.url), "utf8"),
	"schedule.svg": await readFile(new URL("../../public/schedule.svg", import.meta.url), "utf8"),
	"plugins.svg": await readFile(new URL("../../public/plugins.svg", import.meta.url), "utf8"),
	"settings.svg": await readFile(new URL("../../public/settings.svg", import.meta.url), "utf8"),
	"permission-classifier.svg": await readFile(new URL("../../public/permission-classifier.svg", import.meta.url), "utf8"),
	"account-danger.svg": await readFile(new URL("../../public/account-danger.svg", import.meta.url), "utf8"),
	"delete.svg": await readFile(new URL("../../public/delete.svg", import.meta.url), "utf8"),
	"edit.svg": await readFile(new URL("../../public/edit.svg", import.meta.url), "utf8"),
	"memory-suggestion.svg": await readFile(new URL("../../public/memory-suggestion.svg", import.meta.url), "utf8"),
	"branch.svg": await readFile(new URL("../../public/branch.svg", import.meta.url), "utf8"),
	"pi-logo.jpg": await readFile(new URL("../../public/pi-logo.jpg", import.meta.url)),
};
const server = await startPersonalAgentServer({
	hostname,
	port,
	staticAssets,
	authorize: (request) => authorizeLocalOrProxy(request, process.env.AGENT_PROXY_TOKEN),
});
console.log(`pi Personal Agent: http://${server.host}:${server.port}`);

let closing = false;
const close = (): void => {
	if (closing) return;
	closing = true;
	void server.close().catch((error: unknown) => {
		console.error("Could not close personal agent server:", error);
		process.exitCode = 1;
	});
};
process.once("SIGINT", close);
process.once("SIGTERM", close);

function readPort(value: string | undefined): number {
	if (value === undefined || value.trim() === "") return 4317;
	const port = Number(value);
	if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error("PORT must be an integer from 0 to 65535.");
	return port;
}

function authorizeLocalOrProxy(request: IncomingMessage, proxyToken: string | undefined): boolean {
	const remoteAddress = request.socket.remoteAddress;
	if (remoteAddress === "127.0.0.1" || remoteAddress === "::1" || remoteAddress === "::ffff:127.0.0.1") return true;
	if (!proxyToken) return false;
	const receivedToken = request.headers["x-personal-agent-proxy-token"];
	if (typeof receivedToken !== "string") return false;
	const expected = Buffer.from(proxyToken);
	const received = Buffer.from(receivedToken);
	return received.length === expected.length && timingSafeEqual(received, expected);
}
