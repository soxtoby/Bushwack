import { afterAll, describe, expect, test, vi } from "bun:test";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import * as fc from "fast-check";
import {
    after, always, browser, button, click, disabled, editable, eventually, expectState, expectVisible, Failure, field, fill,
    hasValue, hidden, htmlReport, never, next, noConsoleErrors, noFailedRequests, noPageErrors, readOnly, requestsExcept, role,
    link, press, property, select, settled, type State, type Step, text, until, visible, when, within
} from "bushwack";
import { webview } from "bushwack/bun";
import { chromeBackend } from "../src/webview.js";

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
let saving = property("Save is disabled during progress", when(visible(progress), disabled(save)));
let properties = [
    ...diagnostics,
    property("Save shows progress", after(click(save), eventually(visible(progress)).within(500))),
    saving,
    property("Save completes", after(click(save), eventually(visible(text("Saved Ada"))).within(1000))),
    property("Stay on site", always(state => state.url.startsWith(url))),
    property("Cancel hides progress", after(click(button("Cancel")), next(hidden(progress))))
] as const;
afterAll(() => server.stop(true));

describe("browser", () => {
    test("rejects duplicate names across groups before running", () => {
        let extra = [property("No console errors", always(visible(save)))];

        expect(() => browser({ driver, url, properties: [...diagnostics, ...extra] }))
            .toThrow('Duplicate property name "No console errors"');
    });

    test("rejects blank property names", () => {
        expect(() => browser({ driver, url, properties: [property("  ", always(visible(save)))] }))
            .toThrow("non-empty name");
    });
});

