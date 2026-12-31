import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import {
    type Action, always, browser, button, click, type Condition, type Control, type Diagnostic, type Driver, type Navigation, type NetworkChange, type Observation, eventually, expectState, expectVisible,
    field, fill, hidden, noFailedRequests, press, reload, requestsExcept, type Result, rule, settled, text
} from "bushwhack";
import { capture } from "./capture.js";

let go = click(button("Go"));
let refused: Diagnostic = { kind: "http", status: 400, url: "http://app.test/api/code", message: "400 http://app.test/api/code" };
let explainedByScreen = requestsExcept((_, state) => state.text.includes("Too many incorrect codes"));

describe("an expectation", () => {
    test("needs no quiet page if the action made it true", async () => {
        let driver = fakeDriver({ act: page => page.text = "Saved" });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.run([expectVisible(text("Start")), go, expectVisible(text("Saved"))]);

        expect(expectationsThatWaited(result)).toEqual([false, false]);
    });

    test("waits for a quiet page if it already held before the action", async () => {
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/" });

        let result = await sut.run([go, expectVisible(text("Start"))]);

        expect(expectationsThatWaited(result)).toEqual([true]);
    });

    test("needs no quiet page if another one proved the same action finished", async () => {
        let driver = fakeDriver({ act: page => page.text = "Start Saved" });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.run([go, expectVisible(text("Saved")), expectVisible(text("Start"))]);

        expect(expectationsThatWaited(result)).toEqual([false, false]);
    });

    test("waits for a quiet page if it expects something absent that was never shown", async () => {
        let driver = fakeDriver({ act: page => page.text = "Saved" });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.run([go, expectVisible(text("Saved")), expectState(hidden(text("Failed")))]);

        expect(expectationsThatWaited(result)).toEqual([false, true]);
    });

    test("is not proven by the previous action's result", async () => {
        let presses = 0;
        let driver = fakeDriver({
            act(page) {
                if (++presses == 2)
                    page.text = "Saved";
            }
        });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.run([go, go, go, expectVisible(text("Saved"))]);

        expect(expectationsThatWaited(result)).toEqual([true]);
    });
});

describe("an expectation after a reload", () => {
    test("is not met by the page it replaced", async () => {
        // The new page never shows anything, so only the old one has the text.
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", timeoutMs: 100 });

        let result = sut.run([expectVisible(text("Start")), reload(), expectVisible(text("Start"))]);

        await expect(result).rejects.toThrow('Expected {"kind":"visible"');
    });
});

describe("a predicate", () => {
    test("is given the steps that had been taken when the page looked that way", async () => {
        let seen: [string, number][] = [];
        let driver = fakeDriver({ act: page => setTimeout(() => page.text = "Saved") });
        let sut = browser({
            driver, url: "http://app.test/",
            // The page changes after the first action was read, but before the second happens.
            resolve: action => Bun.sleep(20).then(() => action),
            rules: [rule("Records", always((state, steps) => !!seen.push([state.text, steps.length])))]
        });

        await sut.run([go, go]);

        expect(seen).toEqual([["Start", 0], ["Saved", 1]]);
    });
});

