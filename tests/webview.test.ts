import { afterAll, describe, expect, test } from "bun:test";
import { browser, button, click, expectVisible, open, reload, text } from "bushwhack";
import { webview } from "bushwhack/bun";
import { chromeBackend } from "../src/webview.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
// Chrome treats localhost and 127.0.0.1 as separate sites, so it moves between them to another process.
let partnerOrigin = "http://localhost:" + server.port;
let phone = { width: 390, height: 844, touch: true };
afterAll(() => server.stop(true));

describe("webview", () => {
    test("launches a browser with the options of each driver", async () => {
        let first = browser({ driver: webview({ args: ["--user-agent=First browser"] }), url: server.url.href });
        let second = browser({ driver: webview({ args: ["--user-agent=Second browser"] }), url: server.url.href });

        await first.run([expectVisible(text("First browser"))]);
        await second.run([expectVisible(text("Second browser"))]);
        await first.run([expectVisible(text("First browser"))]);
    }, 15000);

    test("lays pages out for the screen of each driver, even in a tab that had another", async () => {
        let desktop = browser({ driver: webview(), url: server.url.href + "screen" });
        let small = browser({ driver: webview({ screen: { width: 800, height: 600 } }), url: server.url.href + "screen" });
        let mobile = browser({ driver: webview({ screen: phone }), url: server.url.href + "screen" });

        await desktop.run([expectVisible(text("1280×900 landscape for a mouse"))]);
        await small.run([expectVisible(text("800×600 landscape for a mouse"))]);
        await mobile.run([expectVisible(text("390×844 portrait for touch"))]);
        await desktop.run([expectVisible(text("1280×900 landscape for a mouse"))]);
    }, 15000);

    test("keeps the screen after navigating", async () => {
        let sut = browser({ driver: webview({ screen: phone }), url: server.url.href + "screen", allowedOrigins: [partnerOrigin] });

        await sut.run([
            reload(), expectVisible(text("390×844 portrait for touch")),
            open(partnerOrigin + "/screen"), expectVisible(text("390×844 portrait for touch")), click(button("Press")), expectVisible(text("Pressed 1 by touch"))
        ]);
    }, 15000);

    test("taps on a touch screen and clicks on others", async () => {
        let desktop = browser({ driver: webview(), url: server.url.href + "screen" });
        let mobile = browser({ driver: webview({ screen: phone }), url: server.url.href + "screen" });
        let press = click(button("Press"));

        await mobile.run([press, expectVisible(text("Pressed 1 by touch")), press, press, expectVisible(text("Pressed 3 by touch"))]);
        await desktop.run([press, expectVisible(text("Pressed 1 by mouse"))]);
    }, 15000);

    test("clicks at the far edge of a large screen", async () => {
        let sut = browser({ driver: webview({ screen: { width: 2560, height: 1440 } }), url: server.url.href + "corner" });

        await sut.run([click(button("Press")), expectVisible(text("Pressed 1 by mouse"))]);
    }, 15000);

    test("taps where a page not made for phones is zoomed out", async () => {
        let sut = browser({ driver: webview({ screen: phone }), url: server.url.href + "wide" });

        await sut.run([click(button("Press")), expectVisible(text("Pressed 1 by touch"))]);
    }, 15000);

    test("gives concurrent runs their own screen", async () => {
        let desktop = browser({ driver: webview({ screen: { width: 800, height: 600 } }), url: server.url.href + "screen" });
        let mobile = browser({ driver: webview({ screen: phone }), url: server.url.href + "screen" });

        await Promise.all([
            desktop.run([click(button("Press")), expectVisible(text("Pressed 1 by mouse")), expectVisible(text("800×600 landscape for a mouse"))]),
            mobile.run([click(button("Press")), expectVisible(text("Pressed 1 by touch")), expectVisible(text("390×844 portrait for touch"))])
        ]);
    }, 15000);

    test("rejects a screen without a size", () => {
        expect(() => webview({ screen: { width: 0, height: 844 } })).toThrow("positive whole number");
    });
});

describe("chromeBackend", () => {
    test("combines disabled features into one option", () => {
        let result = chromeBackend(["--disable-features=Translate", "--no-sandbox", "--disable-features=MediaRouter"]);

        expect(result).toMatchObject({
            argv: ["--no-sandbox", expect.stringMatching(/^--disable-features=.*Translate,MediaRouter$/)]
        });
    });
});

function serve(request: Request) {
    let { pathname: path } = new URL(request.url);
    if (path != "/")
        return new Response(`
            <!doctype html>
            <link rel="icon" href="data:,">
            ${path == "/screen" ? '<meta name="viewport" content="width=device-width">' : ""}
            <p id="screen"></p><p id="press"></p>
            <button style="${path == "/corner" ? "position: fixed; right: 0; bottom: 0" : "margin: 200px 0 0 250px"}" onclick="press(event)">Press</button>
            <script>
                let presses = 0;
                let press = event => document.querySelector("#press").textContent = "Pressed " + ++presses + " by " + event.pointerType;
                let input = matchMedia("(pointer: coarse) and (hover: none)").matches && "ontouchstart" in window ? "touch" : "a mouse";
                document.querySelector("#screen").textContent = innerWidth + "×" + innerHeight + (screen.width < innerWidth ? " off" : "") + " " + screen.orientation.type.split("-")[0] + " for " + input;
            </script>`, { headers: { "content-type": "text/html; charset=utf-8" } });

    return new Response(`<link rel="icon" href="data:,"><p></p><script>document.querySelector("p").textContent = navigator.userAgent</script>`, {
        headers: { "content-type": "text/html" }
    });
}
