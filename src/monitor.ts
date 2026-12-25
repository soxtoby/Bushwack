import type { Action, Diagnostic, Locator, Page, Predicate, Property, Requirement, State, Step, Verdict } from "./api.js";
import type { Observation, Reading, Watch } from "./driver.js";

export class Violation extends Error {
    constructor(readonly property: string, readonly detail: string, readonly reason = detail) {
        super(property + " — " + detail);
    }
}

interface Obligation {
    property: string;
    rule: Requirement;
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

    constructor(private readonly properties: readonly Property[], steps: readonly Step[], locators: Locator[], private readonly performed: readonly Step[]) {
        this.watch.locators = [...locators];
        for (let { name: propertyName, formula } of properties) {
            this.hits[propertyName] = 0;
            if (formula.kind == "after") {
                this.watch.locators.push(formula.action.target);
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

        for (let step of steps) {
            if (step.kind == "expect")
                this.watch.conditions.push(step.condition);
        }
    }

    get waiting() {
        return this.pending.length > 0;
    }

    get untriggered() {
        return this.properties.flatMap(({ name: propertyName, formula }) =>
            (formula.kind == "after" || formula.kind == "when") && !this.hits[propertyName] ? [propertyName] : []);
    }

    action(action: Action, trigger: { matches: number[]; timeMs: number }) {
        for (let { name: propertyName, formula } of this.properties) {
            if (formula.kind == "after" && formula.action.kind == action.kind
                && trigger.matches.includes(this.watch.locators.indexOf(formula.action.target))
                && (formula.action.kind == "click" || action.kind != "click" && formula.action.value == action.value))
                this.start(propertyName, formula.then, trigger.timeMs);
        }
    }

    observe(reading: Reading) {
        this.diagnostics.push(...reading.diagnostics);
        for (let state of reading.observations) {
            let initial = !this.latest;
            this.latest = state;
            for (let { name: propertyName, formula } of this.properties) {
                if (formula.kind == "always" || formula.kind == "never") {
                    this.hit(propertyName);
                    let result = this.test(formula.condition);
                    if (typeof result == "object" || result != (formula.kind == "always")) {
                        let detail = formula.kind == "always" ? "The required condition was false." : "A forbidden condition was true.";
                        throw new Violation(propertyName, explain(result, detail), formula.kind);
                    }
                } else if (formula.kind == "when") {
                    this.checkWhen(propertyName, formula.condition, formula.then, state);
                } else if (initial && isRequirement(formula)) {
                    this.start(propertyName, formula, state.timeMs, state);
                }
            }
            this.pending = this.pending.filter(item => this.outstanding(item, state));
        }
    }

    /** Judges the diagnostics gathered since the last call against the screen the page has settled on. */
    judgeDiagnostics() {
        let state: State = this.latest ?? { url: "", text: "", timeMs: 0 };
        for (let event of this.diagnostics.splice(0)) {
            for (let { name: propertyName, formula } of this.properties) {
                if (formula.kind == "diagnostic" && !formula.accepts(event, state))
                    throw new Violation(propertyName, event.message);
            }
        }
    }

    async checkSettled(page: Page) {
        for (let { name: propertyName, formula } of this.properties) {
            if (formula.kind == "settled" && this.latest) {
                this.hit(propertyName);
                let verdict: Verdict;
                try {
                    verdict = await formula.check(this.latest, page, this.performed);
                } catch (error) {
                    verdict = { failure: error instanceof Error ? error.message : String(error) };
                }

                if (typeof verdict == "object" || !verdict)
                    throw new Violation(propertyName, explain(verdict, "The check failed once the page had settled."), "settled");
            }
        }
    }

    checkClock(timeMs: number) {
        for (let item of this.pending)
            this.checkDeadline(item, timeMs);
    }

    test<T>(condition: Predicate<T>): T | boolean {
        if (!this.latest)
            return false;

        if (typeof condition == "function")
            return condition(this.latest, this.performed);

        let sampled = this.latest.values[this.watch.conditions.indexOf(condition)];
        if (condition.kind == "value")
            return sampled == (typeof condition.value == "function" ? condition.value() : condition.value);

        return !!sampled;
    }

    private checkWhen(property: string, condition: Predicate, then: Predicate | Requirement, state: Observation) {
        let holds = !!this.test(condition);
        if (!isRequirement(then)) {
            if (holds) {
                this.hit(property);
                if (!this.test(then))
                    throw new Violation(property, "The trigger matched, but the required condition was false.", "when");
            }
        } else {
            let becameTrue = holds && !this.holding.has(property);
            if (becameTrue)
                this.start(property, then, state.timeMs, state);

            if (holds)
                this.holding.add(property);
            else
                this.holding.delete(property);
        }
    }

    private registerRequirement(rule: Requirement) {
        this.register(rule.condition);
        if (rule.kind == "until")
            this.register(rule.end);
    }

    private register(predicate: Predicate<unknown>) {
        if (typeof predicate != "function")
            this.watch.conditions.push(predicate);
    }

    private hit(property: string) {
        this.hits[property] = (this.hits[property] ?? 0) + 1;
    }

    private start(property: string, rule: Requirement, startMs: number, trigger?: Observation) {
        this.hit(property);
        let timeoutMs = rule.kind == "next" ? 3000 : rule.timeoutMs;
        let skipped = rule.kind == "next" ? trigger : undefined;
        this.pending.push({ property, rule, startMs, deadlineMs: startMs + timeoutMs, skipped });
    }

    private outstanding(item: Obligation, state: Observation) {
        if (state.timeMs < item.startMs || state == item.skipped)
            return true;

        this.checkDeadline(item, state.timeMs);
        let { rule, property } = item;
        if (rule.kind == "until" && this.test(rule.end))
            return false;

        let satisfied = this.test(rule.condition);
        if (rule.kind != "eventually" && !satisfied)
            throw new Violation(property, rule.kind == "next" ? "The condition was false at the next observation." : "The condition stopped holding before the end condition was met.", rule.kind);

        return rule.kind == "until" || !satisfied;
    }

    private checkDeadline(item: Obligation, timeMs: number) {
        if (timeMs > item.deadlineMs)
            throw new Violation(item.property, item.rule.kind + " timed out after " + (item.deadlineMs - item.startMs) + " ms");
    }
}

function explain(verdict: Verdict, detail: string) {
    return typeof verdict == "object" ? verdict.failure : detail;
}

function isRequirement(value: Predicate | Requirement | Property["formula"]): value is Requirement {
    return typeof value == "object" && ["next", "eventually", "until"].includes(value.kind);
}
