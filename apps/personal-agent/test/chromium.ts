// A small Chrome DevTools Protocol client for personal-agent browser acceptance tests.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type DevToolsSocket = {
	addEventListener(type: "message", listener: (event: { readonly data: string }) => void): void;
	addEventListener(type: "error", listener: (event: unknown) => void): void;
	addEventListener(type: "close", listener: () => void): void;
	send(data: string): void;
	close(): void;
};

type CdpResponse = {
	readonly id?: number;
	readonly result?: { readonly result?: { readonly value?: unknown }; readonly exceptionDetails?: unknown };
	readonly error?: { readonly message: string };
};

type PendingCall = {
	readonly resolve: (value: CdpResponse) => void;
	readonly reject: (error: Error) => void;
};

const socketConstructor = (globalThis as unknown as {
	readonly WebSocket?: new (url: string) => DevToolsSocket;
}).WebSocket;

/** Returns the configured or locally installed Chrome executable for browser tests. */
export function findChromium(): string | undefined {
	const candidates = [
		process.env.CHROMIUM_BIN,
		process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe") : undefined,
		process.env["PROGRAMFILES(X86)"] ? join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe") : undefined,
		process.env.PROGRAMFILES ? join(process.env.PROGRAMFILES, "Microsoft", "Edge", "Application", "msedge.exe") : undefined,
		process.env["PROGRAMFILES(X86)"] ? join(process.env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe") : undefined,
		"/usr/bin/chromium",
		"/usr/bin/chromium-browser",
		"/usr/bin/google-chrome",
	];
	return candidates.find((candidate) => candidate !== undefined && existsSync(candidate));
}

/** Starts headless Chromium on a blank page and returns its DevTools-backed tab. */
export async function startChromium(executable: string): Promise<ChromiumPage> {
	if (!socketConstructor) throw new Error("This Node runtime does not expose the built-in WebSocket client.");
	const profile = await mkdtemp(join(tmpdir(), "pi-personal-agent-browser-"));
	const child = spawn(
		executable,
		[
			"--headless=new",
			"--no-sandbox",
			"--no-zygote",
			"--disable-gpu",
			"--disable-dev-shm-usage",
			"--remote-debugging-address=127.0.0.1",
			"--remote-debugging-port=0",
			`--user-data-dir=${profile}`,
			"about:blank",
		],
		{ stdio: "ignore", windowsHide: true },
	);
	try {
		const portFile = join(profile, "DevToolsActivePort");
		await waitFor(async () => {
			if (child.exitCode !== null || child.signalCode !== null)
				throw new Error(`Chrome exited before publishing its DevTools port (exit ${child.exitCode ?? "none"}, signal ${child.signalCode ?? "none"}).`);
			return existsSync(portFile) ? await readFile(portFile, "utf8") : undefined;
		}, 30_000, "Chrome DevTools port");
		const port = (await readFile(portFile, "utf8")).split("\n")[0];
		if (!port) throw new Error("Chrome did not publish its DevTools port.");
		const targets = await fetch(`http://127.0.0.1:${port}/json`).then(async (response) => response.json() as Promise<readonly { readonly type: string; readonly webSocketDebuggerUrl: string }[]>);
		const target = targets.find((item) => item.type === "page");
		if (!target) throw new Error("Chrome did not open a page target.");
		const socket = new socketConstructor(target.webSocketDebuggerUrl);
		await waitForSocket(socket);
		const page = new ChromiumPage(child, socket, profile);
		await page.initialize();
		return page;
	} catch (error) {
		child.kill();
		await removeProfileWhenClosed(child, profile);
		throw error;
	}
}

/** Drives one page through Chrome DevTools Protocol and owns its browser process. */
export class ChromiumPage {
	private readonly child: ChildProcess;
	private readonly socket: DevToolsSocket;
	private readonly profile: string;
	private readonly pending = new Map<number, PendingCall>();
	private sequence = 0;

	constructor(child: ChildProcess, socket: DevToolsSocket, profile: string) {
		this.child = child;
		this.socket = socket;
		this.profile = profile;
		socket.addEventListener("message", (event) => this.receive(event.data));
		socket.addEventListener("close", () => this.rejectPending(new Error("Chrome DevTools connection closed.")));
	}

	/** Enables the page and JavaScript domains before navigation. */
	async initialize(): Promise<void> {
		await this.call("Page.enable");
		await this.call("Runtime.enable");
	}

	/** Navigates the tab to a URL. */
	navigate(url: string): Promise<void> {
		return this.call("Page.navigate", { url }).then(() => undefined);
	}

	/** Evaluates a browser expression and returns its serializable result. */
	async evaluate<T>(expression: string): Promise<T> {
		const response = await this.call("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true,
		});
		if (response.result?.exceptionDetails !== undefined)
			throw new Error(`Browser expression failed: ${JSON.stringify(response.result.exceptionDetails)}`);
		return response.result?.result?.value as T;
	}

	/** Clicks the first element matched by a CSS selector. */
	click(selector: string): Promise<void> {
		const encodedSelector = JSON.stringify(selector);
		return this.evaluate(`document.querySelector(${encodedSelector})?.click()`).then(() => undefined);
	}

	/** Focuses the page and first matching element before keyboard-driven focus checks. */
	async focus(selector: string): Promise<void> {
		await this.bringToFront();
		const encodedSelector = JSON.stringify(selector);
		await this.evaluate(`document.querySelector(${encodedSelector})?.focus()`);
	}

	/** Sets a desktop viewport for responsive browser acceptance. */
	setViewport(width: number, height: number): Promise<void> {
		return this.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }).then(() => undefined);
	}

	/** Sends a native wheel event at a page coordinate. */
	wheel(x: number, y: number, deltaY: number): Promise<void> {
		return this.call("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY }).then(() => undefined);
	}

	/** Drags from one page coordinate to another with a primary mouse pointer. */
	async drag(startX: number, startY: number, endX: number, endY: number): Promise<void> {
		await this.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: startX, y: startY, button: "none", buttons: 0 });
		await this.call("Input.dispatchMouseEvent", { type: "mousePressed", x: startX, y: startY, button: "left", buttons: 1, clickCount: 1 });
		await this.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: endX, y: endY, button: "left", buttons: 1 });
		await this.call("Input.dispatchMouseEvent", { type: "mouseReleased", x: endX, y: endY, button: "left", buttons: 0, clickCount: 1 });
	}

	/** Brings the browser page to the foreground for native focus behavior. */
	bringToFront(): Promise<void> {
		return this.call("Page.bringToFront").then(() => undefined);
	}

	/** Sends a real Tab key through Chrome so focus styles follow browser keyboard behavior. */
	async pressTab(): Promise<void> {
		await this.bringToFront();
		await this.call("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
		await this.call("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
	}

	/** Waits until a browser expression evaluates to a truthy value. */
	waitFor(expression: string, timeoutMs = 5_000): Promise<void> {
		return waitFor(async () => (await this.evaluate<boolean>(`Boolean(${expression})`)) ? "ready" : undefined, timeoutMs, expression)
			.then(() => undefined);
	}

	/** Closes the tab browser, waits for its process, and removes its temporary profile. */
	async close(): Promise<void> {
		await this.call("Browser.close").catch(() => {});
		this.socket.close();
		await removeProfileWhenClosed(this.child, this.profile);
	}

	private call(method: string, params: Readonly<Record<string, unknown>> = {}): Promise<CdpResponse> {
		const id = ++this.sequence;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}

	private receive(data: string): void {
		const message = JSON.parse(data) as CdpResponse;
		if (message.id === undefined) return;
		const pending = this.pending.get(message.id);
		if (!pending) return;
		this.pending.delete(message.id);
		if (message.error) pending.reject(new Error(message.error.message));
		else pending.resolve(message);
	}

	private rejectPending(error: Error): void {
		for (const pending of this.pending.values()) pending.reject(error);
		this.pending.clear();
	}
}

async function waitForSocket(socket: DevToolsSocket): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error("Timed out connecting to Chrome DevTools.")), 10_000);
		socket.addEventListener("error", () => {
			clearTimeout(timeout);
			reject(new Error("Could not connect to Chrome DevTools."));
		});
		// WebSocket's open event is available at runtime even though this helper only needs its small local interface.
		(socket as DevToolsSocket & { addEventListener(type: "open", listener: () => void): void }).addEventListener("open", () => {
			clearTimeout(timeout);
			resolve();
		});
	});
}

async function removeProfileWhenClosed(child: ChildProcess, profile: string): Promise<void> {
	if (child.exitCode === null && child.signalCode === null) {
		const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
		const timeout = setTimeout(() => child.kill(), 2_000);
		await exited;
		clearTimeout(timeout);
	}
	await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>, timeoutMs: number, description: string): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = await read();
		if (value !== undefined) return value;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`Timed out waiting for ${description}.`);
}
