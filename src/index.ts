import * as fc from "fast-check";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { Action, Download, DownloadExpectation, Expectation, Locator, Navigation, NetworkChange, Page, PageExpectation, Rule, Step, Verdict } from "./api.js";
import { describe } from "./describe.js";
import type { Driver, Gesture, Reading, Session } from "./driver.js";
import { explorer, type Exploration, type FileChoice, type Options, type Screen } from "./explore.js";
import { createFiles, describeFileName, hasName } from "./files.js";
import { Monitor, Violation, type Discovery } from "./monitor.js";
import { callInPage, limitInPage, toSource, type PageScript } from "./page.js";
import type { Respond } from "./respond.js";
import { Failure, save, type Frame, type Report, type Result, type Trace } from "./report.js";
import { chooseSteps, isFixed, type Scenario } from "./scenario.js";

export * from "./api.js";
export type * from "./driver.js";
export type { Exploration, FileChoice, Options, PageScript, Respond, Scenario };
export { Failure, htmlReport, regression, type Report, type Result, type Trace } from "./report.js";

export interface Config {
    driver: Driver;
    url: string;
    reset?: (steps: readonly Step[]) => void | Promise<void>;
    resolve?: (action: Action) => Action | Promise<Action>;
    /** Runs in every document before the app's own scripts, including after a reload. Nothing waits for it if it is async. */
    beforeLoad?: PageScript;
    /** Runs once in each run, before the app opens, on a blank page that shares the app's storage. The app opens once it finishes. */
    seed?: PageScript;
    /** Answers requests in place of the network, for as long as the run lasts. Any that it returns nothing for go ahead. */
    respond?: Respond;
    rules?: readonly Rule[];
    /** Origins the app may request things from, besides its own. */
    allowedOrigins?: readonly string[];
    report?: string | Report;
    capture?: "failure" | "always" | "never";
    timeoutMs?: number;
}

type Choose = (screen: Screen) => Action | Navigation | NetworkChange | undefined;

export function browser(config: Config) {
    if (!["http:", "https:"].includes(new URL(config.url).protocol))
        throw new TypeError("Expected an HTTP or HTTPS application URL");
    if (config.timeoutMs != null && (!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0))
        throw new RangeError("Expected a positive finite timeout in milliseconds");

    config = { ...config, rules: collectRules(config.rules), allowedOrigins: config.allowedOrigins?.map(toOrigin) };

    return {
        run(scenario: Scenario | fc.Arbitrary<Scenario>, options: Options = {}) {
            return suite(config, options, async (attempt, seed) => {
                let steps: Scenario = Array.isArray(scenario) ? scenario : [scenario as fc.Arbitrary<Scenario>];
                if (isFixed(steps))
                    return attempt(steps);

                let generated = chooseSteps(steps);
                let cases = await fc.sample(generated, { seed, numRuns: options.runs ?? 10 });
                let found = await findFailure(cases, options.concurrency ?? 1, chosen => attempt(chosen));
                if (!found)
                    return;

                let failure = found.failure;
                let first = true;
                let property = fc.asyncProperty(generated, async chosen => {
                    if (first) {
                        first = false;
                        return false;
                    }
                    let current = await attempt(chosen, true);
                    if (current && sameFailure(failure, current)) {
                        failure = current;
                        return false;
                    }
                    return true;
                });
                try {
                    await fc.assert(property, { seed, path: String(found.index) });
                } catch (error) {
                    if (!failure)
                        throw error;
                }

                return failure;
            });
        },
        explore(options: Exploration = {}) {
            return suite(config, options, async (attempt, seed) => {
                let plan = explorer(options);
                let walks = await fc.sample(fc.tuple(plan.walks, chooseSteps(options.setup ?? [])), { seed, numRuns: options.runs ?? 1 });
                let found = await findFailure(walks, options.concurrency ?? 1, ([walk, setup]) => {
                    let choices = walk.map(input => (screen: Screen) => plan.choose(screen, input));
                    return attempt(setup, false, { ...plan, choices });
                });
                if (found)
                    return minimize(found.failure, walks[found.index]![1].length, attempt);
            });
        },
        replay(trace: Trace | readonly Step[]) {
            return suite(config, {}, attempt => attempt("steps" in trace ? trace.steps : trace));
        }
    };
}

