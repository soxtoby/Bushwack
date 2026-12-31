import { afterAll, describe, expect, test, vi } from "bun:test";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import {
    after, always, browser, button, click, disabled, editable, eventually, expectState, expectVisible, field, fill,
    hasValue, hidden, htmlReport, never, next, noConsoleErrors, noFailedRequests, noPageErrors, readOnly, requestsExcept, role,
    link, press, rule, select, settled, type State, type Step, text, until, visible, when, within
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { chromeBackend } from "../src/webview.js";
import { capture } from "./capture.js";

// Each overlapping session launches a separate Chrome process.
vi.setConfig({ maxConcurrency: 2 });

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let save = button("Save");
let progress = role("progressbar");
let edit = [fill(field("First name"), "Ada"), click(save)];
let email = field("Email");
let lockEmail = [
    fill(email, "ada@example.test"), expectState(hasValue(email, "ada@example.test")), expectState(editable(email)),
    click(button("Lock")), expectState(readOnly(email))
];
let diagnostics = [noConsoleErrors, noPageErrors, noFailedRequests] as const;
let saving = rule("Save is disabled during progress", when(visible(progress), disabled(save)));
let rules = [
    ...diagnostics,
    rule("Save shows progress", after(click(save), eventually(visible(progress)).within(500))),
    saving,
    rule("Save completes", after(click(save), eventually(visible(text("Saved Ada"))).within(1000))),
    rule("Stay on site", always(state => state.url.startsWith(url))),
    rule("Cancel hides progress", after(click(button("Cancel")), next(hidden(progress))))
] as const;
let polls = 0;
afterAll(() => server.stop(true));

describe("browser", () => {
    test("rejects duplicate names across groups before running", () => {
        let extra = [rule("No console errors", always(visible(save)))];

        expect(() => browser({ driver, url, rules: [...diagnostics, ...extra] }))
            .toThrow('Duplicate rule name "No console errors"');
    });

    test("rejects blank rule names", () => {
        expect(() => browser({ driver, url, rules: [rule("  ", always(visible(save)))] }))
            .toThrow("non-empty name");
    });
});

describe("run", () => {
    test("captures a transient spinner, populated field and untriggered rules", async () => {
        let report = ".output/profile.html";
        let sut = browser({ driver, url, rules, report, capture: "always" });

        let result = await sut.run([...edit, expectVisible(text("Saved Ada"))]);

        let trace = result.runs[0]!;
        expect(trace.untriggered).toEqual(["Cancel hides progress"]);
        expect(trace.hits[saving.name]).toBeGreaterThan(0);
        expect(trace.frames[1]!.image).toStartWith("iVBOR");
        let html = await readFile(report, "utf8");
        expect(html).toContain("Saved Ada");
        expect(html).toContain(saving.name);
        expect(html).toContain("No console errors");
    });

    test("waits for outstanding rules after the final action", async () => {
        let sut = browser({ driver, url, rules: [
            rule("Transition", after(click(save), next(visible(progress)))),
            rule("Remains disabled", after(click(save), until(disabled(save), visible(text("Saved Ada"))).within(1000))),
            rule("Finished", after(click(save), eventually(visible(text("Saved Ada"))).within(1000)))
        ] });

        await sut.run(edit);
    });

    test("fails if the loading indicator is missing", async () => {
        let sut = browser({ driver, url: url + "broken", rules });

        await expect(sut.run(edit)).rejects.toThrow("Save shows progress — eventually timed out");
    });

    test("detects a transient forbidden state", async () => {
        let sut = browser({ driver, url, rules: [rule("Progress is forbidden", never(visible(progress)))] });

        await expect(sut.run(edit)).rejects.toThrow("forbidden");
    });

    test("keeps checking after full document navigation", async () => {
        let sut = browser({ driver, url, rules: [
            rule("Navigated", after(click(link("More")), eventually(visible(button("Edit"))).within(1500)))
        ] });

        await sut.run([click(link("More")), click(button("Edit")), expectVisible(field("Name"))]);
    });

    test("observes unchanged state and supports keyboard and select actions", async () => {
        let sut = browser({ driver, url, rules: [
            rule("Unchanged", after(click(button("Store")), next(visible(save))))
        ] });

        await sut.run([
            click(button("Store")),
            select(field("Color"), "blue"), expectVisible(text("Selected blue")),
            press(field("First name"), "Enter"), expectVisible(text("Pressed Enter"))
        ]);
    });

    for (let [label, rule, message] of [
        ["Log", noConsoleErrors, "Bad log"], ["Crash", noPageErrors, "Bad script"], ["Request", noFailedRequests, "503"]
    ] as const) {
        test("reports " + label + " diagnostics", async () => {
            let sut = browser({ driver, url, rules: [rule] });

            let failure = await capture(sut.run([click(button(label))]));
            expect(failure.trace.violation?.rule).toBe(rule.name);
            expect(failure.trace.failure).toStartWith(rule.name + " — ");
            expect(failure.trace.failure).toContain(message);
        });
    }

    test("accepts a read-only field holding the value expected at run time", async () => {
        let lockedValue = rule("Locked email keeps its address", when(readOnly(email), hasValue(email, () => "ada@example.test")));
        let sut = browser({ driver, url: url + "fields", rules: [lockedValue] });

        let result = await sut.run(lockEmail);

        expect(result.runs[0]!.hits[lockedValue.name]).toBeGreaterThan(0);
    });

    test("reports a read-only field holding another value", async () => {
        let lockedValue = rule("Locked email keeps its address", when(readOnly(email), hasValue(email, () => "grace@example.test")));
        let sut = browser({ driver, url: url + "fields", rules: [lockedValue] });

        let failure = await capture(sut.run(lockEmail));

        expect(failure.trace.violation?.rule).toBe(lockedValue.name);
        expect(failure.trace.frames.at(-1)!.label).toBe("Click Lock");
    });

    test("starts a requirement once when its trigger becomes true", async () => {
        let renders = rule("Navigation renders", when(state => state.url.includes("/next"), eventually(visible(text("Arrived"))).within(1000)));
        let sut = browser({ driver, url: url + "route", rules: [renders] });

        let result = await sut.run([click(button("Go")), expectVisible(text("Arrived"))]);

        expect(result.runs[0]!.hits[renders.name]).toBe(1);
    });

    test("checks a triggered next requirement at the observation after its trigger", async () => {
        let navigated: State | undefined;
        let arrives = rule("Arrival is checked after navigating", when(
            state => state.url.includes("/next") && !!(navigated ??= state),
            next(state => state != navigated)
        ));
        let sut = browser({ driver, url: url + "route", rules: [arrives] });

        let result = await sut.run([click(button("Go")), expectVisible(text("Arrived"))]);

        expect(result.runs[0]!.hits[arrives.name]).toBe(1);
    });

    test("fails if a triggered requirement is not met in time", async () => {
        let renders = rule("Navigation renders", when(state => state.url.includes("/next"), eventually(visible(text("Arrived"))).within(300)));
        let sut = browser({ driver, url: url + "route?stuck", rules: [renders] });

        await expect(sut.run([click(button("Go"))])).rejects.toThrow("Navigation renders — eventually timed out");
    });

    test("reads from the page in a settled check", async () => {
        let reachable = rule("Script is reachable", settled(async (_, page) =>
            await page.read(async path => (await fetch(path)).status, "/slow.js") == 200));
        let sut = browser({ driver, url, rules: [reachable] });

        let result = await sut.run([expectVisible(save), click(save), expectVisible(text("Saved"))]);

        expect(result.runs[0]!.hits[reachable.name]).toBeGreaterThanOrEqual(2);
    });

    test("clicks a button once it stops moving", async () => {
        let sut = browser({ driver, url: url + "motion", rules: [] });

        await sut.run([click(button("Open")), click(button("Confirm")), expectVisible(text("Confirmed"))]);
    });

    test("clicks a button once it is the only match", async () => {
        let sut = browser({ driver, url: url + "motion", rules: [] });

        await sut.run([click(button("Swap")), click(button("Next")), expectVisible(text("Went next"))]);
    });

    test("clicks a button once the page's scripts have run", async () => {
        let sut = browser({ driver, url: url + "scripted" });

        await sut.run([click(button("Go")), expectVisible(text("Went"))]);
    });

    test("clicks a button while an image is still loading", async () => {
        let sut = browser({ driver, url: url + "picture" });

        await sut.run([click(button("Go")), expectVisible(text("Went before the picture"))]);
    });

    test("clicks a button that takes a while to become enabled, given a long timeout", async () => {
        let sut = browser({ driver, url: url + "enabling?3500", timeoutMs: 10_000 });

        await sut.run([click(button("Submit")), expectVisible(text("Submitted"))]);
    });

    test("fails if a button is not enabled within a short timeout", async () => {
        let sut = browser({ driver, url: url + "enabling?2000", timeoutMs: 500 });

        await expect(sut.run([click(button("Submit"))])).rejects.toThrow("No actionable match");
    });

    test("fills a field once it becomes editable", async () => {
        let sut = browser({ driver, url: url + "motion", rules: [] });

        await sut.run([click(button("Unlock")), fill(email, "ada@example.test"), expectState(hasValue(email, "ada@example.test"))]);
    });

    test("types the resolved value and records the scripted one", async () => {
        let scripted = fill(field("First name"), "current name");
        let sut = browser({ driver, url, resolve: action => action.kind == "fill" ? { ...action, value: "Grace" } : action });

        let result = await sut.run([scripted, click(save), expectVisible(text("Saved Grace"))]);

        expect(result.runs[0]!.steps[0]).toEqual(scripted);
    });

    test("passes the scenario to reset and the steps so far to predicates", async () => {
        let planned: readonly Step[] = [];
        let stepCounts = new Set<number>();
        let sut = browser({
            driver, url, reset(steps) { planned = steps; },
            rules: [rule("Counts steps", always((_, steps) => !!stepCounts.add(steps.length)))]
        });

        await sut.run(edit);

        expect(planned).toEqual(edit);
        expect([...stepCounts]).toEqual([0, 1, 2]);
    });

    test("allows expected HTTP responses", async () => {
        let sut = browser({ driver, url, rules: [requestsExcept(event => event.status == 503)] });

        await sut.run([click(button("Request"))]);
    });

    test("restarts browser and resets fixture between generated cases", async () => {
        let resets = 0;
        let sut = browser({ driver, url, reset() { resets++; }, rules: [rule("Isolated", never(visible(text("Dirty"))))] });

        let result = await sut.run(fc.constant([click(within(role("main"), button("Store")))]), { runs: 2 });

        expect(result.runs.length).toBe(2);
        expect(resets).toBe(2);
    });

    test("starts each run with nothing left by the last", async () => {
        let sut = browser({ driver, url: url + "traces" });
        let clean = expectVisible(text("0 stored, 2 pages, unnamed"));

        await sut.run(fc.constant([clean, click(button("Leave traces")), expectVisible(text("4 stored, 3 pages, named"))]), { runs: 3 });
    });

    test("stops the last page's requests before the next run opens", async () => {
        let sut = browser({ driver, url: url + "polling" });

        await sut.run([expectVisible(text("Polled"))]);
        await browser({ driver, url }).run([expectVisible(save)]);

        let pollsBefore = polls;
        await Bun.sleep(200);

        expect(pollsBefore).toBeGreaterThan(0);
        expect(polls).toBe(pollsBefore);
    });

    test("opens the next run after a page that asks to confirm leaving", async () => {
        let sut = browser({ driver, url: url + "confirm" });

        await sut.run(fc.constant([click(button("Edit")), expectVisible(text("Unsaved"))]), { runs: 2 });
    });

    test("opens the next run after a page that hangs as it leaves", async () => {
        let sut = browser({ driver, url: url + "confirm" });

        await sut.run(fc.constant([click(button("Stick")), expectVisible(text("Stuck"))]), { runs: 2 });
    }, 15000);

    test("isolates storage and cookies across overlapping sessions on the same origin", async () => {
        let first = await driver.connect();
        let second = await webview().connect();
        let watch = { conditions: [], locators: [] };
        try {
            await first.open(url + "storage?first", watch, [], {});
            await first.perform(click(button("Store")), 3000);
            await second.open(url + "storage?second", watch, [], {});
            await second.perform(click(button("Check")), 3000);
            expect((await second.read(false)).observations.at(-1)?.text).toContain("empty / empty");

            await second.perform(click(button("Store")), 3000);
            await first.perform(click(button("Check")), 3000);
            expect((await first.read(false)).observations.at(-1)?.text).toContain("first / token=first");
        } finally {
            await second.close();
            await first.close();
        }
    });

    test("replays a failure with screenshots and reports its exact steps", async () => {
        let sut = browser({ driver, url, rules: [noConsoleErrors], report: ".output/capture.html" });
        let steps = [fill(field("First name"), "Ada"), click(button("Log"))];

        let failure = await capture(sut.run(steps));

        let [original, replay] = failure.result.runs;
        expect(original!.frames.map(frame => !!frame.image)).toEqual([false, false, true]);
        expect(replay!.frames.map(frame => !!frame.image)).toEqual([true, true, true]);
        expect(failure.trace).toBe(replay!);
        expect(failure.message).toContain("await ui.replay(" + JSON.stringify(steps) + ");");
    }, 15000);

    test("keeps the original failure if its replay passes", async () => {
        let attempts = 0;
        let sut = browser({
            driver, url, reset() { attempts++; }, report: ".output/unconfirmed.html",
            rules: [rule("Fails once", always(() => attempts > 1))]
        });

        let failure = await capture(sut.run([click(save)]));

        expect(failure.trace).toBe(failure.result.runs[0]!);
        expect(failure.result.runs.map(run => !!run.failure)).toEqual([true, false]);
    }, 15000);

    test("shrinks generated input to reproduce the same error", async () => {
        let sut = browser({ driver, url, rules: [noConsoleErrors] });

        let failure = await capture(sut.run(fc.integer({ min: 1, max: 100 }).map(value =>
            [fill(field("First name"), String(value)), click(button("Log"))]), { seed: 42 }));

        expect(failure.trace.steps[0]).toEqual(fill(field("First name"), "1"));
        expect(failure.result.runs.length).toBeGreaterThan(1);
    }, 30000);
});

test("a shared report opens the replayed failure and switches screenshots, checks and replay steps together", async () => {
    let report = htmlReport(".output/browser.html", "Browser checks");
    let profile = browser({ driver, url, report: report.scenario("Edit </script>") });
    let broken = browser({ driver, url, rules: [noConsoleErrors], report: report.scenario("Logging") });
    let attempts = 0;
    let flaky = browser({
        driver, url, reset() { attempts++; }, report: report.scenario("Flaky"),
        rules: [rule("Fails once", always(() => attempts > 1))]
    });
    await profile.run([...edit, ...Array.from({ length: 7 }, () => expectVisible(save))]);
    await capture(broken.run([click(button("Log"))]));
    await capture(flaky.run([click(save)]));
    await report.save();

    using view = new Bun.WebView({ width: 1000, height: 780, backend: chromeBackend([]) });
    await view.navigate(pathToFileURL(report.path).href);
    expect(await view.evaluate('document.querySelector("#scenario").textContent')).toBe("Logging");
    expect(await view.evaluate('document.querySelector("#checks .failed").textContent')).toBe("✕No console errors");
    expect(await view.evaluate('document.querySelector("#events").textContent')).toContain("Bad log");
    expect(await view.evaluate('document.querySelector("#attempts [aria-current=true]").textContent')).toBe("✕Replay with screenshots");
    expect(await view.evaluate('document.querySelector("#screen").hidden')).toBe(false);
    expect(await view.evaluate('document.querySelector("#unconfirmed").hidden')).toBe(true);
    await view.click("#scenarios button:last-child");
    expect(await view.evaluate('document.querySelector("#attempts [aria-current=true]").textContent')).toBe("✕Original failure");
    expect(await view.evaluate('document.querySelector("#unconfirmed").hidden')).toBe(false);
    await view.click("#scenarios button:first-child");
    expect(await view.evaluate('Array.from(document.querySelectorAll("#steps .label"), label => label.closest("button").querySelector(".mark").textContent + " " + label.textContent)')).toEqual(["4 Waited"]);
    await view.click("#steps button:nth-child(4)");
    expect(await view.evaluate('document.querySelector("#waited").hidden')).toBe(false);
    await view.scrollTo("#steps button:nth-child(10)");
    await view.click("#steps button:nth-child(10)");
    expect(await view.evaluate('document.querySelector("#scenario").textContent')).toBe("Edit </script>");
    expect(await view.evaluate('document.querySelector("#failure").hidden')).toBe(true);
    expect(await view.evaluate('document.querySelector("#screen").alt')).toContain("Step 10");
    expect(await view.evaluate('document.querySelector("#blank").hidden')).toBe(false);
    expect(await view.evaluate('document.querySelector("#waited").hidden')).toBe(true);
    expect(await view.evaluate('document.querySelector("#events").textContent')).toBe("");
    expect(await view.evaluate('document.querySelector("#code").textContent')).toContain("Ada");
    expect(await view.evaluate(`(() => {
        let number = document.createRange();
        number.selectNodeContents(document.querySelector("#steps [aria-current=true] .mark"));
        return number.getClientRects().length;
    })()`)).toBe(1);
}, 30000);

test("a report says which walk ended early", async () => {
    let report = htmlReport(".output/ended-early.html");
    let sut = browser({ driver, url: url + "opening", timeoutMs: 1000, report: report.scenario("Opening") });
    await sut.explore({ steps: 1 });
    await sut.explore({ steps: 1, exclude: [button("New recipe")] });
    await report.save();

    using view = new Bun.WebView({ width: 1000, height: 780, backend: chromeBackend([]) });
    await view.navigate(pathToFileURL(report.path).href);
    expect(await view.evaluate('document.querySelector("#ended").checkVisibility()')).toBe(false);
    await view.click("#scenarios button:last-child");
    expect(await view.evaluate('document.querySelector("#ended").checkVisibility()')).toBe(true);
}, 15000);

describe("explore", () => {
    test("discovers inputs and honors custom values and exclusions after setup", async () => {
        let sut = browser({ driver, url: url + "explore", rules: [noConsoleErrors] });

        let result = await sut.explore({
            setup: [click(button("Edit"))], steps: 1,
            inputs: [[field("Name"), fc.constant("Ada")]], exclude: [button("Log")]
        });

        expect(result.runs[0]!.steps[1]).toEqual(fill(field("Name"), "Ada"));
    });

    test("discovers an input named only by its accessible name", async () => {
        let sut = browser({ driver, url: url + "fields" });

        let result = await sut.explore({
            steps: 1, inputs: [[email, fc.constant("ada@example.test")]], exclude: [button("Lock")]
        });

        expect(result.runs[0]!.steps).toEqual([fill(email, "ada@example.test")]);
    });

    test("waits for controls that appear after a quiet delay", async () => {
        let sut = browser({ driver, url: url + "opening" });

        let result = await sut.explore({ steps: 1 });

        expect(result.runs[0]!.steps).toEqual([click(button("New recipe"))]);
    });

    test("waits for a dialog to fade in over a hidden page", async () => {
        let sut = browser({ driver, url: url + "fade" });

        let result = await sut.explore({ steps: 2 });

        expect(result.runs[0]!.steps).toEqual([click(button("Delete recipe")), click(button("Confirm"))]);
    });

    test("leaves alone what a dialog covers", async () => {
        for (let search of ["?marked", ""]) {
            let sut = browser({ driver, url: url + "covered" + search, timeoutMs: 1000 });

            let result = await sut.explore({ setup: [click(button("Discard draft"))], steps: 6, seed: 1 });

            expect(result.runs[0]!.steps.slice(1)).toEqual(Array(6).fill(click(button("Keep editing"))));
        }
    });

    test("minimizes the concrete trace and replays from disk", async () => {
        let report = ".output/failure.html";
        let sut = browser({ driver, url: url + "explore", rules: [noConsoleErrors], report });

        let failure = await capture(sut.explore({ setup: [click(button("Edit"))], steps: 3, seed: 42 }));
        let steps = JSON.parse(await readFile(report + ".json", "utf8"));

        expect(steps).toEqual(failure.trace.steps);
        expect(steps).toHaveLength(2);
        expect(failure.result.runs[failure.trace.replayedRunIndex!]!.steps).toEqual(steps);
        let replay = browser({ driver, url: url + "explore", rules: [noConsoleErrors] });
        await expect(replay.replay(steps)).rejects.toThrow("No console errors — Bad log");
    }, 30000);
});

async function serve(request: Request) {
    let { pathname: path, search } = new URL(request.url);
    if (path == "/slow.js") {
        await Bun.sleep(150);
        return new Response("", { headers: { "content-type": "text/javascript" } });
    }

    if (path == "/poll") {
        polls++;
        return new Response();
    }

    if (path == "/handlers.js") {
        await Bun.sleep(150);
        return new Response("document.querySelector('button').onclick = () => document.querySelector('p').textContent='Went'", { headers: { "content-type": "text/javascript" } });
    }

    if (path == "/scripted")
        return new Response('<button>Go</button><p></p><script type="module" src="/handlers.js"></script>', { headers: { "content-type": "text/html" } });

    if (path == "/picture.svg") {
        await Bun.sleep(1000);
        return new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", { headers: { "content-type": "image/svg+xml" } });
    }

    if (path == "/picture")
        return new Response(`
            <button onclick="document.querySelector('p').textContent=document.readyState == 'complete' ? 'Went after the picture' : 'Went before the picture'">Go</button>
            <p></p><img src="/picture.svg">`, { headers: { "content-type": "text/html" } });

    if (path == "/polling")
        return new Response("<p></p><script>setInterval(() => fetch('/poll').then(() => document.querySelector('p').textContent='Polled'), 60)</script>", { headers: { "content-type": "text/html" } });

    if (path == "/traces")
        return new Response(`
            <button onclick="localStorage.a=1;sessionStorage.a=1;document.cookie='a=1';window.name='named';history.pushState({}, '', '/traces');indexedDB.open('a').onsuccess=show">Leave traces</button>
            <p></p>
            <script>
                async function show() {
                    let databases = await indexedDB.databases();
                    let stored = localStorage.length + sessionStorage.length + document.cookie.split("=").length - 1 + databases.length;
                    document.querySelector("p").textContent = stored + " stored, " + history.length + " pages, " + (window.name || "unnamed");
                }
                show();
            </script>`, { headers: { "content-type": "text/html" } });

    if (path == "/confirm")
        return new Response(`
            <button onclick="document.querySelector('p').textContent='Unsaved';window.addEventListener('beforeunload', event => event.preventDefault())">Edit</button>
            <button onclick="document.querySelector('p').textContent='Stuck';window.stop=() => { while (true); }">Stick</button>
            <p></p>`, { headers: { "content-type": "text/html" } });

    if (path == "/fail")
        return new Response("Unavailable", { status: 503 });

    if (path == "/storage")
        return new Response(`
            <button onclick="localStorage.item=location.search.slice(1);document.cookie='token='+localStorage.item">Store</button>
            <button onclick="document.querySelector('p').textContent=(localStorage.item || 'empty') + ' / ' + (document.cookie || 'empty')">Check</button>
            <p></p>`, { headers: { "content-type": "text/html" } });

    if (path == "/fields")
        return new Response(`
            <div role="textbox"><input role="" aria-label="Email"></div>
            <button onclick="document.querySelector('input').readOnly=true">Lock</button>`, { headers: { "content-type": "text/html" } });

    if (path == "/motion")
        return new Response(`
            <style>#dialog { position: absolute; left: 0; animation: arrive 400ms linear } @keyframes arrive { from { left: 900px } }</style>
            <button onclick="document.querySelector('#dialog').hidden=false">Open</button>
            <div id="dialog" hidden><button onclick="document.querySelector('p').textContent=document.querySelector('#dialog').getAnimations().length ? 'Clicked while moving' : 'Confirmed'">Confirm</button></div>
            <button onclick="document.querySelector('#swap').hidden=false;setTimeout(() => document.querySelector('#outgoing').remove(), 100)">Swap</button>
            <div id="swap" hidden><button id="outgoing">Next</button><button onclick="document.querySelector('p').textContent='Went next'">Next</button></div>
            <label>Email<input readonly></label>
            <button onclick="setTimeout(() => document.querySelector('input').readOnly=false, 100)">Unlock</button>
            <p></p>`, { headers: { "content-type": "text/html" } });

    if (path == "/enabling")
        return new Response(`
            <button disabled onclick="this.after('Submitted')">Submit</button>
            <script>setTimeout(() => document.querySelector("button").disabled=false, ${search.slice(1)})</script>`, { headers: { "content-type": "text/html" } });

    if (path == "/opening")
        return new Response(`
            <p>Opening recipes…</p>
            <button hidden>New recipe</button>
            <script>setTimeout(() => document.querySelector("button").hidden=false, 500)</script>`, { headers: { "content-type": "text/html; charset=utf-8" } });

    if (path == "/fade")
        return new Response(`
            <style>#dialog { animation: arrive 400ms } @keyframes arrive { from, 50% { opacity: 0 } }</style>
            <main><button onclick="document.querySelector('main').ariaHidden=true;document.querySelector('#dialog').hidden=false">Delete recipe</button></main>
            <div id="dialog" role="dialog" hidden><button>Confirm</button></div>`, { headers: { "content-type": "text/html" } });

    if (path == "/covered")
        return new Response(`
            <main>
                <label>Title<input></label><label>Notes<textarea></textarea></label><label>Method<textarea></textarea></label>
                <button onclick="document.querySelector('#dialog').hidden=false;document.querySelector('main').ariaHidden=${search == "?marked"}">Discard draft</button>
            </main>
            <div id="dialog" role="dialog" hidden style="position:fixed;inset:0;background:white"><button>Keep editing</button></div>`, { headers: { "content-type": "text/html" } });

    if (path == "/route")
        return new Response(`
            <button onclick="history.pushState({}, '', '/route/next');${search ? "" : "setTimeout(() => document.querySelector('p').textContent='Arrived', 100)"}">Go</button>
            <p></p>`, { headers: { "content-type": "text/html" } });

    let page = path == "/explore" ? `
        ${search == "?slow" ? '<script src="/slow.js"></script>' : ""}
        <button onclick="this.remove();document.querySelector('main').hidden=false">Edit</button>
        <main hidden><label>Name<input></label><button onclick="console.error('Bad log')">Log</button></main>`
        : `
        <main>
            <label>First name<input onkeydown="if(event.key=='Enter')document.querySelector('p').textContent='Pressed Enter'"></label>
            <a href="/explore?slow">More</a>
            <label>Color<select onchange="document.querySelector('p').textContent='Selected '+this.value"><option>red</option><option>blue</option></select></label>
            <button onclick="save(this)">Save</button>
            <button onclick="console.error('Bad log')">Log</button>
            <button onclick="throw Error('Bad script')">Crash</button>
            <button onclick="fetch('/fail')">Request</button>
            <button onclick="localStorage.dirty=1">Store</button>
            <progress hidden></progress><p></p>
        </main>
        <script>
            if (localStorage.dirty) document.querySelector("p").textContent="Dirty";
            function save(button) {
                button.disabled = true;
                let bar = document.querySelector("progress");
                bar.hidden = ${path == "/broken"};
                setTimeout(() => {
                    bar.hidden = true;
                    button.disabled = false;
                    document.querySelector("p").textContent = "Saved " + document.querySelector("input").value;
                }, 120);
            }
        </script>`;
    return new Response('<link rel="icon" href="data:,">' + page, { headers: { "content-type": "text/html" } });
}
