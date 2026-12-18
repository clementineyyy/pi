// Serves the disposable memory-management UI prototype on localhost.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("./long-term-memory-ui.html", import.meta.url));
const port = Number(process.env.PROTOTYPE_PORT ?? 4320);
const server = createServer((request, response) => {
	if (new URL(request.url ?? "/", "http://localhost").pathname !== "/") {
		response.writeHead(404);
		response.end("Not found");
		return;
	}
	response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
	response.end(html);
});
server.listen(port, "127.0.0.1", () => process.stdout.write(`Memory UI prototype: http://127.0.0.1:${port}/?variant=A\n`));
