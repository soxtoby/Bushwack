import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Driver } from "./driver.js";
import type { Tab } from "./webview.js";

interface PooledTab extends Tab {
    readonly stopped: boolean;
}

// An open tab keeps the process running, so an idle one is only kept long enough for the next run to pick it up.
const idleTimeoutMs = 500;

let idleTabs = new Map<PooledTab, ReturnType<typeof setTimeout>>();
// Bun shares a Chrome profile across WebViews in one process, even across drivers.
let hasLocalTab = false;

export function webview(): Driver {
    return {
        async connect() {
            let tab = takeIdleTab() ?? await createTab();
            return {
                ...tab,
                async close() {
                    tab.leave();
                    if (!tab.stopped)
                        keepIdle(tab);
                }
            };
        }
    };
}

function takeIdleTab() {
    let tab = Array.from(idleTabs.keys()).find(({ stopped }) => !stopped);
    if (tab) {
        clearTimeout(idleTabs.get(tab));
        idleTabs.delete(tab);
    }
    return tab;
}

function keepIdle(tab: PooledTab) {
    idleTabs.set(tab, setTimeout(() => {
        idleTabs.delete(tab);
        void tab.close();
    }, idleTimeoutMs));
}

async function createTab(): Promise<PooledTab> {
    if (!process.versions.bun || hasLocalTab)
        return subprocess();

    hasLocalTab = true;
    let { createTab: createLocalTab } = await import("./webview.js");
    let tab = createLocalTab();
    return {
        ...tab,
        stopped: false,
        async close() {
            hasLocalTab = false;
            await tab.close();
        }
    };
}

function subprocess(): PooledTab {
    let entry = fileURLToPath(import.meta.url).endsWith(".ts") ? "./worker.ts" : "./worker.js";
    // VS Code's Bun runner sets ?wait=1 for its own process. A worker would wait for a second debugger handshake.
    let { BUN_INSPECT, ...env } = process.env;
    let executable = process.versions.bun ? process.execPath : "bun";
    let worker = spawn(executable, [fileURLToPath(new URL(entry, import.meta.url))], {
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
        get stopped() {
            return stopped;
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