describe("exploration", () => {
    test("chooses again if a control disappears before it is used", async () => {
        let discoveries = 0;
        let driver = fakeDriver({
            discover: () => [{ target: button(++discoveries == 1 ? "Gone" : "Go"), matches: [], type: "click" }]
        });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.explore({ steps: 1 });

        expect(result.runs[0]!.steps).toEqual([go]);
        expect(result.runs[0]!.frames.map(frame => frame.label)).toEqual(["Open page", "Click Go"]);
    });

    test("waits for controls that appear after a quiet delay", async () => {
        let controlsMs = Date.now() + 200;
        let driver = fakeDriver({
            discover: () => Date.now() < controlsMs ? [] : [{ target: button("Go"), matches: [], type: "click" }]
        });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.explore({ steps: 2 });

        expect(result.runs[0]!.steps).toEqual([go, go]);
        expect(result.runs[0]!.endedEarly).toBeUndefined();
    });

    test("allows time to use a control that took a long time to appear", async () => {
        let controlsMs = Date.now() + 250;
        let usableMs = controlsMs + 150;
        let driver = fakeDriver({
            discover: () => Date.now() < controlsMs ? [] : [{ target: button(Date.now() < usableMs ? "Gone" : "Go"), matches: [], type: "click" }]
        });
        let sut = browser({ driver, url: "http://app.test/", timeoutMs: 300 });

        let result = await sut.explore({ steps: 1 });

        expect(result.runs[0]!.steps).toEqual([go]);
    });

    test("passes over controls that cannot be used", async () => {
        let driver = fakeDriver({ discover: () => ["Gone", "Go"].map(name => ({ target: button(name), matches: [], type: "click" })) });
        let sut = browser({ driver, url: "http://app.test/", timeoutMs: 200 });

        let result = await sut.explore({ steps: 10, seed: 1 });

        expect(result.runs[0]!.steps).toEqual(Array(10).fill(go));
    });

    test("ends the walk if no control can be used in time", async () => {
        let driver = fakeDriver({ discover: () => [{ target: button("Gone"), matches: [], type: "click" }] });
        let sut = browser({ driver, url: "http://app.test/", timeoutMs: 100 });

        let result = await sut.explore({ setup: [go], steps: 3 });

        expect(result.runs[0]).toMatchObject({ steps: [go], endedEarly: true });
        expect(result.runs[0]!.frames.map(frame => frame.label)).toEqual(["Open page", "Click Go"]);
    });

    test("ends the walk if no controls appear in time", async () => {
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", timeoutMs: 100 });

        let result = await sut.explore({ setup: [go], steps: 3 });

        expect(result.runs[0]).toMatchObject({ steps: [go], endedEarly: true });
    });

    test("ends the walk if every control is excluded", async () => {
        let driver = fakeDriver({ discover: () => [{ target: button("Go"), matches: [0], type: "click" }] });
        let sut = browser({ driver, url: "http://app.test/", timeoutMs: 100 });

        let result = await sut.explore({ steps: 3, exclude: [button("Go")] });

        expect(result.runs[0]).toMatchObject({ steps: [], endedEarly: true });
    });

    test("keeps the choices of a seed if reloads are not enabled", async () => {
        let names = ["One", "Two", "Three", "Four"];
        let driver = fakeDriver({ discover: () => names.map(name => ({ target: button(name), matches: [], type: "click" })) });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.explore({ steps: 12, runs: 2, seed: 7 });

        expect(result.runs.map(({ steps }) => steps.map(step => "target" in step && step.target.options?.name).join(" "))).toEqual([
            "Two Four One Three One Two Four One Two Four Two Two",
            "Four One Three Two Three Three Three Three Three Four Two Four"
        ]);
    });

    test("reloads now and then if reloads are enabled", async () => {
        let driver = fakeDriver({ discover: () => [{ target: button("Go"), matches: [], type: "click" }] });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.explore({ steps: 100, reloads: true, seed: 1 });

        let reloads = result.runs[0]!.steps.filter(step => step.kind == "reload");
        expect(reloads.length).toBeWithin(3, 25);
        expect(result.runs[0]!.steps.filter(step => step.kind == "click")).toHaveLength(100 - reloads.length);
    });

    test("minimizes a long exploratory failure in logarithmic runs without repeating traces", async () => {
        let step = 0;
        let seen = new Set<string>();
        let duplicates = 0;
        let driver = fakeDriver({
            discover: () => [{ target: button(++step < 16 ? "Step " + step : "Boom"), matches: [], type: "click" }],
            act(page, action) {
                if ("target" in action && action.target.options?.name == "Boom")
                    page.text = "Broken";
            }
        });
        let sut = browser({
            driver, url: "http://app.test/",
            reset(steps) {
                let key = JSON.stringify(steps);
                if (steps.length && seen.has(key))
                    duplicates++;
                seen.add(key);
            },
            rules: [rule("Works", always(state => state.text != "Broken"))]
        });

        let failure = await capture(sut.explore({ steps: 16, seed: 1 }));

        expect(failure.trace.steps).toEqual([click(button("Boom"))]);
        expect(duplicates).toBe(0);
        // 1 initial walk + 5 delta-debugging reductions + 1 check of empty suffix = 7 runs (vs 17 linearly).
        expect(failure.result.runs.length).toBeLessThanOrEqual(8);
    });
});

