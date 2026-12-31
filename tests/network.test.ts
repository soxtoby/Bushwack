import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
    always, browser, button, click, expectPage, expectVisible, link, noFailedRequests, offline, online, open, reload, respond, rule, text
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { matchesRequest } from "../src/respond.js";
import { capture } from "./capture.js";

let requests: string[] = [];
let partner = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: servePartner });
let partnerOrigin = "http://localhost:" + partner.port;
let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let load = click(button("Load"));
let isCached = () => navigator.serviceWorker.controller != null;

beforeEach(() => {
    requests = [];
});
afterAll(() => {
    server.stop(true);
    partner.stop(true);
});

describe("offline", () => {
    let sut = browser({ driver, url, rules: [noFailedRequests], timeoutMs: 2000 });

    test("fails requests until the browser is online again", async () => {
        await sut.run([
            offline(), expectVisible(text("Offline")), load, expectVisible(text("Failed")),
            online(), expectVisible(text("Online")), load, expectVisible(text("Loaded from server"))
        ]);
    });

    test("reloads an app from its service worker without reaching the server", async () => {
        await sut.run([
            open("/worker"), expectPage("the app to be cached", isCached),
            offline(), reload(), expectVisible(text("Offline")), load, expectVisible(text("Failed"))
        ]);

        expect(requests.filter(path => path == "/worker")).toHaveLength(2);
        expect(requests).not.toContain("/api/drinks");
    });

    test("fails a run whose app cannot load without a connection", async () => {
        await expect(sut.run([offline(), reload()])).rejects.toThrow("Could not load");
        await expect(sut.run([offline(), click(link("Elsewhere")), expectVisible(text("Online"))])).rejects.toThrow("could not be loaded");
    });

    test("does not last into the next run", async () => {
        await sut.run([offline(), expectVisible(text("Offline"))]);
        await sut.run([expectVisible(text("Online")), load, expectVisible(text("Loaded from server"))]);
    });
});

describe("a respond step", () => {
    let sut = browser({ driver, url, rules: [noFailedRequests], timeoutMs: 2000 });

    test("answers in place of the server until told to stop", async () => {
        await sut.run([
            respond("/api/drinks", { json: { from: "step" } }), load, expectVisible(text("Loaded from step")),
            respond("/api/drinks", { status: 503 }), load, expectVisible(text("Refused with 503")),
            respond("/api/drinks", { failed: true }), load, expectVisible(text("Failed"))
        ]);
        expect(requests).not.toContain("/api/drinks");

        await sut.run([respond("/api/drinks", { status: 503 }), respond("/api/drinks"), load, expectVisible(text("Loaded from server"))]);
    });

    test("answers only the method it names", async () => {
        await sut.run([respond("POST /api/*", { status: 500 }), load, expectVisible(text("Loaded from server"))]);
    });

    test("answers requests that a service worker passes on", async () => {
        await sut.run([
            open("/worker"), expectPage("the app to be cached", isCached),
            respond("/api/drinks", { json: { from: "step" } }), load, expectVisible(text("Loaded from step"))
        ]);
    });

    test("answers requests to an origin the page cannot reach", async () => {
        await sut.run([respond(partnerOrigin + "/*", { json: { from: "fake partner" } }), click(button("Ask partner")), expectVisible(text("Loaded from fake partner"))]);

        expect(requests).not.toContain("partner");
    });

    test("still blocks other origins", async () => {
        let result = sut.run([respond("/api/drinks", { status: 503 }), click(button("Ask partner")), expectVisible(text("Failed"))]);

        await expect(result).rejects.toThrow("Blocked " + partnerOrigin + "/drinks because its origin is not in allowedOrigins");
    });

    test("replays from the failure's own steps", async () => {
        let failing = browser({ driver, url, rules: [rule("Loads", always(state => !state.text.includes("Refused")))] });

        let failure = await capture(failing.run([respond("/api/drinks", { status: 503 }), load, expectVisible(text("Never"))]));

        expect(failure.message).toContain("\nFake /api/drinks\nClick Load\n");
        await expect(failing.replay(JSON.parse(JSON.stringify(failure.trace.steps)))).rejects.toThrow("Loads");
    });

    test("rejects something that is not a request", () => {
        expect(() => respond("api/drinks")).toThrow('such as "POST /api/orders"');
    });
});

describe("a respond function", () => {
    test("answers from the request, and lets others through", async () => {
        let sut = browser({
            driver, url, rules: [noFailedRequests],
            async respond(request) {
                if (request.method == "POST")
                    return Response.json({ from: "order for " + (await request.json()).drink });
            }
        });

        await sut.run([click(button("Order")), expectVisible(text("Loaded from order for Paloma")), load, expectVisible(text("Loaded from server"))]);
    });

    test("can stand in for a whole server, in tabs that run at once", async () => {
        let page = () => new Response(appPage(), { headers: { "content-type": "text/html" } });
        let respondAs = (from: string) => (request: Request) => request.url.endsWith("/api/drinks") ? Response.json({ from }) : page();
        let suts = ["first", "second"].map(from => ({ from, sut: browser({ driver, url: "http://nowhere.test/", respond: respondAs(from) }) }));

        await Promise.all(suts.map(({ from, sut }) => sut.run([load, expectVisible(text("Loaded from " + from)), reload(), load, expectVisible(text("Loaded from " + from))])));
    });

    test("gives way to a step", async () => {
        let sut = browser({ driver, url, respond: request => request.url.endsWith("/api/drinks") ? Response.json({ from: "function" }) : undefined });

        await sut.run([
            load, expectVisible(text("Loaded from function")), respond("/api/drinks", { status: 503 }), load, expectVisible(text("Refused with 503")),
            respond("/api/drinks"), load, expectVisible(text("Loaded from function"))
        ]);
    });

    test("can fail a request, which counts against the app", async () => {
        let sut = browser({ driver, url, rules: [noFailedRequests], respond: request => request.url.endsWith("/api/drinks") ? Response.error() : undefined });

        await expect(sut.run([load, expectVisible(text("Failed"))])).rejects.toThrow("No failed requests");
    });

    test("fails the run if it throws", async () => {
        let sut = browser({ driver, url, respond: () => { throw new Error("No answer"); } });

        await expect(sut.run([])).rejects.toThrow("The respond function failed: No answer");
    });

    test("is not asked by the next run in the same tab", async () => {
        let faked = browser({ driver, url, respond: request => request.url.endsWith("/api/drinks") ? Response.json({ from: "function" }) : undefined });
        let sut = browser({ driver, url });

        await faked.run([load, expectVisible(text("Loaded from function"))]);
        await sut.run([load, expectVisible(text("Loaded from server"))]);
    });
});

