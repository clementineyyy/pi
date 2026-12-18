// Serves disposable timed-task layout variants on localhost.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const port = Number(process.env.PROTOTYPE_PORT ?? 4321);
const assets = new Map([
	["/", [new URL("./timed-tasks-ui.html", import.meta.url), "text/html; charset=utf-8"]],
	["/style.css", [new URL("../public/style.css", import.meta.url), "text/css; charset=utf-8"]],
	["/pi-logo.jpg", [new URL("../public/pi-logo.jpg", import.meta.url), "image/jpeg"]],
	["/schedule.svg", [new URL("../public/schedule.svg", import.meta.url), "image/svg+xml"]],
	["/plugins.svg", [new URL("../public/plugins.svg", import.meta.url), "image/svg+xml"]],
	["/memory-suggestion.svg", [new URL("../public/memory-suggestion.svg", import.meta.url), "image/svg+xml"]],
]);

const server = createServer(async (request, response) => {
	const asset = assets.get(new URL(request.url ?? "/", "http://localhost").pathname);
	if (!asset) {
		response.writeHead(404).end("Not found");
		return;
	}
	response.writeHead(200, { "Content-Type": asset[1], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
	response.end(await readFile(asset[0]));
});

server.listen(port, "127.0.0.1", () => process.stdout.write(`Timed task UI prototype: http://127.0.0.1:${port}/?variant=A\n`));