describe("run", () => {
    test("captures a transient spinner, populated field and untriggered rules", async () => {
        let report = ".output/profile.html";
        let sut = browser({ driver, url, properties, report, capture: "always" });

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

    test("waits for outstanding properties after the final action", async () => {
        let sut = browser({ driver, url, properties: [
            property("Transition", after(click(save), next(visible(progress)))),
            property("Remains disabled", after(click(save), until(disabled(save), visible(text("Saved Ada"))).within(1000))),
            property("Finished", after(click(save), eventually(visible(text("Saved Ada"))).within(1000)))
        ] });

        await sut.run(edit);
    });

    test("fails if the loading indicator is missing", async () => {
        let sut = browser({ driver, url: url + "broken", properties });

        await expect(sut.run(edit)).rejects.toThrow("Save shows progress — eventually timed out");
    });

    test("detects a transient forbidden state", async () => {
        let sut = browser({ driver, url, properties: [property("Progress is forbidden", never(visible(progress)))] });

        await expect(sut.run(edit)).rejects.toThrow("forbidden");
    });

    test("keeps checking after full document navigation", async () => {
        let sut = browser({ driver, url, properties: [
            property("Navigated", after(click(link("More")), eventually(visible(button("Edit"))).within(1500)))
        ] });

        await sut.run([click(link("More")), click(button("Edit")), expectVisible(field("Name"))]);
    });

    test("observes unchanged state and supports keyboard and select actions", async () => {
        let sut = browser({ driver, url, properties: [
            property("Unchanged", after(click(button("Store")), next(visible(save))))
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
            let sut = browser({ driver, url, properties: [rule] });

            let failure = await capture(sut.run([click(button(label))]));
            expect(failure.trace.violation?.property).toBe(rule.name);
            expect(failure.trace.failure).toStartWith(rule.name + " — ");
            expect(failure.trace.failure).toContain(message);
        });
    }

    test("accepts a read-only field holding the value expected at run time", async () => {
        let lockedValue = property("Locked email keeps its address", when(readOnly(email), hasValue(email, () => "ada@example.test")));
        let sut = browser({ driver, url: url + "fields", properties: [lockedValue] });

        let result = await sut.run(lockEmail);

        expect(result.runs[0]!.hits[lockedValue.name]).toBeGreaterThan(0);
    });

    test("reports a read-only field holding another value", async () => {
        let lockedValue = property("Locked email keeps its address", when(readOnly(email), hasValue(email, () => "grace@example.test")));
        let sut = browser({ driver, url: url + "fields", properties: [lockedValue] });

        let failure = await capture(sut.run(lockEmail));

        expect(failure.trace.violation?.property).toBe(lockedValue.name);
        expect(failure.trace.frames.at(-1)!.label).toBe("Click Lock");
    });

    test("starts a requirement once when its trigger becomes true", async () => {
        let renders = property("Navigation renders", when(state => state.url.includes("/next"), eventually(visible(text("Arrived"))).within(1000)));
        let sut = browser({ driver, url: url + "route", properties: [renders] });

        let result = await sut.run([click(button("Go")), expectVisible(text("Arrived"))]);

        expect(result.runs[0]!.hits[renders.name]).toBe(1);
    });

    test("checks a triggered next requirement at the observation after its trigger", async () => {
        let navigated: State | undefined;
        let arrives = property("Arrival is checked after navigating", when(
            state => state.url.includes("/next") && !!(navigated ??= state),
            next(state => state != navigated)
        ));
        let sut = browser({ driver, url: url + "route", properties: [arrives] });

        let result = await sut.run([click(button("Go")), expectVisible(text("Arrived"))]);

        expect(result.runs[0]!.hits[arrives.name]).toBe(1);
    });

    test("fails if a triggered requirement is not met in time", async () => {
        let renders = property("Navigation renders", when(state => state.url.includes("/next"), eventually(visible(text("Arrived"))).within(300)));
        let sut = browser({ driver, url: url + "route?stuck", properties: [renders] });

        await expect(sut.run([click(button("Go"))])).rejects.toThrow("Navigation renders — eventually timed out");
    });

    test("reads from the page in a settled check", async () => {
        let reachable = property("Script is reachable", settled(async (_, page) =>
            await page.read(async path => (await fetch(path)).status, "/slow.js") == 200));
        let sut = browser({ driver, url, properties: [reachable] });

        let result = await sut.run([click(save)]);

        expect(result.runs[0]!.hits[reachable.name]).toBe(2);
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
            properties: [property("Counts steps", always((_, steps) => !!stepCounts.add(steps.length)))]
        });

        await sut.run(edit);

        expect(planned).toEqual(edit);
        expect([...stepCounts]).toEqual([0, 1, 2]);
    });

    test("allows expected HTTP responses", async () => {
        let sut = browser({ driver, url, properties: [requestsExcept(event => event.status == 503)] });

        await sut.run([click(button("Request"))]);
    });

    test("restarts browser and resets fixture between generated cases", async () => {
        let resets = 0;
        let sut = browser({ driver, url, reset() { resets++; }, properties: [property("Isolated", never(visible(text("Dirty"))))] });

        let result = await sut.run(fc.constant([click(within(role("main"), button("Store")))]), { runs: 2 });

        expect(result.runs.length).toBe(2);
        expect(resets).toBe(2);
    });

    test("isolates storage and cookies across overlapping sessions on the same origin", async () => {
        let first = await driver.connect();
        let second = await webview().connect();
        let watch = { conditions: [], locators: [] };
        try {
            await first.open(url + "storage?first", watch);
            await first.perform(click(button("Store")));
            await second.open(url + "storage?second", watch);
            await second.perform(click(button("Check")));
            expect((await second.read(false)).observations.at(-1)?.text).toContain("empty / empty");

            await second.perform(click(button("Store")));
            await first.perform(click(button("Check")));
            expect((await first.read(false)).observations.at(-1)?.text).toContain("first / token=first");
        } finally {
            await second.close();
            await first.close();
        }
    });

    test("replays a failure with screenshots and reports its exact steps", async () => {
        let sut = browser({ driver, url, properties: [noConsoleErrors], report: ".output/capture.html" });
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
            properties: [property("Fails once", always(() => attempts > 1))]
        });

        let failure = await capture(sut.run([click(save)]));

        expect(failure.trace).toBe(failure.result.runs[0]!);
        expect(failure.result.runs.map(run => !!run.failure)).toEqual([true, false]);
    }, 15000);

    test("shrinks generated input to reproduce the same error", async () => {
        let sut = browser({ driver, url, properties: [noConsoleErrors] });

        let failure = await capture(sut.run(fc.integer({ min: 1, max: 100 }).map(value =>
            [fill(field("First name"), String(value)), click(button("Log"))]), { seed: 42 }));

        expect(failure.trace.steps[0]).toEqual(fill(field("First name"), "1"));
        expect(failure.result.runs.length).toBeGreaterThan(1);
    }, 30000);
});

