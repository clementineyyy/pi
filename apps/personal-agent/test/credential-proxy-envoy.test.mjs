import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { randomUUID } from "node:crypto";

let dockerAvailable = true;
try {
  execFileSync("docker", ["info", "--format", "{{.ServerVersion}}"], { stdio: "ignore" });
} catch {
  dockerAvailable = false;
}

// GitHub issue #42: Envoy supplies account credentials only on configured routes.
test("Envoy injects a service credential and leaves unrelated requests direct", { skip: !dockerAvailable, timeout: 60_000 }, async () => {
  const received = [];
  const upstream = createServer((request, response) => {
    received.push({ path: request.url, authorization: request.headers.authorization });
    const authenticated = request.headers.authorization === "Bearer model-secret";
    response.writeHead(request.url === "/public" || authenticated ? 200 : 401);
    response.end(authenticated ? "authenticated" : "public-or-unauthorized");
  });
  upstream.listen(0, "0.0.0.0");
  await once(upstream, "listening");
  const upstreamAddress = upstream.address();
  if (!upstreamAddress || typeof upstreamAddress === "string") throw new Error("Expected TCP upstream.");

  const portReservation = createServer();
  portReservation.listen(0, "127.0.0.1");
  await once(portReservation, "listening");
  const proxyAddress = portReservation.address();
  if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Expected TCP proxy port.");
  const proxyPort = proxyAddress.port;
  portReservation.close();
  await once(portReservation, "close");

  const directory = await mkdtemp(join(tmpdir(), "pi-envoy-test-"));
  const configPath = join(directory, "envoy.yaml");
  const source = await readFile(new URL("../deploy/aliyun-ecs/envoy.example.yaml", import.meta.url), "utf8");
  const config = source
    .replaceAll(/(?:api|classifier|search)\.example\.com/g, "host.docker.internal")
    .replaceAll("port_value: 443", `port_value: ${upstreamAddress.port}`)
    .replaceAll("REPLACE_WITH_MODEL_KEY", "model-secret")
    .replaceAll("REPLACE_WITH_CLASSIFIER_KEY", "classifier-secret")
    .replaceAll("REPLACE_WITH_SEARCH_KEY", "search-secret")
    .replaceAll(/\n      transport_socket:[\s\S]*?(?=\n    - name:|$)/g, "");
  await writeFile(configPath, config);
  const name = `pi-credential-test-${randomUUID()}`;
  const container = spawn("docker", [
    "run", "--rm", "--name", name,
    "-p", `127.0.0.1:${proxyPort}:10000`,
    "-v", `${configPath}:/etc/envoy/envoy.yaml:ro`,
    "envoyproxy/envoy:v1.33.4", "envoy", "-c", "/etc/envoy/envoy.yaml", "--log-level", "error",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let envoyOutput = "";
  container.stdout.on("data", (chunk) => { envoyOutput += chunk.toString(); });
  container.stderr.on("data", (chunk) => { envoyOutput += chunk.toString(); });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        const response = await fetch(`http://127.0.0.1:${proxyPort}/missing`, { headers: { host: "credential-proxy:10000" } });
        if (response.status === 404) { ready = true; break; }
      } catch { /* Envoy is starting. */ }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(ready, true, "Envoy did not start with the production route configuration");
    const proxied = await fetch(`http://127.0.0.1:${proxyPort}/model/v1/chat/completions`, {
      headers: { host: "credential-proxy:10000", authorization: "Bearer credential-proxy-placeholder" },
    });
    assert.equal(proxied.status, 200, `${await proxied.text()}\n${envoyOutput}`);
    assert.deepEqual(received.at(-1), { path: "/v1/chat/completions", authorization: "Bearer model-secret" });
    const wrongCredential = await fetch(`http://127.0.0.1:${proxyPort}/search/mcp`, {
      headers: { host: "credential-proxy:10000" },
    });
    assert.equal(wrongCredential.status, 401);
    assert.deepEqual(received.at(-1), { path: "/mcp", authorization: "Bearer search-secret" });
    const missing = await fetch(`http://127.0.0.1:${proxyPort}/unknown/v1/chat/completions`, {
      headers: { host: "credential-proxy:10000" },
    });
    assert.equal(missing.status, 404);
    assert.equal(received.length, 2);
    const direct = await fetch(`http://127.0.0.1:${upstreamAddress.port}/public`);
    assert.equal(direct.status, 200);
    assert.deepEqual(received.at(-1), { path: "/public", authorization: undefined });
  } finally {
    try { execFileSync("docker", ["stop", name], { stdio: "ignore", timeout: 10_000 }); } catch { container.kill(); }
    upstream.close();
    await once(upstream, "close");
    await rm(directory, { recursive: true, force: true });
  }
});