function collectRules(rules: readonly Rule[] = []) {
    if (!Array.isArray(rules))
        throw new TypeError("Expected an array of named rules");

    let names = new Set<string>();
    for (let check of rules) {
        if (typeof check?.name != "string" || !check.name.trim() || !check.formula)
            throw new TypeError("Each rule needs a non-empty name and a formula");
        if (names.has(check.name))
            throw new Error("Duplicate rule name " + JSON.stringify(check.name));

        names.add(check.name);
    }
    return [...rules];
}

function toOrigin(address: string) {
    let { protocol, hostname, origin } = new URL(address);
    if (!["http:", "https:"].includes(protocol) || hostname.includes("*"))
        throw new TypeError("Expected allowedOrigins to list full HTTP or HTTPS origins, not " + JSON.stringify(address));

    return origin;
}

function resolveAddress({ url: appUrl, allowedOrigins = [] }: Config, { url }: { url: string }): Navigation {
    let address = new URL(url, appUrl);
    if (![new URL(appUrl).origin, ...allowedOrigins].includes(address.origin))
        throw new Error("Cannot open " + address.href + " because its origin is not in allowedOrigins");

    return { kind: "open", url: address.href };
}

interface Walk {
    /** What the choices need to recognize on the page. */
    locators: Locator[];
    discovery?: Discovery;
    choices: Choose[];
    hasRevealed?(screen: Screen): boolean;
    giveUpOn?(hover: Action): void;
}

/** Keeps a page with many hidden controls of different kinds from filling a walk. */
const maxUselessHovers = 10;

type Attempt = (steps: readonly Step[], shrinking?: boolean, walk?: Walk) => Promise<Failure | undefined>;

async function suite(config: Config, options: Options, run: (attempt: Attempt, seed: number) => Promise<Failure | void>): Promise<Result> {
    if (options.runs != null && (!Number.isSafeInteger(options.runs) || options.runs < 1))
        throw new RangeError("Expected at least one run");
    if (options.concurrency != null && (!Number.isSafeInteger(options.concurrency) || options.concurrency < 1))
        throw new RangeError("Expected concurrency to be at least one");

    let seed = options.seed ?? Math.floor(Math.random() * 0x7fffffff);
    let result: Result = { runs: [], seed };
    let capture = config.report ? config.capture ?? "failure" : "never";
    let replayedRunIndex: number | undefined;

    let failure = await run(attempt, seed) ?? undefined;
    if (failure && capture == "failure") {
        replayedRunIndex = result.runs.indexOf(failure.trace);
        // A browser that fails to start for the replay must not hide the failure already found.
        let replayed = await attempt(failure.trace.steps).catch(() => undefined);
        if (replayed && sameFailure(failure, replayed))
            failure = replayed;
    }

    if (config.report)
        await save(config.report, result, failure);

    if (failure)
        throw failure;

    return result;

    async function attempt(steps: readonly Step[], shrinking = false, walk: Walk = { locators: [], choices: [] }) {
        let performed: Step[] = [];
        let monitor = new Monitor(config.rules ?? [], steps, walk.locators, performed, walk.discovery);
        let trace: Trace = { steps: performed, frames: [], hits: monitor.hits, untriggered: [], shrinking, replayedRunIndex };
        await config.reset?.(steps);
        let session = await config.driver.connect();
        result.runs.push(trace);
        try {
            await execute(config, session, monitor, trace, steps, walk, capture == "always" || replayedRunIndex != null);
        } catch (error) {
            trace.failure = error instanceof Error ? error.message : String(error);
            if (error instanceof Violation)
                trace.violation = { rule: error.rule, detail: error.detail };
            let frame = trace.frames.at(-1);
            if (frame && capture != "never")
                frame.image = await session.screenshot().catch(() => undefined);

            return new Failure(result, trace, error);
        } finally {
            trace.untriggered = monitor.untriggered;
            await session.close();
        }
    }
}

