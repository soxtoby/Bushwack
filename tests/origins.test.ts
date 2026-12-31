import { afterAll, describe, expect, test } from "bun:test";
import { always, browser, button, click, expectVisible, noFailedRequests, rule, text } from "bushwhack";
import { webview } from "bushwhack/bun";

// Chrome treats localhost and 127.0.0.1 as separate sites.
let partner = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: servePartner });
let partnerOrigin = "http://localhost:" + partner.port;
let app = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serveApp });
let url = app.url.href;
let driver = webview();

afterAll(() => {
    app.stop(true);
    partner.stop(true);
});

describe("allowedOrigins", () => {
    test("explains why a request to another origin was blocked", async () => {
        let sut = browser({ driver, url, rules: [noFailedRequests] });

        let result = sut.run([click(button("Request")), expectVisible(text("Request failed"))]);

        await expect(result).rejects.toThrow("Blocked " + partnerOrigin + "/data because its origin is not in allowedOrigins");
    });

    test("names a blocked image", async () => {
        let sut = browser({ driver, url: url + "image", rules: [noFailedRequests] });

        let result = sut.run([]);

        await expect(result).rejects.toThrow("Blocked " + partnerOrigin + "/logo.svg");
    });

    test("lets overlapping runs reach a listed origin", async () => {
        let sut = browser({ driver, url, rules: [noFailedRequests], allowedOrigins: [partnerOrigin] });
        let steps = [click(button("Request")), expectVisible(text("Request succeeded"))];

        await Promise.all([sut.run(steps), sut.run(steps)]);
    });

    test("clears what an embedded page stored in the last run", async () => {
        let sut = browser({ driver, url: url + "embed", allowedOrigins: [partnerOrigin] });

        await sut.run([expectVisible(text("Frame visits: 1"))]);
        await sut.run([expectVisible(text("Frame visits: 1"))]);
    });

    test("follows a sign-in to another origin and back, starting fresh each time", async () => {
        let staysSignedOut = rule("Partner starts signed out", always(state => !state.text.includes("Partner visits: 2")));
        let sut = browser({ driver, url, rules: [staysSignedOut], allowedOrigins: [partnerOrigin] });
        let steps = [click(button("Sign in")), expectVisible(text("Partner visits: 1")), click(button("Return")), expectVisible(button("Request"))];

        await sut.run(steps);
        await sut.run(steps);
    });

    for (let address of ["https://*.example.com", "ftp://example.com"]) {
        test("rejects " + address, () => {
            expect(() => browser({ driver, url, allowedOrigins: [address] })).toThrow("full HTTP or HTTPS origins");
        });
    }
});

function serveApp(request: Request): Response {
    switch (new URL(request.url).pathname) {
        case "/image": return page(`<img src="${partnerOrigin}/logo.svg">`);
        case "/embed": return page(`
            <p></p>
            <script>onmessage = event => document.querySelector("p").textContent = "Frame visits: " + event.data</script>
            <iframe src="${partnerOrigin}/frame"></iframe>`);
        default: return page(`
            <button onclick="fetch('${partnerOrigin}/data').then(() => show('Request succeeded'), () => show('Request failed'))">Request</button>
            <button onclick="location.href='${partnerOrigin}/sign-in'">Sign in</button>
            <p></p>
            <script>let show = message => document.querySelector("p").textContent = message</script>`);
    }
}

function servePartner(request: Request): Response {
    let countVisits = "let visits = Number(localStorage.visits ?? 0) + Number(sessionStorage.visits ?? 0) + 1; localStorage.visits = sessionStorage.visits = 1;";
    switch (new URL(request.url).pathname) {
        case "/data": return Response.json({}, { headers: { "Access-Control-Allow-Origin": "*" } });
        case "/frame": return page(`<script>${countVisits} parent.postMessage(visits, "*")</script>`);
        default: return page(`
            <p></p>
            <button onclick="location.href='${url}'">Return</button>
            <script>${countVisits} document.querySelector("p").textContent = "Partner visits: " + visits</script>`);
    }
}

function page(body: string) {
    return new Response("<!doctype html><title>Origins</title><link rel=icon href=data:,>" + body, { headers: { "Content-Type": "text/html" } });
}