test("a shared report opens the replayed failure and switches screenshots, checks and replay steps together", async () => {
    let report = htmlReport(".output/browser.html", "Browser checks");
    let profile = browser({ driver, url, report: report.scenario("Edit </script>") });
    let broken = browser({ driver, url, properties: [noConsoleErrors], report: report.scenario("Logging") });
    let attempts = 0;
    let flaky = browser({
        driver, url, reset() { attempts++; }, report: report.scenario("Flaky"),
        properties: [property("Fails once", always(() => attempts > 1))]
    });
    await profile.run([...edit, ...Array.from({ length: 7 }, () => expectVisible(save))]);
    await capture(broken.run([click(button("Log"))]));
    await capture(flaky.run([click(save)]));
    await report.save();

    using view = new Bun.WebView({ width: 1000, height: 780, backend: chromeBackend });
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
    await view.scrollTo("#steps button:nth-child(10)");
    await view.click("#steps button:nth-child(10)");
    expect(await view.evaluate('document.querySelector("#scenario").textContent')).toBe("Edit </script>");
    expect(await view.evaluate('document.querySelector("#failure").hidden')).toBe(true);
    expect(await view.evaluate('document.querySelector("#screen").alt')).toContain("Step 10");
    expect(await view.evaluate('document.querySelector("#blank").hidden')).toBe(false);
    expect(await view.evaluate('document.querySelector("#events").textContent')).toBe("");
    expect(await view.evaluate('document.querySelector("#code").textContent')).toContain("Ada");
    expect(await view.evaluate(`(() => {
        let number = document.createRange();
        number.selectNodeContents(document.querySelector("#steps [aria-current=true] .mark"));
        return number.getClientRects().length;
    })()`)).toBe(1);
}, 30000);

describe("explore", () => {
    test("discovers inputs and honors custom values and exclusions after setup", async () => {
        let sut = browser({ driver, url: url + "explore", properties: [noConsoleErrors] });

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

    test("minimizes the concrete trace and replays from disk", async () => {
        let report = ".output/failure.html";
        let sut = browser({ driver, url: url + "explore", properties: [noConsoleErrors], report });

        let failure = await capture(sut.explore({ setup: [click(button("Edit"))], steps: 3, seed: 42 }));
        let steps = JSON.parse(await readFile(report + ".json", "utf8"));

        expect(steps).toEqual(failure.trace.steps);
        expect(steps).toHaveLength(2);
        expect(failure.result.runs[failure.trace.replayedRunIndex!]!.steps).toEqual(steps);
        let replay = browser({ driver, url: url + "explore", properties: [noConsoleErrors] });
        await expect(replay.replay(steps)).rejects.toThrow("No console errors — Bad log");
    }, 30000);
});

async function capture(promise: Promise<unknown>) {
    try {
        await promise;
    } catch (error) {
        if (error instanceof Failure)
            return error;
        throw error;
    }
    throw new Error("Expected a failing test");
}

async function serve(request: Request) {
    let { pathname: path, search } = new URL(request.url);
    if (path == "/slow.js") {
        await Bun.sleep(150);
        return new Response("", { headers: { "content-type": "text/javascript" } });
    }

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