describe("exploration", () => {
    let network = [offline(), respond("/api/drinks", { status: 503 }), respond("/api/drinks", { status: 429 })];

    test("changes the network and back again", async () => {
        let sut = browser({ driver, url, rules: [noFailedRequests] });

        let result = await sut.explore({ steps: 60, seed: 3, network: network.slice(0, 2), exclude: [link("Elsewhere"), button("Ask partner")] });

        let changes = result.runs[0]!.frames.map(frame => frame.label).filter(label => /^(Go|Fake|Stop)/.test(label));
        expect(new Set(changes)).toEqual(new Set(["Go offline", "Go online", "Fake /api/drinks · 503", "Stop faking /api/drinks"]));
        expect(result.runs[0]!.steps).toHaveLength(60);
    }, 15000);

    test("reduces a failure to the change that causes it", async () => {
        let sut = browser({ driver, url, rules: [rule("Never refused", always(state => !state.text.includes("Refused with 429")))] });

        let failure = await capture(sut.explore({ steps: 30, runs: 5, seed: 1, network, exclude: [link("Elsewhere"), button("Ask partner")] }));

        expect(failure.trace.steps).toEqual([respond("/api/drinks", { status: 429 }), load]);
    }, 30000);

    test("asks a respond function during every walk", async () => {
        let isFake = rule("Is fake", always(state => !state.text.includes("Loaded from server")));
        let sut = browser({ driver, url, rules: [isFake, noFailedRequests], respond: request => request.url.includes("/api/") ? Response.json({ from: "function" }) : undefined });

        let result = await sut.explore({ steps: 8, runs: 4, concurrency: 2, seed: 1, exclude: [link("Elsewhere"), button("Ask partner")] });

        expect(result.runs.map(run => run.steps.length)).toEqual([8, 8, 8, 8]);
        expect(requests.filter(path => path.startsWith("/api/"))).toEqual([]);
    }, 15000);
});

describe("matchesRequest", () => {
    let request = { method: "GET", url: "http://app.test/api/drinks/1?size=large" };

    for (let [pattern, expected] of [
        ["/api/drinks/1", true], ["/api/drinks/*", true], ["/api/drinks", false], ["GET /api/*", true], ["PUT /api/*", false],
        ["/api/drinks/1?size=large", true], ["/api/drinks/1?size=small", false], ["/api/drinks/1?size=*", true],
        ["http://app.test/api/*", true], ["http://other.test/api/*", false], ["*/drinks/*", true], ["/api.drinks/1", false]
    ] as const) {
        test(pattern + (expected ? " matches" : " does not match"), () => {
            expect(matchesRequest(pattern, request, "http://app.test/start")).toBe(expected);
        });
    }
});

function servePartner() {
    requests.push("partner");
    return Response.json({ from: "partner" }, { headers: { "access-control-allow-origin": "*" } });
}

function serve(request: Request) {
    let { pathname: path } = new URL(request.url);
    requests.push(path);
    if (path == "/api/drinks")
        return Response.json({ from: "server" });

    if (path == "/worker.js")
        return new Response(`
            oninstall = event => event.waitUntil(caches.open("app").then(cache => cache.add("/worker")).then(() => skipWaiting()));
            onactivate = event => event.waitUntil(clients.claim());
            onfetch = event => event.respondWith(fetch(event.request).catch(async error => await caches.match(event.request) ?? Promise.reject(error)));`,
            { headers: { "content-type": "text/javascript" } });

    return new Response(appPage(path == "/worker" ? 'navigator.serviceWorker.register("/worker.js")' : ""), { headers: { "content-type": "text/html" } });
}

function appPage(script = "") {
    return `
        <!doctype html>
        <link rel="icon" href="data:,">
        <p id="connection"></p><p id="result"></p>
        <button onclick="load('/api/drinks')">Load</button>
        <button onclick="load('/api/drinks', { method: 'POST', body: JSON.stringify({ drink: 'Paloma' }) })">Order</button>
        <button onclick="load('${partnerOrigin}/drinks', { method: 'PUT', headers: { 'x-kind': 'json' } })">Ask partner</button>
        <a href="/elsewhere">Elsewhere</a>
        <script>
            let show = (id, message) => document.querySelector(id).textContent = message;
            let showConnection = () => show("#connection", navigator.onLine ? "Online" : "Offline");
            ononline = onoffline = showConnection;
            showConnection();
            async function load(address, options) {
                show("#result", "Loading");
                try {
                    let response = await fetch(address, options);
                    show("#result", response.ok ? "Loaded from " + (await response.json()).from : "Refused with " + response.status);
                } catch {
                    show("#result", "Failed");
                }
            }
            ${script}
        </script>`;
}