describe("a screenshot", () => {
    test("shows the page after it finishes changing", async () => {
        let driver = fakeDriver({
            act(page) {
                page.text = "Saving";
                page.pending = true;
                setTimeout(() => Object.assign(page, { text: "Saved", pending: false }), 60);
            }
        });
        let sut = browser({ driver, url: "http://app.test/", report: () => {}, capture: "always" });

        let result = await sut.run([go]);

        expect(result.runs[0]!.frames.map(frame => frame.image)).toEqual(["Start", "Saved"]);
    });

    test("shows a loading state that outlasts the wait", async () => {
        let driver = fakeDriver({
            act(page) {
                page.text = "Saving";
                page.pending = true;
                setTimeout(() => Object.assign(page, { text: "Saved", pending: false }), 600);
            }
        });
        let sut = browser({ driver, url: "http://app.test/", report: () => {}, capture: "always" });

        let result = await sut.run([go, expectVisible(text("Saved"))]);

        expect(result.runs[0]!.frames.map(frame => frame.image)).toEqual(["Start", "Saving", "Saved"]);
    });
});

describe("failed requests", () => {
    test("are judged against the screen once it explains them", async () => {
        let driver = fakeDriver({
            act(page) {
                page.diagnostics.push(refused);
                setTimeout(() => page.text = "Too many incorrect codes", 20);
            }
        });
        let sut = browser({ driver, url: "http://app.test/", rules: [explainedByScreen] });

        let result = await sut.run([go]);

        expect(result.runs[0]!.frames.map(frame => frame.diagnostics.length)).toEqual([0, 1]);
    });

    test("fail the run if the page goes quiet without explaining them", async () => {
        let driver = fakeDriver({ act: page => page.diagnostics.push(refused) });
        let sut = browser({ driver, url: "http://app.test/", rules: [explainedByScreen] });

        let failure = await capture(sut.run([go, expectVisible(text("Start")), go]));

        expect(failure.trace.failure).toBe("No failed requests — 400 http://app.test/api/code");
        expect(failure.trace.steps).toEqual([go, expectVisible(text("Start"))]);
    });

    test("are reported ahead of a page that never settles", async () => {
        let driver = fakeDriver({ opening: { diagnostics: [refused], pending: true } });
        let sut = browser({ driver, url: "http://app.test/", rules: [noFailedRequests], timeoutMs: 100 });

        await expect(sut.run([go])).rejects.toThrow("No failed requests — 400");
    });

    test("are reported ahead of a rule that fails while they wait to be judged", async () => {
        let driver = fakeDriver({ opening: { diagnostics: [refused], pending: true } });
        let loads = rule("Page loads", eventually(state => state.text == "Loaded").within(50));
        let sut = browser({ driver, url: "http://app.test/", rules: [noFailedRequests, loads] });

        await expect(sut.run([go])).rejects.toThrow("No failed requests — 400");
    });

    test("fail the step before the exploration action they precede", async () => {
        let driver = fakeDriver({
            discover(page) {
                page.diagnostics.push(refused);
                return [{ target: button("Go"), matches: [], type: "click" }];
            }
        });
        let sut = browser({ driver, url: "http://app.test/", rules: [noFailedRequests] });

        let failure = await capture(sut.explore({ steps: 1 }));

        expect(failure.trace.frames.map(frame => frame.label)).toEqual(["Open page"]);
    });
});

