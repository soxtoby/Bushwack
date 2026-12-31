import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Driver } from "./driver.js";
import type { ScreenOptions, Tab } from "./webview.js";

export type { ScreenOptions };

export interface WebViewOptions {
    /** Extra command-line options for launching the browser, such as `--no-sandbox`. */
    args?: readonly string[];
    /** The size of the page in CSS pixels, and whether to use touch. Pages are 1280 by 900 if this is left out. */
    screen?: ScreenOptions;
}

interface PooledTab extends Tab {
    /** Identifies the options its browser was launched with. */
    readonly launchKey: string;
    readonly stopped: boolean;
    /** Present on worker tabs, which can be unref'd while idle without holding the process open. */
    setIdle?(idle: boolean): void;
}

// A local WebView keeps Bun's event loop alive, so it is closed shortly after going idle.
// Unref'd worker tabs do not hold the process open and can stay warm much longer between tests.
const localIdleTimeoutMs = 500;
const workerIdleTimeoutMs = 5000;

let idleTabs = new Map<PooledTab, ReturnType<typeof setTimeout>>();
// Bun shares a Chrome profile across WebViews in one process, even across drivers.
let hasLocalTab = false;
// Bun keeps using the browser it launched for the first WebView in a process, whatever later ones ask for.
let localLaunchKey: string | undefined;

process.on("beforeExit", () => {
    for (let [tab, timer] of Array.from(idleTabs)) {
        clearTimeout(timer);
        idleTabs.delete(tab);
        void tab.close();
    }
});

export function webview({ args = [], screen = { width: 1280, height: 900 } }: WebViewOptions = {}): Driver {
    if (![screen.width, screen.height].every(size => Number.isSafeInteger(size) && size > 0))
        throw new RangeError("Expected the screen width and height to be a positive whole number of pixels");

    return {
        async connect() {
            let tab = takeIdleTab(JSON.stringify(args)) ?? await createTab(args);
            return {
                ...tab,
                open: (url, watch, allowedOrigins, setup) => tab.open(url, watch, allowedOrigins, setup, screen),
                async close() {
                    tab.leave();
                    if (!tab.stopped)
                        keepIdle(tab);
                }
            };
        }
    };
}

function takeIdleTab(launchKey: string) {
    let tab = Array.from(idleTabs.keys()).find(idleTab => !idleTab.stopped && idleTab.launchKey == launchKey);
    if (tab) {
        clearTimeout(idleTabs.get(tab));
        idleTabs.delete(tab);
        tab.setIdle?.(false);
    }
    return tab;
}

function keepIdle(tab: PooledTab) {
    let isWorker = !!tab.setIdle;
    tab.setIdle?.(true);
    let timer = setTimeout(() => {
        idleTabs.delete(tab);
        void tab.close();
    }, isWorker ? workerIdleTimeoutMs : localIdleTimeoutMs);
    if (isWorker)
        timer.unref();
    idleTabs.set(tab, timer);
}

async function createTab(args: readonly string[]): Promise<PooledTab> {
    let launchKey = JSON.stringify(args);
    if (!process.versions.bun || hasLocalTab || (localLaunchKey ?? launchKey) != launchKey)
        return subprocess(args);

    hasLocalTab = true;
    localLaunchKey = launchKey;
    let { createTab: createLocalTab } = await import("./webview.js");
    let tab = createLocalTab(args);
    return {
        ...tab,
        launchKey,
        stopped: false,
        async close() {
            hasLocalTab = false;
            await tab.close();
        }
    };
}

function subprocess(args: readonly string[]): PooledTab {
    let entry = fileURLToPath(import.meta.url).endsWith(".ts") ? "./worker.ts" : "./worker.js";
    // VS Code's Bun runner sets ?wait=1 for its own process. A worker would wait for a second debugger handshake.
    let { BUN_INSPECT, ...env } = process.env;
    let executable = process.versions.bun ? process.execPath : "bun";
    let worker = spawn(executable, [fileURLToPath(new URL(entry, import.meta.url)), ...args], {
        env, windowsHide: true, stdio: ["pipe", "pipe", "inherit"]
    });
    let lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
    let error: Error | undefined;
    let stopped = false;
    worker.on("exit", () => stopped = true);
    worker.on("error", cause => error = cause);
    worker.stdin.on("error", cause => error = cause);

    async function call<K extends keyof Tab>(method: K, ...args: Parameters<Tab[K]>): Promise<Awaited<ReturnType<Tab[K]>>> {
        worker.stdin.write(JSON.stringify({ method, args }) + "\n");
        let line = await lines.next();
        if (line.done)
            throw error ?? new Error("WebView worker stopped unexpectedly");

        let response = JSON.parse(line.value);
        if (response.error)
            throw new Error(response.error);

        return response.value;
    }

    return {
        launchKey: JSON.stringify(args),
        get stopped() {
            return stopped;
        },
        setIdle(idle) {
            let handles = [worker, worker.stdin, worker.stdout] as { ref?(): void; unref?(): void }[];
            for (let handle of handles)
                idle ? handle.unref?.() : handle.ref?.();
        },
        open: (...args) => call("open", ...args),
        read: (...args) => call("read", ...args),
        perform: (...args) => call("perform", ...args),
        evaluate: (...args) => call("evaluate", ...args),
        screenshot: () => call("screenshot"),
        leave() {
            // A worker that has stopped reports it to the next call that needs an answer.
            call("leave").catch(() => {});
        },
        async close() {
            worker.stdin.end();
        }
    };
}