async function execute(config: Config, session: Session, monitor: Monitor, trace: Trace, steps: readonly Step[], walk: Walk, screenshots: boolean) {
    let timeoutMs = config.timeoutMs ?? 4000;
    let frame: Frame;
    let lastActiveMs = 0;
    let pending = false;
    let animating = false;
    let actionFinished = false;
    let checksPassed = false;
    let failedCheck: { error: unknown; activeMs: number } | undefined;
    let hasRules = (config.rules?.length ?? 0) > 0;
    let respondError: Error | undefined;
    let files = createFiles();
    let downloads: Download[] = [];
    let expectedDownloads = new Set<Download>();
    let uselessHovers = 0;
    let page: Page = {
        downloads,
        read: (callback, argument) => session.evaluate(callInPage(callback.toString(), argument)) as Promise<any>
    };

    try {
        await open();
        for (let step of steps)
            await take(step);

        let exploring = true;
        for (let index = 0; exploring && index < walk.choices.length; index++)
            exploring = await explore(walk.choices[index]!);
        if (!exploring)
            trace.endedEarly = true;

        if (monitor.waiting || pending || animating || hasRules && !(actionFinished && checksPassed)) {
            do
                await waitUntil(isQuiet, () => "Page did not settle", () => delay(5));
            while (monitor.waiting);
        }
    } catch (error) {
        if (respondError)
            throw respondError;

        // A failed request or logged error usually explains what went wrong after it, so one still waiting to be judged is reported first.
        monitor.judgeDiagnostics();
        throw error;
    } finally {
        await files.dispose();
    }

    async function open() {
        startFrame();
        await session.open(config.url, monitor.watch, config.allowedOrigins ?? [], {
            beforeLoad: config.beforeLoad && toSource(config.beforeLoad),
            seed: config.seed && limitInPage(toSource(config.seed), timeoutMs, 'Promise.reject(new Error("It did not finish"))'),
            respond: config.respond && answerRequest
        });
        await read();
        await takeScreenshot();
    }

    async function answerRequest(request: Request) {
        try {
            let response = await config.respond!(request) ?? undefined;
            if (response?.bodyUsed)
                throw new Error("The body of the response has already been used");

            return response;
        } catch (error) {
            respondError ??= new Error("The respond function failed: " + (error instanceof Error ? error.message : error), { cause: error });
            return Response.error();
        }
    }

    function take(step: Step) {
        switch (step.kind) {
            case "expect": return expect(step);
            case "expectPage": return expectPage(step);
            case "expectDownload": return expectDownload(step);
            case "reload":
            case "back":
            case "open":
            case "offline":
            case "online":
            case "respond": return changeSurroundings(step);
            default: return act(step);
        }
    }

    async function act(action: Action) {
        startFrame(action);
        let trigger = await perform(action, timeoutMs);
        if (!trigger) {
            let obstacle = await session.obstacle?.();
            throw new Error("No actionable match for " + JSON.stringify(action.target) + (obstacle ? ": " + obstacle : ""));
        }
        if (trigger.shortfall)
            throw new Error(trigger.shortfall + " for " + JSON.stringify(action.target));

        await takeScreenshot();
    }

    /** Nothing on the page shows when a user would move on or lose their connection, so the last action gets the time that exploration would give it. */
    async function changeSurroundings(step: Navigation | NetworkChange) {
        await settle();
        startFrame(step);
        await perform(step, timeoutMs);
        await takeScreenshot();
    }

    /** An expectation that was false when the action happened proves its result has arrived. Otherwise only a quiet page suggests it. */
    async function expect(step: Expectation) {
        let { condition } = step;
        startFrame(step);
        await waitUntil(
            () => {
                let holds = monitor.holds(condition);
                let proven = holds && (monitor.hasChanged(condition) || actionFinished && condition.kind != "hidden");
                let finished = proven || holds && isQuiet();
                actionFinished ||= finished;
                frame.waitedForQuiet = !proven && (frame.waitedForQuiet || holds && !finished);
                return finished;
            },
            () => "Expected " + JSON.stringify(condition),
            () => delay(2)
        );
        await takeScreenshot();
    }

    /** A check that was false first proves that something arrived. One that already holds may only be early, so it has to last until the page is quiet. */
    async function expectPage(step: PageExpectation) {
        startFrame(step);
        let deadlineMs = Date.now() + timeoutMs;
        let changed = false;
        let explanation = "";
        await waitUntil(
            async () => {
                let verdict = await checkInPage(callInPage(step.check, step.argument), Math.max(1, deadlineMs - Date.now()));
                let holds = verdict == true;
                changed ||= !holds;
                explanation = typeof verdict == "object" && verdict ? ": " + verdict.failure : "";
                let finished = holds && (changed || isQuiet());
                actionFinished ||= finished;
                return finished;
            },
            () => "Expected " + step.description + explanation,
            () => delay(20)
        );
        await takeScreenshot();
    }

    /** Nothing is downloaded before an action asks for it, so a file that arrives proves that the action finished. */
    async function expectDownload(step: DownloadExpectation) {
        startFrame(step);
        let deadlineMs = Date.now() + timeoutMs;
        let explanation = "";
        await waitUntil(
            async () => {
                let unexpected = downloads.filter(download => !expectedDownloads.has(download));
                let download = unexpected.find(candidate => hasName(candidate, step.name));
                let verdict = !!download && (!step.check || await checkDownload(download, step.check, step.argument, Math.max(1, deadlineMs - Date.now())));
                if (download)
                    explanation = typeof verdict == "object" && verdict ? ": " + verdict.failure : ": The check failed";
                else
                    explanation = unexpected.length ? ", but got " + unexpected.map(other => other.name).join(", ") : "";

                if (download && verdict == true) {
                    expectedDownloads.add(download);
                    actionFinished = true;
                }
                return verdict == true;
            },
            () => "Expected download " + describeFileName(step.name) + explanation,
            () => delay(20)
        );
        await takeScreenshot();
    }

    async function checkDownload(download: Download, check: string, argument: unknown, limitMs: number) {
        let contents = JSON.stringify(await readFile(download.path, "base64"));
        let file = `new File([Uint8Array.from(atob(${contents}), character => character.charCodeAt(0))], ${JSON.stringify(download.name)})`;
        return checkInPage(`(${check})(${file}, ${JSON.stringify(argument)})`, limitMs);
    }

    async function checkInPage(script: string, limitMs: number): Promise<Verdict> {
        try {
            return await session.evaluate(limitInPage(script, limitMs, '{ failure: "The check did not finish" }')) as Verdict;
        } catch (error) {
            return { failure: error instanceof Error ? error.message : String(error) };
        }
    }

    /** Takes one exploratory step. A control can disappear before it is used or be covered by something else, so the others are tried before it is tried again. */
    async function explore(choose: Choose) {
        let deadlineMs = Infinity;
        let unusable = new Set<string>();
        let attempts = 0;
        let available = 0;
        let action: Action | Navigation | NetworkChange | undefined;
        let performed = false;
        do {
            action = await findAction(screen => {
                available = screen.controls.length + screen.handles.length + screen.gestures.length;
                let untried = choose({
                    ...screen,
                    controls: screen.controls.filter(({ target }) => !unusable.has(useOf("use", target))),
                    handles: screen.handles.filter(({ target }) => !unusable.has(useOf("drag", target))),
                    gestures: screen.gestures.filter(({ kind, target }) => !unusable.has(useOf(kind, target)))
                });
                if (!untried)
                    unusable.clear();

                return untried ?? choose(screen);
            });
            if (action) {
                deadlineMs = Math.min(deadlineMs, Date.now() + timeoutMs);
                attempts++;
                startFrame(action);
                let happened = !!await perform(action, 100);
                // Even a hover that reveals nothing can affect what happens later, so it stays in the trace, but the walk still has a step to take.
                performed = happened && (action.kind != "hover" || await revealsControls(action));
                if (!performed) {
                    if (happened) {
                        uselessHovers++;
                        await takeScreenshot();
                    } else {
                        discardFrame();
                    }
                    if ("target" in action)
                        unusable.add(useOf(["drag", "doubleClick", "rightClick", "hover"].includes(action.kind) ? action.kind as "drag" | Gesture["kind"] : "use", action.target));
                }
            }
        } while (action && !performed && (Date.now() < deadlineMs || attempts < available));

        if (performed)
            await takeScreenshot();

        return performed;
    }

    /** Chooses from the controls on the page. A page can look finished while it is still loading or fading in, so one with nothing to choose is given time to show something. */
    async function findAction(choose: Choose) {
        let deadlineMs: number | undefined;
        let action: Action | Navigation | NetworkChange | undefined;
        do {
            await settle();
            let reading = await read(true);
            if (reading.diagnostics.length)
                await waitUntil(isQuiet, () => "Page did not settle", () => delay(5));

            action = choose(toScreen(reading));
            deadlineMs ??= Date.now() + timeoutMs;
        } while (!action && Date.now() < deadlineMs);

        return action;
    }

    function toScreen({ controls, handles = [], gestures = [] }: Reading): Screen {
        if (uselessHovers >= maxUselessHovers)
            gestures = gestures.filter(({ kind }) => kind != "hover");

        return { controls, handles, gestures, url: monitor.latest!.url, downloads, steps: trace.steps };
    }

    /** Nothing on the page says why a control is hidden, so the only way to learn whether a hover shows it is to try. */
    async function revealsControls(hover: Action) {
        let deadlineMs = Date.now() + Math.min(timeoutMs, 1000);
        let reading: Reading;
        let revealed: boolean;
        do {
            await settle();
            reading = await read(true);
            revealed = walk.hasRevealed!(toScreen(reading));
        } while (!revealed && (reading.animating || !isQuiet()) && Date.now() < deadlineMs);

        if (!revealed)
            walk.giveUpOn!(hover);
        return revealed;
    }

    async function settle() {
        await nextFrame();
        await waitUntil(reading => !isChanging(reading), () => "Page did not settle", nextFrame);
    }

    async function perform(action: Action | Navigation | NetworkChange, waitMs: number) {
        let trigger = "target" in action
            ? await session.perform(await withLocalFiles(await config.resolve?.(action) ?? action), waitMs)
            : await session.perform(action.kind == "open" ? resolveAddress(config, action) : action, timeoutMs);
        if (!trigger && !("target" in action))
            throw new Error("No page arrived in time");

        if (trigger) {
            monitor.action(action, trigger);
            actionFinished = false;
            checksPassed = false;
            await read();
        }
        return trigger;
    }

    async function withLocalFiles(action: Action): Promise<Action> {
        if (action.kind != "choose")
            return action;

        let paths = await Promise.all(action.files.map(source => files.locate(source, downloads)));
        return { ...action, files: paths.map(path => ({ path })) };
    }

    /** Waits for `arrived`, then for the checks to pass. A check that fails while the page is changing may only be early, so it fails the run once the page is quiet and its animations have ended. */
    async function waitUntil(arrived: (reading: Reading) => boolean | Promise<boolean>, failure: () => string, pause: () => Promise<unknown>) {
        let deadlineMs = Date.now() + timeoutMs;
        while (!await arrived(await read()) || !await passesChecks()) {
            if (Date.now() > deadlineMs)
                throw failedCheck?.error ?? new Error(failure());

            await pause();
        }
    }

    async function passesChecks() {
        let finished = isQuiet() && !animating;
        let unchangedSinceFailure = failedCheck?.activeMs == lastActiveMs;
        if (finished || !unchangedSinceFailure) {
            try {
                monitor.judgeDiagnostics();
                if (!checksPassed)
                    await monitor.checkSettled(page);
                checksPassed = true;
                failedCheck = undefined;
            } catch (error) {
                if (finished)
                    throw error;

                failedCheck = { error, activeMs: lastActiveMs };
            }
        }
        return !failedCheck;
    }

    /** Waits briefly for changes and animations to finish so the picture is clear. The limit keeps a slow request's loading state visible. */
    async function takeScreenshot() {
        if (screenshots) {
            let deadlineMs = Date.now() + 250;
            let reading: Reading;
            do {
                await nextFrame();
                reading = await read();
            } while ((isChanging(reading) || reading.animating) && Date.now() < deadlineMs);

            frame.image = await session.screenshot();
        }
    }

    async function read(discover = false) {
        let reading = await session.read(discover);
        frame.diagnostics.push(...reading.diagnostics);
        frame.observations += reading.observations.length;
        frame.url = reading.observations.at(-1)?.url ?? monitor.latest?.url;
        pending = reading.pending;
        animating = reading.animating;
        if (isChanging(reading))
            lastActiveMs = Date.now();
        downloads.push(...reading.downloads ?? []);
        if (reading.observations.length || reading.diagnostics.length || reading.downloads?.length)
            checksPassed = false;

        if (respondError)
            throw respondError;

        monitor.observe(reading);
        if (monitor.latest?.url.startsWith("chrome-error:"))
            throw new Error("The page could not be loaded");

        monitor.checkClock(Date.now());
        return reading;
    }

    function isQuiet() {
        return Date.now() - lastActiveMs >= 40;
    }

    function startFrame(step?: Step) {
        frame = { label: step ? describe(step) : "Open page", diagnostics: [], observations: 0 };
        trace.frames.push(frame);
        if (step)
            trace.steps.push(step);
    }

    function discardFrame() {
        trace.frames.pop();
        trace.steps.pop();
        frame = trace.frames.at(-1)!;
    }

    function nextFrame(): Promise<unknown> {
        // Navigating away discards the document along with its animation frames.
        return session.evaluate("new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))").catch(() => delay(5));
    }
}

