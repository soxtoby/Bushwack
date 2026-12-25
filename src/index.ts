import * as fc from "fast-check";
import { setTimeout as delay } from "node:timers/promises";
import type { Action, Locator, Page, Property, Step } from "./api.js";
import type { Control, Driver, Session } from "./driver.js";
import { explorer, type Exploration, type Options } from "./explore.js";
import { Monitor, Violation } from "./monitor.js";
import { Failure, save, type Frame, type Report, type Result, type Trace } from "./report.js";

export * from "./api.js";
export type * from "./driver.js";
export type { Exploration, Options };
export { Failure, htmlReport, regression, type Report, type Result, type Trace } from "./report.js";

export interface Config {
    driver: Driver;
    url: string;
    reset?: (steps: readonly Step[]) => void | Promise<void>;
    resolve?: (action: Action) => Action | Promise<Action>;
    properties?: readonly Property[];
    report?: string | Report;
    capture?: "failure" | "always" | "never";
    timeoutMs?: number;
}

type Choose = (controls: Control[], url: string) => Action | undefined;
type Scenario = readonly Step[];

export function browser(config: Config) {
    if (!["http:", "https:"].includes(new URL(config.url).protocol))
        throw new TypeError("Expected an HTTP or HTTPS application URL");
    if (config.timeoutMs != null && (!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0))
        throw new RangeError("Expected a positive finite timeout in milliseconds");

    config = { ...config, properties: collectProperties(config.properties) };

    return {
        run(scenario: Scenario | fc.Arbitrary<Scenario>, options: Options = {}) {
            return suite(config, options, async (attempt, seed) => {
                if (Array.isArray(scenario))
                    return attempt(scenario);

                let failure: Failure | undefined;
                let property = fc.asyncProperty(scenario as fc.Arbitrary<Scenario>, async steps => {
                    let current = await attempt(steps, !!failure);
                    if (current && (!failure || sameFailure(failure, current))) {
                        failure = current;
                        return false;
                    }
                    return true;
                });
                try {
                    await fc.assert(property, { seed, numRuns: options.runs ?? 10 });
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
                let setup = options.setup ?? [];
                let walks = await fc.sample(plan.walks, { seed, numRuns: options.runs ?? 1 });
                for (let walk of walks) {
                    let choices = walk.map(input => (controls: Control[], url: string) => plan.choose(controls, url, input));
                    let failure = await attempt(setup, false, plan.locators, choices);
                    if (failure)
                        return minimize(failure, setup.length, attempt);
                }
            });
        },
        replay(trace: Trace | Scenario) {
            return suite(config, {}, attempt => attempt("steps" in trace ? trace.steps : trace));
        }
    };
}

function collectProperties(properties: readonly Property[] = []) {
    if (!Array.isArray(properties))
        throw new TypeError("Expected an array of named properties");

    let names = new Set<string>();
    for (let check of properties) {
        if (typeof check?.name != "string" || !check.name.trim() || !check.formula)
            throw new TypeError("Each property needs a non-empty name and a formula");
        if (names.has(check.name))
            throw new Error("Duplicate property name " + JSON.stringify(check.name));

        names.add(check.name);
    }
    return [...properties];
}

type Attempt = (steps: Scenario, shrinking?: boolean, locators?: Locator[], choices?: Choose[]) => Promise<Failure | undefined>;

async function suite(config: Config, options: Options, run: (attempt: Attempt, seed: number) => Promise<Failure | void>): Promise<Result> {
    if (options.runs != null && (!Number.isSafeInteger(options.runs) || options.runs < 1))
        throw new RangeError("Expected at least one run");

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

    async function attempt(steps: Scenario, shrinking = false, locators: Locator[] = [], choices: Choose[] = []) {
        let performed: Step[] = [];
        let monitor = new Monitor(config.properties ?? [], steps, locators, performed);
        let trace: Trace = { steps: performed, frames: [], hits: monitor.hits, untriggered: [], shrinking, replayedRunIndex };
        await config.reset?.(steps);
        let session = await config.driver.connect();
        result.runs.push(trace);
        try {
            await execute(config, session, monitor, trace, steps, choices, capture == "always" || replayedRunIndex != null);
        } catch (error) {
            trace.failure = error instanceof Error ? error.message : String(error);
            if (error instanceof Violation)
                trace.violation = { property: error.property, detail: error.detail };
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

async function execute(config: Config, session: Session, monitor: Monitor, trace: Trace, steps: Scenario, choices: Choose[], screenshots: boolean) {
    let timeoutMs = config.timeoutMs ?? 4000;
    let frame: Frame;
    let page: Page = {
        read: (callback, argument) => session.evaluate("(" + callback + ")(" + JSON.stringify(argument) + ")") as Promise<any>
    };

    async function read(discover: boolean) {
        let reading = await session.read(discover);
        frame.diagnostics.push(...reading.diagnostics);
        frame.observations += reading.observations.length;
        frame.url = reading.observations.at(-1)?.url ?? monitor.latest?.url;
        monitor.observe(reading);
        monitor.checkClock(Date.now());
        return reading;
    }

    async function settle(step?: Step) {
        let startedMs = Date.now();
        let quietMs = startedMs;
        let ready = false;
        do {
            let reading = await read(false);

            if (reading.pending || reading.observations.length)
                quietMs = Date.now();

            ready = Date.now() - quietMs >= 40 && (step?.kind != "expect" || monitor.test(step.condition));
            if (!ready && Date.now() - startedMs > timeoutMs)
                throw new Error(step?.kind == "expect" ? "Expected " + JSON.stringify(step.condition) : "Page did not settle");

            if (!ready)
                await delay(10);
        } while (!ready);

        monitor.judgeDiagnostics();
    }

    async function step(action?: Step) {
        frame = { label: describe(action), diagnostics: [], observations: 0 };
        trace.frames.push(frame);
        if (action)
            trace.steps.push(action);

        if (!action)
            await session.open(config.url, monitor.watch);
        else if (action.kind != "expect")
            monitor.action(action, await session.perform(await config.resolve?.(action) ?? action));

        await settle(action);
        await monitor.checkSettled(page);
        if (screenshots)
            frame.image = await session.screenshot();
    }

    try {
        await step();
        for (let action of steps)
            await step(action);

        for (let choose of choices) {
            let reading = await read(true);
            monitor.judgeDiagnostics();
            let action = choose(reading.controls, monitor.latest!.url);
            if (!action)
                break;

            await step(action);
        }

        if (config.report)
            await read(false);

        while (monitor.waiting)
            await settle();

        monitor.judgeDiagnostics();
    } catch (error) {
        // A failed request or logged error usually explains what went wrong after it, so one still waiting to be judged is reported first.
        monitor.judgeDiagnostics();
        throw error;
    }
}

function describe(step?: Step) {
    if (!step)
        return "Open page";

    let { target, value } = step.kind == "expect" ? step.condition : { ...step, value: "value" in step ? step.value : undefined };
    let verb = step.kind == "expect" ? "Expect " + step.condition.kind : step.kind[0]!.toUpperCase() + step.kind.slice(1);
    return verb + " " + (target.options?.name ?? target.value) + (value == null ? "" : " · " + value);
}

async function minimize(failure: Failure, prefix: number, attempt: Attempt) {
    let steps = failure.trace.steps;
    for (let index = steps.length - 1; index >= prefix; index--) {
        let candidate = await attempt(steps.toSpliced(index, 1), true);
        if (candidate && sameFailure(failure, candidate)) {
            failure = candidate;
            steps = candidate.trace.steps;
        }
    }
    return failure;
}

function sameFailure(original: Failure, candidate: Failure) {
    if (original.cause instanceof Violation && candidate.cause instanceof Violation)
        return original.cause.property == candidate.cause.property && original.cause.reason == candidate.cause.reason;

    return original.trace.failure == candidate.trace.failure;
}

