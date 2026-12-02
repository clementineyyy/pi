// Real-browser smoke coverage for the personal-agent browser acceptance harness.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { findChromium, startChromium } from "./chromium.ts";

const chromium = findChromium();

test(
	"a real Chromium page navigates and updates visible text after a click",
	{ skip: chromium === undefined ? "Set CHROMIUM_BIN or install Chrome/Chromium to run browser acceptance." : false, timeout: 30_000 },
	async (t) => {
		const server = createServer((_request, response) => {
			response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			response.end(`<!doctype html><html><body><button id="update">Update</button><p id="result">Waiting</p><script>
				document.querySelector("#update").addEventListener("click", () => {
					document.querySelector("#result").textContent = "Updated in Chrome";
				});
			</script></body></html>`);
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				server.off("error", reject);
				resolve();
			});
		});
		t.after(async () => {
			await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
			server.closeAllConnections();
		});

		const browser = await startChromium(chromium!);
		t.after(() => browser.close());
		const address = server.address() as AddressInfo;
		await browser.navigate(`http://127.0.0.1:${address.port}/`);
		await browser.waitFor(`document.querySelector("#result")?.textContent === "Waiting"`);
		assert.equal(await browser.evaluate<string>("document.title"), "");
		await browser.click("#update");
		await browser.waitFor(`document.querySelector("#result")?.textContent === "Updated in Chrome"`);
		assert.equal(await browser.evaluate<string>(`document.querySelector("#result").textContent`), "Updated in Chrome");
	},
);
