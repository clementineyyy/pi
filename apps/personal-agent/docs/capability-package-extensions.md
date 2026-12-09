# Capability package extensions

An installed capability package may set `settingsPageFile` in its manifest to a package-relative `.html` or `.htm` file. The package list reports only whether a page is available. The server serves the page only after installation, checks that the resolved file remains inside the package root, and renders it in a sandboxed iframe.

The page has an opaque origin, no same-origin access, and a restrictive content policy. It receives a one-time `bridge` token in its URL fragment. After reading it, create a `MessageChannel` and send `pi-capability-settings:ready` to `window.parent`, transferring one port. The parent sends the saved JSON object over the other port as `pi-capability-settings:init`. Send save requests and receive replies over your port:

```js
const nonce = new URLSearchParams(location.hash.slice(1)).get("bridge");
const settingsChannel = new MessageChannel();
const settingsPort = settingsChannel.port1;
window.parent.postMessage({ type: "pi-capability-settings:ready", nonce }, "*", [settingsChannel.port2]);

settingsPort.postMessage({
	type: "pi-capability-settings:save",
	nonce,
	settings: { region: "Japan" },
});
```

The port receives `pi-capability-settings:init`, then replies to save requests with `pi-capability-settings:saved` or `pi-capability-settings:error`. The bridge accepts the handshake only from the current sandboxed frame, with its opaque origin and current nonce. Settings and save acknowledgments use the transferred port, which is invalidated if the frame navigates. The server validates and stores settings per installed package, and removes them when that package is uninstalled.

An adapter tool can declare an optional `settings` object in its input schema. Before execution, the harness adds the saved package settings to that property when the schema accepts it. The model does not generate or see those values; an approval request shows the full adapter input, including saved settings, before a gated operation runs.
