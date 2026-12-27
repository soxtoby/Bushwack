import type { Action, Condition, Diagnostic, Locator, Page, Predicate, Requirement, Rule, State, Step, Verdict } from "./api.js";
import type { Observation, Reading, Watch } from "./driver.js";

export class Violation extends Error {
    constructor(readonly rule: string, readonly detail: string, readonly reason = detail) {
        super(rule + " — " + detail);
    }
}

interface Obligation {
    rule: string;
    requirement: Requirement;
    startMs: number;
    deadlineMs: number;
    skipped?: Observation;
}

export class Monitor {
    watch: Watch = { conditions: [], locators: [] };
    hits: Record<string, number> = Object.create(null);
    latest?: Observation;
    private pending: Obligation[] = [];
    private diagnostics: Diagnostic[] = [];
    private holding = new Set<string>();
    private expected: Condition[];
    private changed: Set<Condition>;
    private conditionIndices = new Map<Condition<unknown>, number>();
    private conditionKeys = new Map<string, number>();
    private locatorIndices = new Map<Locator, number>();
    private locatorKeys = new Map<string, number>();
    private lastActionMs = 0;
    private stepsBeforeLastAction = 0;

    constructor(private readonly rules: readonly Rule[], steps: readonly Step[], locators: Locator[], private readonly performed: readonly Step[]) {
        // Keep the caller's locator prefix indices intact because explore() indexes into them by position.
        this.watch.locators = [...locators];
        for (let [index, locator] of locators.entries())
            this.locatorKeys.set(JSON.stringify(locator), index);

        for (let { name: ruleName, formula } of rules) {
            this.hits[ruleName] = 0;
            if (formula.kind == "after") {
                this.registerLocator(formula.action.target);
                this.registerRequirement(formula.then);
            } else if (formula.kind == "when") {
                this.register(formula.condition);
                if (isRequirement(formula.then))
                    this.registerRequirement(formula.then);
                else
                    this.register(formula.then);
            } else if (isRequirement(formula)) {
                this.registerRequirement(formula);
            } else if (formula.kind == "always" || formula.kind == "never") {
                this.register(formula.condition);
            }
        }

        this.expected = steps.flatMap(step => step.kind == "expect" ? [step.condition] : []);
        for (let condition of this.expected)
            this.register(condition);
        // Nothing is on screen before the page opens, so only an expected absence already holds.
        this.changed = new Set(this.expected.filter(condition => condition.kind != "hidden"));
    }

    get waiting() {
        return this.pending.length > 0;
    }

    get untriggered() {
        return this.rules.flatMap(({ name: ruleName, formula }) =>
            (formula.kind == "after" || formula.kind == "when") && !this.hits[ruleName] ? [ruleName] : []);
    }

    action(action: Action, trigger: { matches: number[]; timeMs: number }) {
        this.lastActionMs = trigger.timeMs;
        this.stepsBeforeLastAction = this.performed.length - 1;
        this.changed.clear();
        this.noteFalseExpectations();
        for (let { name: ruleName, formula } of this.rules) {
            if (formula.kind == "after" && formula.action.kind == action.kind
                && trigger.matches.includes(this.locatorIndices.get(formula.action.target)!)
                && (formula.action.kind == "click" || action.kind != "click" && formula.action.value == action.value))
                this.start(ruleName, formula.then, trigger.timeMs);
        }
    }

    observe(reading: Reading) {
        this.diagnostics.push(...reading.diagnostics);
        for (let state of reading.observations) {
            let initial = !this.latest;
            this.latest = state;
            if (state.timeMs <= this.lastActionMs)
                this.changed.clear();
            this.noteFalseExpectations();
            for (let { name: ruleName, formula } of this.rules) {
                if (formula.kind == "always" || formula.kind == "never") {
                    this.hit(ruleName);
                    let result = this.test(formula.condition);
                    if (typeof result == "object" || result != (formula.kind == "always")) {
                        let detail = formula.kind == "always" ? "The required condition was false." : "A forbidden condition was true.";
                        throw new Violation(ruleName, explain(result, detail), formula.kind);
                    }
                } else if (formula.kind == "when") {
                    this.checkWhen(ruleName, formula.condition, formula.then, state);
                } else if (initial && isRequirement(formula)) {
                    this.start(ruleName, formula, state.timeMs, state);
                }
            }
            this.pending = this.pending.filter(item => this.outstanding(item, state));
        }
    }

    /** Judges the diagnostics not yet accepted against the latest screen. One that fails is judged again by the next call. */
    judgeDiagnostics() {
        let state: State = this.latest ?? { url: "", text: "", timeMs: 0 };
        while (this.diagnostics.length) {
            let event = this.diagnostics[0]!;
            for (let { name: ruleName, formula } of this.rules) {
                if (formula.kind == "diagnostic" && !formula.accepts(event, state))
                    throw new Violation(ruleName, event.message);
            }
            this.diagnostics.shift();
        }
    }

