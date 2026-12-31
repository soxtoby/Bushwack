import { afterAll, describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import {
    always, back, browser, button, click, expectState, expectVisible, type Failure, field, fill, hasValue, hidden, link, noConsoleErrors, noFailedRequests, open, reload,
    rule, text
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { capture } from "./capture.js";

let partner = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => page("<p>Partner</p>") });
let partnerOrigin = "http://localhost:" + partner.port;
let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();

afterAll(() => {
    server.stop(true);
    partner.stop(true);
});

describe("reload", () => {
    test("keeps stored data and cookies within a run but not between runs", async () => {
        let sut = browser({ driver, url: url + "visits" });
        let steps = [expectVisible(text("1 stored, 1 in cookies")), reload(), expectVisible(text("2 stored, 2 in cookies"))];

        await sut.run(steps);
        await sut.run(steps);
    });

    test("does not let the old page meet an expectation", async () => {
        let sut = browser({ driver, url: url + "draft", timeoutMs: 1000 });

        let result = sut.run([fill(field("Title"), "Daiquiri"), expectState(hasValue(field("Title"), "Daiquiri")), reload(), expectState(hasValue(field("Title"), "Daiquiri"))]);

        await expect(result).rejects.toThrow('Expected {"kind":"value"');
    });

    test("does not take an element that has yet to render again as hidden", async () => {
        let sut = browser({ driver, url: url + "late", timeoutMs: 1000 });

        let result = sut.run([expectVisible(text("Rendered")), reload(), expectState(hidden(text("Rendered")))]);

        await expect(result).rejects.toThrow('Expected {"kind":"hidden"');
    });

    test("meets an expectation that also held on the old page without waiting for quiet", async () => {
        let sut = browser({ driver, url: url + "late" });

        let result = await sut.run([expectVisible(text("Rendered")), reload(), expectVisible(text("Rendered"))]);

        expect(result.runs[0]!.frames.at(-1)).toMatchObject({ label: "Expect visible Rendered", waitedForQuiet: false });
    });

    test("waits for the page to finish loading", async () => {
        let sut = browser({ driver, url: url + "scripted" });

        await sut.run([expectVisible(text("Ready")), reload(), click(button("Go")), expectVisible(text("Went"))]);
    });

    test("waits for requests the last action made", async () => {
        let sut = browser({ driver, url: url + "save" });

        await sut.run([click(button("Save")), reload(), expectVisible(text("Saved"))]);
    });

    test("leaves a page that asks to confirm leaving", async () => {
        let sut = browser({ driver, url: url + "guarded" });

        await sut.run([click(button("Edit")), expectVisible(text("Unsaved")), reload(), expectState(hidden(text("Unsaved")))]);
    });

    test("fails if the server has stopped", async () => {
        let stopping = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => page(`<p>Running</p>`) });
        let sut = browser({ driver, url: stopping.url.href, resolve: async action => (await stopping.stop(true), action) });

        let result = sut.run([click(text("Running")), reload()]);

        await expect(result).rejects.toThrow("Could not load " + stopping.url.href);
    });
});

describe("back", () => {
    test("returns to the previous document", async () => {
        let sut = browser({ driver, url });

        let result = await sut.run([click(link("Second")), expectVisible(text("Second page")), back(), expectVisible(text("First page"))]);

        expect(result.runs[0]!.frames.at(-1)!.url).toBe(url);
    });

    test("does not let the page it left meet an expectation", async () => {
        let sut = browser({ driver, url, timeoutMs: 1000 });

        let result = sut.run([click(link("Second")), expectVisible(text("Second page")), back(), expectVisible(text("Second page"))]);

        await expect(result).rejects.toThrow('Expected {"kind":"visible"');
    });

    test("undoes a change of address within a document", async () => {
        let sut = browser({ driver, url: url + "app" });

        let result = await sut.run([click(button("Details")), expectVisible(text("Showing /details")), back(), expectVisible(text("Showing /app"))]);

        expect(result.runs[0]!.frames.at(-1)!.url).toBe(url + "app");
    });

    test("fails if there is no earlier page", async () => {
        let sut = browser({ driver, url });

        await expect(sut.run([back()])).rejects.toThrow("There is no earlier page to go back to");
    });
});

describe("open", () => {
    test("resolves the address against the app's and keeps stored data", async () => {
        let sut = browser({ driver, url: url + "visits" });

        let result = await sut.run([open("/visits?again"), expectVisible(text("2 stored, 2 in cookies"))]);

        expect(result.runs[0]!.steps[0]).toEqual({ kind: "open", url: "/visits?again" });
        expect(result.runs[0]!.frames.map(frame => frame.label)).toEqual(["Open page", "Open /visits?again", "Expect visible 2 stored, 2 in cookies"]);
    });

    test("moves within a document if only the fragment changes", async () => {
        let sut = browser({ driver, url: url + "app" });

        await sut.run([open("#part"), expectVisible(text("Showing /app#part")), back(), expectVisible(text("Showing /app"))]);
    });

    test("leaves a page that asks to confirm leaving", async () => {
        let sut = browser({ driver, url: url + "guarded" });

        await sut.run([click(button("Edit")), expectVisible(text("Unsaved")), open("/"), expectVisible(text("First page"))]);
    });

    test("opens an allowed origin", async () => {
        let sut = browser({ driver, url, allowedOrigins: [partnerOrigin] });

        await sut.run([open(partnerOrigin), expectVisible(text("Partner")), back(), expectVisible(text("First page"))]);
    });

    test("rejects an origin that is not allowed", async () => {
        let sut = browser({ driver, url });

        await expect(sut.run([open(partnerOrigin)])).rejects.toThrow("its origin is not in allowedOrigins");
    });

    test("fails if the address does not lead to a page", async () => {
        let sut = browser({ driver, url });

        await expect(sut.run([open("/nothing")])).rejects.toThrow("Could not load " + url + "nothing");
        await sut.run([expectVisible(text("First page"))]);
    });
});

