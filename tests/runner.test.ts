import { describe, expect, test } from "bun:test";
import { type Action, browser, button, click, type Control, type Diagnostic, type Driver, eventually, Failure, noFailedRequests, property, requestsExcept, settled } from "bushwack";

let go = click(button("Go"));
let refused: Diagnostic = { kind: "http", status: 400, url: "http://app.test/api/code", message: "400 http://app.test/api/code" };
let explainedByScreen = requestsExcept((_, state) => state.text.includes("Too many incorrect codes"));

describe("failed requests", () => {
    test("are judged against the screen their step settles on", async () => {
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

    test("fail the step that caused them if the settled screen does not explain them", async () => {
        let driver = fakeDriver({ act: page => page.diagnostics.push(refused) });
        let sut = browser({ driver, url: "http://app.test/", properties: [explainedByScreen] });

        let failure = await capture(sut.run([go, go]));

        expect(failure.trace.failure).toBe("No failed requests — 400 http://app.test/api/code");
        expect(failure.trace.steps).toEqual([go]);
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
    test("checks the settled screen after each step and reads from the page", async () => {
        let screens: string[] = [];
        let driver = fakeDriver({
            act(page) {
                page.text = "Saving";
                setTimeout(() => page.text = "Saved", 20);
            }
        });
        let reads = property("Reads the page", settled(async (state, page) => {
            screens.push(state.text);
            return await page.read(async ({ first, second }) => first + second, { first: 40, second: 2 }) == 42;
        }));
        let sut = browser({ driver, url: "http://app.test/", properties: [reads] });

        let result = await sut.run([go]);

        expect(screens).toEqual(["Start", "Saved"]);
        expect(result.runs[0]!.hits[reads.name]).toBe(2);
    });

    test("fails with the explanation the check returns", async () => {
        let verified = property("Home requires a verified session", settled(() => ({ failure: "The session is not verified." })));
        let sut = browser({ driver: fakeDriver(), url: "http://app.test/", properties: [verified] });

        let failure = await capture(sut.run([go]));

        expect(failure.trace.violation).toEqual({ property: verified.name, detail: "The session is not verified." });
        expect(failure.trace.steps).toEqual([]);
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

/** A page that shows text and records diagnostics. It changes only when a test's handlers say an action or a discovery changes it. */
function fakeDriver({ opening, act = () => {}, discover = () => [] }: FakeBehavior = {}): Driver {
    return {
        async connect() {
            let page: FakePage = { text: "Start", diagnostics: [], pending: false, ...structuredClone(opening) };
            let observedText: string | undefined;

            return {
                async open() {},
                async read(discovering) {
                    let controls = discovering ? discover(page) : [];
                    let observations = page.text == observedText ? [] : [{ url: "http://app.test/", text: page.text, timeMs: Date.now(), values: [] }];
                    observedText = page.text;
                    return { observations, diagnostics: page.diagnostics.splice(0), pending: page.pending, controls };
                },
                async perform(action) {
                    act(page, action);
                    return { timeMs: Date.now(), matches: [] };
                },
                // Stands in for the browser, which also evaluates the script as an awaited expression.
                evaluate: async script => await (0, eval)(script),
                screenshot: async () => "",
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
