import type { Action, Locator, Predicate, Property, Requirement, Step } from "./api.js";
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
}

export class Monitor {
    watch: Watch = { conditions: [], locators: [] };
    hits: Record<string, number> = Object.create(null);
    latest?: Observation;
    private pending: Obligation[] = [];

    constructor(private readonly properties: readonly Property[], steps: readonly Step[], locators: Locator[]) {
        this.watch.locators = [...locators];
        for (let { name: propertyName, formula } of properties) {
            this.hits[propertyName] = 0;
            if (formula.kind == "after") {
                this.watch.locators.push(formula.action.target);
                this.register(formula.then);
            } else if (formula.kind != "diagnostic") {
                this.register(formula);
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
        for (let event of reading.diagnostics) {
            for (let { name: propertyName, formula } of this.properties) {
                if (formula.kind == "diagnostic" && !formula.accepts(event))
                    throw new Violation(propertyName, event.message);
            }
        }

        for (let state of reading.observations) {
            let initial = !this.latest;
            this.latest = state;
            for (let { name: propertyName, formula } of this.properties) {
                if (formula.kind == "always" || formula.kind == "never") {
                    this.hit(propertyName);
                    let result = this.test(formula.condition);
                    if (typeof result == "object")
                        throw new Violation(propertyName, result.failure, formula.kind);
                    if (result != (formula.kind == "always")) {
                        let detail = formula.kind == "always" ? "The required condition was false." : "A forbidden condition was true.";
                        throw new Violation(propertyName, detail, formula.kind);
                    }
                } else if (formula.kind == "when" && this.test(formula.condition)) {
                    this.hit(propertyName);
                    if (!this.test(formula.then))
                        throw new Violation(propertyName, "The trigger matched, but the required condition was false.", "when");
                } else if (initial && (formula.kind == "next" || formula.kind == "eventually" || formula.kind == "until")) {
                    this.start(propertyName, formula, state.timeMs);
                }
            }
            this.pending = this.pending.filter(item => this.outstanding(item, state, initial));
        }
    }

    checkClock(timeMs: number) {
        for (let item of this.pending)
            this.checkDeadline(item, timeMs);
    }

    test<T>(condition: Predicate<T>): T | boolean {
        if (!this.latest)
            return false;

        return typeof condition == "function" ? condition(this.latest)
            : !!this.latest.values[this.watch.conditions.indexOf(condition)];
    }

    private register(rule: { condition: Predicate<unknown>; end?: Predicate; then?: Predicate }) {
        for (let value of [rule.condition, rule.end, rule.then]) {
            if (value && typeof value != "function")
                this.watch.conditions.push(value);
        }
    }

    private hit(property: string) {
        this.hits[property] = (this.hits[property] ?? 0) + 1;
    }

    private start(property: string, rule: Requirement, startMs: number) {
        this.hit(property);
        let timeoutMs = rule.kind == "next" ? 3000 : rule.timeoutMs;
        this.pending.push({ property, rule, startMs, deadlineMs: startMs + timeoutMs });
    }

    private outstanding(item: Obligation, state: Observation, initial: boolean) {
        if (state.timeMs < item.startMs || initial && item.rule.kind == "next")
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