describe("a navigation step", () => {
    test("keeps rules running on the new page", async () => {
        let sut = browser({ driver, url, rules: [rule("Stay on the first page", always(state => !state.text.includes("Second page")))] });

        await expect(sut.run([open("/second")])).rejects.toThrow("Stay on the first page");
    });

    test("shrinks and replays like any other", async () => {
        let sut = browser({ driver, url: url + "forgetful", rules: [noConsoleErrors] });
        let steps = fc.array(fc.constantFrom(click(button("Count")), reload()), { maxLength: 8 });

        let failure: Failure = await capture(sut.run(steps, { seed: 1 }));

        expect(failure.trace.steps).toEqual([click(button("Count")), reload()]);
        expect(failure.message).toContain('ui.replay([{"kind":"click","target":{"by":"role","value":"button","options":{"name":"Count"}}},{"kind":"reload"}])');
        await expect(sut.replay(JSON.parse(JSON.stringify(failure.trace.steps)))).rejects.toThrow("Lost count");
    }, 30000);

    test("shrinks and replays when exploration makes it", async () => {
        let sut = browser({ driver, url: url + "forgetful", rules: [noConsoleErrors] });

        let failure = await capture(sut.explore({ steps: 30, reloads: true, seed: 1 }));

        expect(failure.trace.steps).toEqual([click(button("Count")), reload()]);
        await expect(sut.replay(failure.trace)).rejects.toThrow("Lost count");
    }, 30000);

    test("works in setup", async () => {
        let sut = browser({ driver, url });

        let result = await sut.explore({ setup: [open("/app"), reload()], steps: 1 });

        expect(result.runs[0]!.steps).toEqual([open("/app"), reload(), click(button("Details"))]);
    });
});

describe("a page that navigates by itself", () => {
    test("settles even if a request was still running", async () => {
        let sut = browser({ driver, url: url + "polling", rules: [noFailedRequests] });

        await sut.run([click(button("Leave")), expectVisible(text("First page"))]);
    });
});

async function serve(request: Request) {
    let { pathname: path } = new URL(request.url);
    switch (path) {
        case "/": return page(`<p>First page</p><a href="/second">Second</a>`);
        case "/second": return page(`<p>Second page</p>`);
        case "/nothing": return new Response(null, { status: 204 });
        case "/hang":
            await Bun.sleep(5000);
            return new Response();
        case "/slow.js":
            await Bun.sleep(150);
            return new Response(`let output = document.querySelector("p"); output.textContent = "Ready"; document.querySelector("button").onclick = () => output.textContent = "Went"`, {
                headers: { "Content-Type": "text/javascript" }
            });
        case "/store":
            await Bun.sleep(150);
            return new Response(null, { headers: { "Set-Cookie": "saved=1" } });
        case "/visits": return page(`
            <p></p>
            <script>
                localStorage.visits = Number(localStorage.visits ?? 0) + 1;
                document.cookie = "visits=" + (Number(document.cookie.split("=")[1] ?? 0) + 1);
                document.querySelector("p").textContent = localStorage.visits + " stored, " + document.cookie.split("=")[1] + " in cookies";
            </script>`);
        case "/draft": return page(`<label>Title<input autocomplete="off"></label>`);
        case "/late": return page(`<p></p><script>setTimeout(() => document.querySelector("p").textContent = "Rendered", 20)</script>`);
        case "/scripted": return page(`<p></p><button>Go</button><script defer src="/slow.js"></script>`);
        case "/save": return page(`
            <button onclick="fetch('/store')">Save</button><p></p>
            <script>if (document.cookie.includes("saved")) document.querySelector("p").textContent = "Saved"</script>`);
        case "/guarded": return page(`<button onclick="document.querySelector('p').textContent = 'Unsaved'; window.addEventListener('beforeunload', event => event.preventDefault())">Edit</button><p></p>`);
        case "/app": return page(`
            <button onclick="history.pushState({}, '', '/details'); show()">Details</button><p></p>
            <script>
                let show = () => document.querySelector("p").textContent = "Showing " + location.pathname + location.hash;
                addEventListener("popstate", () => setTimeout(show, 30));
                show();
            </script>`);
        case "/forgetful": return page(`
            <button onclick="sessionStorage.counted = 1">Count</button>
            <script>if (sessionStorage.counted) console.error("Lost count")</script>`);
        default: return page(`<button onclick="fetch('/hang'); setTimeout(() => location.href = '/', 50)">Leave</button>`);
    }
}

function page(body: string) {
    return new Response("<!doctype html><title>Navigation</title><link rel=icon href=data:,>" + body, { headers: { "Content-Type": "text/html" } });
}
