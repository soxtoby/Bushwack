import { afterAll, describe, expect, test } from "bun:test";
import { browser, expectVisible, text } from "bushwack";
import { webview } from "bushwack/bun";
import { chromeBackend } from "../src/webview.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
afterAll(() => server.stop(true));

describe("webview", () => {
    test("launches a browser with the options of each driver", async () => {
        let first = browser({ driver: webview({ args: ["--user-agent=First browser"] }), url: server.url.href });
        let second = browser({ driver: webview({ args: ["--user-agent=Second browser"] }), url: server.url.href });

        await first.run([expectVisible(text("First browser"))]);
        await second.run([expectVisible(text("Second browser"))]);
        await first.run([expectVisible(text("First browser"))]);
    }, 15000);
});

describe("chromeBackend", () => {
    test("combines disabled features into one option", () => {
        let result = chromeBackend(["--disable-features=Translate", "--no-sandbox", "--disable-features=MediaRouter"]);

        expect(result).toMatchObject({
            argv: ["--no-sandbox", expect.stringMatching(/^--disable-features=.*Translate,MediaRouter$/)]
        });
    });
});

function serve() {
    return new Response(`<link rel="icon" href="data:,"><p></p><script>document.querySelector("p").textContent = navigator.userAgent</script>`, {
        headers: { "content-type": "text/html" }
    });
}
