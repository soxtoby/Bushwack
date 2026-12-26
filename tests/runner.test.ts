import { describe, expect, test } from "bun:test";
import {
    type Action, browser, button, click, type Condition, type Control, type Diagnostic, type Driver, eventually, expectState, expectVisible, Failure,
    hidden, noFailedRequests, property, requestsExcept, type Result, settled, text
} from "bushwack";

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
        let sut = browser({ driver, url: "http://app.test/", properties: [explainedByScreen] });

        let result = await sut.run([go]);

        expect(result.runs[0]!.frames.map(frame => frame.diagnostics.length)).toEqual([0, 1]);
    });

    test("fail the run if the page goes quiet without explaining them", async () => {
        let driver = fakeDriver({ act: page => page.diagnostics.push(refused) });
        let sut = browser({ driver, url: "http://app.test/", properties: [explainedByScreen] });

        let failure = await capture(sut.run([go, expectVisible(text("Start")), go]));

        expect(failure.trace.failure).toBe("No failed requests — 400 http://app.test/api/code");
        expect(failure.trace.steps).toEqual([go, expectVisible(text("Start"))]);
    });

    test("are reported ahead of a page that never settles", async () => {
        let driver = fakeDriver({ opening: { diagnostics: [refused], pending: true } });
        let sut = browser({ driver, url: "http://app.test/", properties: [noFailedRequests], timeoutMs: 100 });

        await expect(sut.run([go])).rejects.toThrow("No failed requests — 400");
    });

    test("are reported ahead of a rule that fails while they wait to be judged", async () => {
        let driver = fakeDriver({ opening: { diagnostics: [refused], pending: true } });
        let loads = property("Page loads", eventually(state => state.text == "Loaded").within(50));
        let sut = browser({ driver, url: "http://app.test/", properties: [noFailedRequests, loads] });

        await expect(sut.run([go])).rejects.toThrow("No failed requests — 400");
    });

    test("fail the step before the exploration action they precede", async () => {
        let driver = fakeDriver({
            discover(page) {
                page.diagnostics.push(refused);
                return [{ target: button("Go"), matches: [], type: "click" }];
            }
        });
        let sut = browser({ driver, url: "http://app.test/", properties: [noFailedRequests] });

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
        let reads = property("Reads the page", settled(async (state, page) => {
            screens.push(state.text);
            return await page.read(async ({ first, second }) => first + second, { first: 40, second: 2 }) == 42;
        }));
        let sut = browser({ driver, url: "http://app.test/", properties: [reads] });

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
        let namesUser = property("Names the user", settled(state => state.text == "Saved for Ada"));
        let sut = browser({ driver, url: "http://app.test/", properties: [namesUser] });

        let result = await sut.run([go, expectVisible(text("Saved"))]);

        expect(result.runs[0]!.failure).toBeUndefined();
    });

    test("fails with the explanation the check returns", async () => {
        let verified = property("Home requires a verified session", settled(() => ({ failure: "The session is not verified." })));
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", properties: [verified] });

        let failure = await capture(sut.run([go]));

        expect(failure.trace.violation).toEqual({ property: verified.name, detail: "The session is not verified." });
    });

    test("names the property if the check throws", async () => {
        let verified = property("Home requires a verified session", settled(() => { throw new Error("Expected true"); }));
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", properties: [verified] });

        await expect(sut.run([go])).rejects.toThrow("Home requires a verified session — Expected true");
    });
});

interface FakePage {
    text: string;
    diagnostics: Diagnostic[];
    pending: boolean;
}

interface FakeBehavior {
    opening?: Partial<FakePage>;
    act?(page: FakePage, action: Action): void;
    discover?(page: FakePage): Control[];
}

function expectationsThatWaited(result: Result) {
    return result.runs[0]!.frames.filter(frame => frame.label.startsWith("Expect")).map(frame => frame.waitedForQuiet);
}

/** A page that shows text and records diagnostics. Expectations match any part of its text, and a button called Gone can never be used. It changes only when a test's handlers say an action or a discovery changes it. */
function fakeDriver({ opening, act = () => {}, discover = () => [] }: FakeBehavior = {}): Driver {
    return {
        async connect() {
            let page: FakePage = { text: "Start", diagnostics: [], pending: false, ...structuredClone(opening) };
            let observedText: string | undefined;
            let conditions: Condition<unknown>[] = [];

            return {
                async open(_, watch) {
                    conditions = watch.conditions;
                },
                async read(discovering) {
                    let controls = discovering ? discover(page) : [];
                    let values = conditions.map(({ kind, target }) => page.text.includes(target.value) == (kind == "visible"));
                    let observations = page.text == observedText ? [] : [{ url: "http://app.test/", text: page.text, timeMs: performance.timeOrigin + performance.now(), values }];
                    observedText = page.text;
                    return { observations, diagnostics: page.diagnostics.splice(0), pending: page.pending, animating: false, controls };
                },
                async perform(action) {
                    if (action.target.options?.name == "Gone")
                        return null;

                    let trigger = { timeMs: performance.timeOrigin + performance.now(), matches: [] };
                    act(page, action);
                    return trigger;
                },
                // Stands in for the browser, which also evaluates the script as an awaited expression.
                evaluate: async script => await (0, eval)(script),
                screenshot: async () => page.text,
                async close() {}
            };
        }
    };
}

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
