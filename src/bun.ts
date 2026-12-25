import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Driver, Session } from "./driver.js";

// Bun shares a Chrome profile across WebViews in one process, even across drivers.
let active: Session | undefined;

export function webview(): Driver {
    return {
        async connect() {
            if (!process.versions.bun)
                return subprocess();

            let { connect } = await import("./webview.js");
            if (active)
                return subprocess();

            let session = connect();
            active = session;
            return {
                ...session,
                async close() {
                    try {
                        await session.close();
                    } finally {
                        if (active == session)
                            active = undefined;
                    }
                }
            };
        }
    };
}

function subprocess(): Session {
    let entry = fileURLToPath(import.meta.url).endsWith(".ts") ? "./worker.ts" : "./worker.js";
    // VS Code's Bun runner sets ?wait=1 for its own process. A worker would wait for a second debugger handshake.
    let { BUN_INSPECT, ...env } = process.env;
    let executable = process.versions.bun ? process.execPath : "bun";
    let worker = spawn(executable, [fileURLToPath(new URL(entry, import.meta.url))], {
        env, windowsHide: true, stdio: ["pipe", "pipe", "inherit"]
    });
    let lines = createInterface({ input: worker.stdout })[Symbol.asyncIterator]();
    let error: Error | undefined;
    worker.on("error", cause => error = cause);
    worker.stdin.on("error", cause => error = cause);

    async function call<K extends keyof Session>(method: K, ...args: Parameters<Session[K]>): Promise<Awaited<ReturnType<Session[K]>>> {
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
        open: (...args) => call("open", ...args),
        read: (...args) => call("read", ...args),
        perform: (...args) => call("perform", ...args),
        evaluate: (...args) => call("evaluate", ...args),
        screenshot: () => call("screenshot"),
        async close() {
            worker.stdin.end();
        }
    };
}
