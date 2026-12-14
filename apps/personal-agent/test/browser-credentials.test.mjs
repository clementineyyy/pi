import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const backgroundSource = await readFile(new URL("../browser-credentials/background.js", import.meta.url), "utf8");
const contentSource = await readFile(new URL("../browser-credentials/content.js", import.meta.url), "utf8");

// GitHub issue #42: site credentials are selected by the browser extension's exact origin.
test("browser credential fill matches the exact HTTPS origin", async () => {
  let listener;
  const stored = {
    siteCredentials: {
      "https://account.example.com": { username: "alice", password: "private-password" },
    },
  };
  const backgroundChrome = {
    runtime: { onMessage: { addListener: (callback) => { listener = callback; } } },
    storage: { local: {
      setAccessLevel: () => {},
      get: async () => stored,
    } },
  };
  runInNewContext(backgroundSource, { chrome: backgroundChrome, URL });

  async function credentialFor(url) {
    return await new Promise((resolve) => {
      listener({ kind: "credentialForPage" }, { url }, resolve);
    });
  }

  assert.deepEqual(await credentialFor("https://account.example.com/login"), stored.siteCredentials["https://account.example.com"]);
  assert.equal(await credentialFor("https://other.example.com/login"), null);
  assert.equal(await credentialFor("https://account.example.com.evil.test/login"), null);

  const username = { value: "", dispatchEvent() {} };
  const password = { value: "", dispatchEvent() {}, form: { querySelector: () => username } };
  const contentChrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (_request, callback) => callback(stored.siteCredentials["https://account.example.com"]),
    },
  };
  runInNewContext(contentSource, {
    chrome: contentChrome,
    document: { querySelector: () => password },
    Event: class { constructor() {} },
  });
  assert.equal(username.value, "alice");
  assert.equal(password.value, "private-password");
});
