import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Driver, Session } from "./driver.js";

export function webview(): Driver {
    return {
        async connect() {
            return process.versions.bun ? (await import("./webview.js")).connect() : subprocess();
        }
    };
}

function subprocess(): Session {
    let entry = fileURLToPath(import.meta.url).endsWith(".ts") ? "./worker.ts" : "./worker.js";
    let worker = spawn("bun", [fileURLToPath(new URL(entry, import.meta.url))], {
        windowsHide: true, stdio: ["pipe", "pipe", "inherit"]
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
        screenshot: () => call("screenshot"),
        async close() {
            worker.stdin.end();
        }
    };
}