    async checkSettled(page: Page) {
        for (let { name: ruleName, formula } of this.rules) {
            if (formula.kind == "settled" && this.latest) {
                this.hit(ruleName);
                let verdict: Verdict;
                try {
                    verdict = await formula.check(this.latest, page, this.performed);
                } catch (error) {
                    verdict = { failure: error instanceof Error ? error.message : String(error) };
                }

                if (typeof verdict == "object" || !verdict)
                    throw new Violation(ruleName, explain(verdict, "The check failed once the page had settled."), "settled");
            }
        }
    }

    /** Whether an expectation has been false at any point from just before the last action. */
    hasChanged(condition: Condition) {
        return this.changed.has(condition);
    }

    checkClock(timeMs: number) {
        for (let item of this.pending)
            this.checkDeadline(item, timeMs);
    }

    test<T>(condition: Predicate<T>): T | boolean {
        if (!this.latest)
            return false;

        if (typeof condition == "function")
            return condition(this.latest, this.stepsBefore(this.latest));

        let sampled = this.latest.values[this.conditionIndices.get(condition)!];
        if (condition.kind == "value")
            return sampled == (typeof condition.value == "function" ? condition.value() : condition.value);

        return !!sampled;
    }

    /** The page can change just before an action and only be read after it. */
    private stepsBefore(state: State) {
        return state.timeMs <= this.lastActionMs ? this.performed.slice(0, this.stepsBeforeLastAction) : this.performed;
    }

    private noteFalseExpectations() {
        for (let condition of this.expected) {
            if (!this.test(condition))
                this.changed.add(condition);
        }
    }

    private checkWhen(rule: string, condition: Predicate, then: Predicate | Requirement, state: Observation) {
        let holds = !!this.test(condition);
        if (!isRequirement(then)) {
            if (holds) {
                this.hit(rule);
                if (!this.test(then))
                    throw new Violation(rule, "The trigger matched, but the required condition was false.", "when");
            }
        } else {
            let becameTrue = holds && !this.holding.has(rule);
            if (becameTrue)
                this.start(rule, then, state.timeMs, state);

            if (holds)
                this.holding.add(rule);
            else
                this.holding.delete(rule);
        }
    }

    private registerRequirement(requirement: Requirement) {
        this.register(requirement.condition);
        if (requirement.kind == "until")
            this.register(requirement.end);
    }

    private register(predicate: Predicate<unknown>) {
        if (typeof predicate != "function") {
            let key = JSON.stringify({ kind: predicate.kind, target: predicate.target });
            let index = this.conditionKeys.get(key);
            if (index == null) {
                index = this.watch.conditions.length;
                this.watch.conditions.push(predicate);
                this.conditionKeys.set(key, index);
            }
            this.conditionIndices.set(predicate, index);
        }
    }

    private registerLocator(locator: Locator) {
        let key = JSON.stringify(locator);
        let index = this.locatorKeys.get(key);
        if (index == null) {
            index = this.watch.locators.length;
            this.watch.locators.push(locator);
            this.locatorKeys.set(key, index);
        }
        this.locatorIndices.set(locator, index);
    }

    private hit(rule: string) {
        this.hits[rule] = (this.hits[rule] ?? 0) + 1;
    }

    private start(rule: string, requirement: Requirement, startMs: number, trigger?: Observation) {
        this.hit(rule);
        let timeoutMs = requirement.kind == "next" ? 3000 : requirement.timeoutMs;
        let skipped = requirement.kind == "next" ? trigger : undefined;
        this.pending.push({ rule, requirement, startMs, deadlineMs: startMs + timeoutMs, skipped });
    }

    private outstanding(item: Obligation, state: Observation) {
        if (state.timeMs < item.startMs || state == item.skipped)
            return true;

        this.checkDeadline(item, state.timeMs);
        let { requirement, rule } = item;
        if (requirement.kind == "until" && this.test(requirement.end))
            return false;

        let satisfied = this.test(requirement.condition);
        if (requirement.kind != "eventually" && !satisfied)
            throw new Violation(rule, requirement.kind == "next" ? "The condition was false at the next observation." : "The condition stopped holding before the end condition was met.", requirement.kind);

        return requirement.kind == "until" || !satisfied;
    }

    private checkDeadline(item: Obligation, timeMs: number) {
        if (timeMs > item.deadlineMs)
            throw new Violation(item.rule, item.requirement.kind + " timed out after " + (item.deadlineMs - item.startMs) + " ms");
    }
}

function explain(verdict: Verdict, detail: string) {
    return typeof verdict == "object" ? verdict.failure : detail;
}

function isRequirement(value: Predicate | Requirement | Rule["formula"]): value is Requirement {
    return typeof value == "object" && ["next", "eventually", "until"].includes(value.kind);
}