describe("settled", () => {
    test("checks the screen at each expectation and reads from the page", async () => {
        let screens: string[] = [];
        let driver = fakeDriver({
            act: page => page.text = "Saved"
        });
        let reads = rule("Reads the page", settled(async (state, page) => {
            screens.push(state.text);
            return await page.read(async ({ first, second }) => first + second, { first: 40, second: 2 }) == 42;
        }));
        let sut = browser({ driver, url: "http://app.test/", rules: [reads] });

        let result = await sut.run([expectVisible(text("Start")), go, expectVisible(text("Saved"))]);

        expect(screens).toEqual(["Start", "Saved"]);
        expect(result.runs[0]!.hits[reads.name]).toBe(2);
    });

    test("passes if the page is still changing when the check first fails", async () => {
        let driver = fakeDriver({
            act(page) {
                page.text = "Saved";
                setTimeout(() => page.text = "Saved for Ada", 20);
            }
        });
        let namesUser = rule("Names the user", settled(state => state.text == "Saved for Ada"));
        let sut = browser({ driver, url: "http://app.test/", rules: [namesUser] });

        let result = await sut.run([go, expectVisible(text("Saved"))]);

        expect(result.runs[0]!.failure).toBeUndefined();
    });

    test("fails with the explanation the check returns", async () => {
        let verified = rule("Home requires a verified session", settled(() => ({ failure: "The session is not verified." })));
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", rules: [verified] });

        let failure = await capture(sut.run([go]));

        expect(failure.trace.violation).toEqual({ rule: verified.name, detail: "The session is not verified." });
    });

    test("is tried again when an animation ends", async () => {
        let driver = fakeDriver({
            act(page) {
                Object.assign(page, { text: "Saved Old error", animating: true });
                setTimeout(() => Object.assign(page, { text: "Saved", animating: false }), 150);
            }
        });
        let sut = browser({ driver, url: "http://app.test/", rules: [rule("Clears errors", settled(state => !state.text.includes("Old error")))] });

        await sut.run([go, expectVisible(text("Saved"))]);
    });

    test("fails once an animation ends if it still does not pass", async () => {
        let endedMs = 0;
        let driver = fakeDriver({
            act(page) {
                Object.assign(page, { text: "Old error", animating: true });
                setTimeout(() => {
                    page.animating = false;
                    endedMs = Date.now();
                }, 150);
            }
        });
        let sut = browser({ driver, url: "http://app.test/", rules: [rule("Clears errors", settled(state => !state.text.includes("Old error")))] });

        await expect(sut.run([go])).rejects.toThrow("Clears errors");
        expect(endedMs).toBeGreaterThan(0);
    });

    test("names the rule if the check throws", async () => {
        let verified = rule("Home requires a verified session", settled(() => { throw new Error("Expected true"); }));
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", rules: [verified] });

        await expect(sut.run([go])).rejects.toThrow("Home requires a verified session — Expected true");
    });
});

describe("a scenario with generated parts", () => {
    let input = field("Email");
    let submit = fc.constantFrom(press(input, "Enter"), go);

    test("chooses for each generator separately in every run", async () => {
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/" });

        let result = await sut.run([fill(input, "ada"), submit, submit], { runs: 40, seed: 1 });

        let choices = new Set(result.runs.map(({ steps }) => steps.map(step => step.kind).join(" ")));
        expect([...choices].sort()).toEqual(["fill click click", "fill click press", "fill press click", "fill press press"]);
    });

    test("includes generated groups of steps, and generators within them", async () => {
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/" });
        let attempts = fc.constant(["one", "two"]).map(values => values.flatMap(value => [fill(input, value), fc.constant(go)]));

        let result = await sut.run([attempts, press(input, "Enter")], { runs: 1 });

        expect(result.runs[0]!.steps).toEqual([fill(input, "one"), go, fill(input, "two"), go, press(input, "Enter")]);
    });

    test("runs once if nothing in it is generated", async () => {
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/" });

        let result = await sut.run([go], { runs: 5 });

        expect(result.runs).toHaveLength(1);
    });

    test("reduces a failure to the generated steps that cause it", async () => {
        let driver = fakeDriver({ act: (page, action) => page.text = action.kind == "click" ? "Broken" : page.text });
        let sut = browser({ driver, url: "http://app.test/", rules: [rule("Works", always(state => state.text != "Broken"))] });
        let extras = fc.array(fc.constantFrom(fill(input, "a"), press(input, "Tab")), { maxLength: 4 });

        let failure = await capture(sut.run([extras, submit, extras], { runs: 50, seed: 1 }));

        expect(failure.trace.steps).toEqual([go]);
    });

    test("varies the setup of each exploratory walk", async () => {
        let driver = fakeDriver({ discover: () => [{ target: button("Go"), matches: [], type: "button" }] });
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.explore({ setup: [submit], steps: 1, runs: 12, seed: 1 });

        expect(new Set(result.runs.map(({ steps }) => steps[0]!.kind))).toEqual(new Set(["press", "click"]));
    });

    test("runs generated cases concurrently when concurrency is set and shrinks failures", async () => {
        let active = 0;
        let peak = 0;
        let base = fakeDriver({
            act(page, action) {
                if (action.kind == "fill" && Number(action.value) >= 50)
                    page.text = "Broken";
            }
        });
        let driver: Driver = {
            async connect() {
                peak = Math.max(peak, ++active);
                await Bun.sleep(15);
                let session = await base.connect();
                return {
                    ...session,
                    async close() {
                        active--;
                        await session.close();
                    }
                };
            }
        };
        let sut = browser({ driver, url: "http://app.test/", rules: [rule("Works", always(state => state.text != "Broken"))] });

        let pass = await sut.run(fc.integer({ min: 1, max: 10 }).map(n => [fill(input, String(n))]), { runs: 6, concurrency: 3, seed: 1 });
        expect(pass.runs).toHaveLength(6);
        expect(peak).toBe(3);

        let failure = await capture(sut.run(fc.integer({ min: 1, max: 100 }).map(n => [fill(input, String(n))]), { runs: 20, concurrency: 3, seed: 42 }));
        expect(failure.trace.steps).toEqual([fill(input, "50")]);
    });

    test("runs exploratory walks concurrently when concurrency is set", async () => {
        let active = 0;
        let peak = 0;
        let base = fakeDriver({ discover: () => [{ target: button("Go"), matches: [], type: "button" }] });
        let driver: Driver = {
            async connect() {
                peak = Math.max(peak, ++active);
                await Bun.sleep(15);
                let session = await base.connect();
                return {
                    ...session,
                    async close() {
                        active--;
                        await session.close();
                    }
                };
            }
        };
        let sut = browser({ driver, url: "http://app.test/" });

        let result = await sut.explore({ steps: 1, runs: 6, concurrency: 3, seed: 1 });

        expect(result.runs).toHaveLength(6);
        expect(peak).toBe(3);
    });

    test("rejects invalid concurrency", async () => {
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/" });

        await expect(sut.run([go], { concurrency: 0 })).rejects.toThrow("at least one");
        await expect(sut.explore({ concurrency: 1.5 })).rejects.toThrow("at least one");
    });
});

