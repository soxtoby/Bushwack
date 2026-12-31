import { $ } from "bun";
import { test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("The installed package supplies types and drives Chrome from Bun and Node", async () => {
    // Keep the consumer outside the checkout so source aliases and local dependencies cannot mask missing files.
    let directory = await mkdtemp(join(tmpdir(), "bushwhack-consumer-"));
    // Only the parent test process should attach to VS Code's Bun inspector.
    let { BUN_INSPECT, ...env } = process.env;
    let server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response('<button onclick="this.textContent=123">Go</button>', {
            headers: { "Content-Type": "text/html" }
        })
    });

    try {
        await $`bun pm pack --filename ${join(directory, "bushwhack.tgz")}`.env(env).quiet();
        await writeFile(join(directory, "package.json"), JSON.stringify({
            private: true,
            type: "module",
            dependencies: { bushwhack: "file:./bushwhack.tgz" }
        }));
        await writeFile(join(directory, "consumer.mjs"), `
            import { browser, button, click, expectVisible, text } from "bushwhack";
            import { webview } from "bushwhack/bun";

            let ui = browser({ driver: webview(), url: ${JSON.stringify(server.url.href)} });
            await ui.run([click(button("Go")), expectVisible(text("123"))]);
        `);

        await $`bun install --prefer-offline --ignore-scripts`.env(env).cwd(directory);
        await $`bun check --strict --allowJs --checkJs --module NodeNext --moduleResolution NodeNext consumer.mjs`.env(env).cwd(directory);
        await $`bun consumer.mjs`.env(env).cwd(directory);
        await $`node consumer.mjs`.env(env).cwd(directory);
    } finally {
        server.stop(true);
        await rm(directory, { recursive: true, force: true });
    }
}, 60000);