/** The same element can be usable in one way and not in another. */
function useOf(use: "use" | "drag" | Gesture["kind"], target: Locator) {
    return use + " " + JSON.stringify(target);
}

function isChanging(reading: Reading) {
    return reading.pending || reading.observations.length > 0;
}

async function minimize(failure: Failure, prefix: number, attempt: Attempt) {
    let steps = failure.trace.steps;
    let tried = new Set([JSON.stringify(steps)]);
    let granularity = 2;

    while (steps.length > prefix) {
        let suffix = steps.length - prefix;
        let parts = Math.min(granularity, suffix);
        let reduced = false;

        for (let part = 0; part < parts; part++) {
            let start = prefix + Math.floor(part * suffix / parts);
            let end = prefix + Math.floor((part + 1) * suffix / parts);
            let next = steps.toSpliced(start, end - start);
            let key = JSON.stringify(next);
            if (tried.has(key))
                continue;

            tried.add(key);
            let candidate = await attempt(next, true);
            if (candidate && sameFailure(failure, candidate)) {
                failure = candidate;
                steps = candidate.trace.steps;
                granularity = Math.max(parts - 1, 2);
                reduced = true;
                break;
            }
        }

        if (!reduced) {
            if (parts >= suffix)
                break;

            granularity = Math.min(suffix, parts * 2);
        }
    }
    return failure;
}

async function findFailure<T>(items: readonly T[], concurrency: number, run: (item: T) => Promise<Failure | undefined>) {
    let next = 0;
    let failedIndex = Infinity;
    let failure: Failure | undefined;
    let workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (failedIndex == Infinity && next < items.length) {
            let index = next++;
            let current = await run(items[index]!);
            if (current && index < failedIndex) {
                failedIndex = index;
                failure = current;
            }
        }
    });
    await Promise.all(workers);
    return failure ? { index: failedIndex, failure } : undefined;
}

function sameFailure(original: Failure, candidate: Failure) {
    if (original.cause instanceof Violation && candidate.cause instanceof Violation)
        return original.cause.rule == candidate.cause.rule && original.cause.reason == candidate.cause.reason;

    return original.trace.failure == candidate.trace.failure;
}