interface FakePage {
    text: string;
    diagnostics: Diagnostic[];
    pending: boolean;
    animating: boolean;
}

interface FakeBehavior {
    opening?: Partial<FakePage>;
    act?(page: FakePage, action: Action | Navigation | NetworkChange): void;
    discover?(page: FakePage): Control[];
}

function expectationsThatWaited(result: Result) {
    return result.runs[0]!.frames.filter(frame => frame.label.startsWith("Expect")).map(frame => frame.waitedForQuiet);
}

/** A page that shows text and records diagnostics. Expectations match any part of its text, and a button called Gone can never be used. It changes only when a test's handlers say an action or a discovery changes it. */
function fakeDriver({ opening, act = () => {}, discover = () => [] }: FakeBehavior = {}): Driver {
    return {
        async connect() {
            let page: FakePage = { text: "Start", diagnostics: [], pending: false, animating: false, ...structuredClone(opening) };
            let observedText: string | undefined;
            let observations: Observation[] = [];
            let conditions: Condition<unknown>[] = [];

            return {
                async open(_, watch) {
                    conditions = watch.conditions;
                },
                async read(discovering) {
                    let controls = discovering ? discover(page) : [];
                    sample();
                    return { observations: observations.splice(0), diagnostics: page.diagnostics.splice(0), pending: page.pending, animating: page.animating, controls };
                },
                async perform(action) {
                    if ("target" in action && action.target.options?.name == "Gone")
                        return null;

                    sample();
                    let trigger = { timeMs: performance.timeOrigin + performance.now(), matches: [], newDocument: !("target" in action) };
                    act(page, action);
                    return trigger;
                },
                // Stands in for the browser, which also evaluates the script as an awaited expression.
                evaluate: async script => await (0, eval)(script),
                screenshot: async () => page.text,
                async close() {}
            };

            function sample() {
                let values = conditions.map(({ kind, target }) => page.text.includes(target.value) == (kind == "visible"));
                if (page.text != observedText)
                    observations.push({ url: "http://app.test/", text: page.text, timeMs: performance.timeOrigin + performance.now(), values });
                observedText = page.text;
            }
        }
    };
}
