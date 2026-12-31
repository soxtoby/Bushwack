import type { Action, Condition, Diagnostic, Locator, Navigation, NetworkChange, Page, Predicate, Requirement, Rule, State, Step, Verdict } from "./api.js";
import type { Observation, Reading, Trigger, Watch } from "./driver.js";

export class Violation extends Error {
    constructor(readonly rule: string, readonly detail: string, readonly reason = detail) {
        super(rule + " — " + detail);
    }
}

/** What exploration looks for on the page besides controls. */
export type Discovery = Pick<Watch, "drags" | "gestures">;

interface Obligation {
    rule: string;
    requirement: Requirement;
    startMs: number;
    deadlineMs: number;
    skipped?: Observation;
}

export class Monitor {
    readonly watch: Watch;
    hits: Record<string, number> = Object.create(null);
    latest?: Observation;
    private pending: Obligation[] = [];
    private diagnostics: Diagnostic[] = [];
    private holding = new Set<string>();
    private expected: Condition[];
    private changed = new Set<Condition>();
    private conditionIndices = new Map<Condition<unknown>, number>();
    private locatorIndices = new Map<Locator, number>();
    private lastActionMs = 0;
    private stepsBeforeLastAction = 0;
    private openedDocument = true;

    constructor(private readonly rules: readonly Rule[], steps: readonly Step[], locators: Locator[], private readonly performed: readonly Step[], discovery: Discovery = {}) {
        // Keep the caller's locator prefix indices intact because explore() indexes into them by position.
        this.watch = { ...discovery, conditions: [], locators: [...locators] };
        let conditionKeys = new Map<string, number>();
        let locatorKeys = new Map(locators.map((locator, index) => [JSON.stringify(locator), index]));
        let registerCondition = (predicate: Predicate<unknown>) => {
            if (typeof predicate != "function")
                intern(this.watch.conditions, conditionKeys, this.conditionIndices, predicate, JSON.stringify({ kind: predicate.kind, target: predicate.target }));
        };
        let registerRequirement = (requirement: Requirement) => {
            registerCondition(requirement.condition);
            if (requirement.kind == "until")
                registerCondition(requirement.end);
        };

        for (let { name: ruleName, formula } of rules) {
            this.hits[ruleName] = 0;
            if (formula.kind == "after") {
                intern(this.watch.locators, locatorKeys, this.locatorIndices, formula.action.target, JSON.stringify(formula.action.target));
                registerRequirement(formula.then);
            } else if (formula.kind == "when") {
                registerCondition(formula.condition);
                if (isRequirement(formula.then))
                    registerRequirement(formula.then);
                else
                    registerCondition(formula.then);
            } else if (isRequirement(formula)) {
                registerRequirement(formula);
            } else if (formula.kind == "always" || formula.kind == "never") {
                registerCondition(formula.condition);
            }
        }

        this.expected = steps.flatMap(step => step.kind == "expect" ? [step.condition] : []);
        for (let condition of this.expected)
            registerCondition(condition);
        this.forgetChanges();
    }

    get waiting() {
        return this.pending.length > 0;
    }

    get untriggered() {
        return this.rules.flatMap(({ name: ruleName, formula }) =>
            (formula.kind == "after" || formula.kind == "when") && !this.hits[ruleName] ? [ruleName] : []);
    }

    action(action: Action | Navigation | NetworkChange, trigger: Trigger) {
        this.lastActionMs = trigger.timeMs;
        this.stepsBeforeLastAction = this.performed.length - 1;
        this.openedDocument = !!trigger.newDocument;
        this.forgetChanges();
        this.noteFalseExpectations();
        if ("target" in action)
            this.startAfter(action, trigger);
    }

    observe(reading: Reading) {
        this.diagnostics.push(...reading.diagnostics);
        for (let state of reading.observations) {
            let initial = !this.latest;
            this.latest = state;
            if (this.isBeforeLastAction(state))
                this.forgetChanges();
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

    /** Whether an expectation holds on the current page. What a page showed before another replaced it does not count. */
    holds(condition: Condition) {
        return !this.showsOldDocument && !!this.test(condition);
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
        return this.isBeforeLastAction(state) ? this.performed.slice(0, this.stepsBeforeLastAction) : this.performed;
    }

    private isBeforeLastAction(state: State) {
        return state.timeMs <= this.lastActionMs;
    }

    private get showsOldDocument() {
        return this.openedDocument && !!this.latest && this.isBeforeLastAction(this.latest);
    }

    /** Nothing is on screen before a document opens, so only an expected absence already holds. */
    private forgetChanges() {
        this.changed = new Set(this.openedDocument ? this.expected.filter(condition => condition.kind != "hidden") : []);
    }

    private noteFalseExpectations() {
        if (this.showsOldDocument)
            return;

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

    private hit(rule: string) {
        this.hits[rule] = (this.hits[rule] ?? 0) + 1;
    }

    private startAfter(action: Action, trigger: Trigger) {
        for (let { name: ruleName, formula } of this.rules) {
            if (formula.kind == "after" && formula.action.kind == action.kind
                && trigger.matches.includes(this.locatorIndices.get(formula.action.target)!)
                && hasDetails(action, formula.action))
                this.start(ruleName, formula.then, trigger.timeMs);
        }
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

function intern<T>(list: T[], keys: Map<string, number>, indices: Map<T, number>, item: T, key: string) {
    let index = keys.get(key);
    if (index == null) {
        index = list.length;
        list.push(item);
        keys.set(key, index);
    }
    indices.set(item, index);
}

/** Which element an action used is known from what matched, so only the rest is compared. An action with keys held down is not the plain one. */
function hasDetails(action: Action, { target, ...details }: Action) {
    let heldKeys = "modifiers" in action ? action.modifiers : undefined;
    return Object.entries({ modifiers: undefined, ...details }).every(([key, value]) =>
        JSON.stringify(value) == JSON.stringify(key == "modifiers" ? heldKeys : action[key as keyof Action]));
}

function explain(verdict: Verdict, detail: string) {
    return typeof verdict == "object" ? verdict.failure : detail;
}

function isRequirement(value: Predicate | Requirement | Rule["formula"]): value is Requirement {
    return typeof value == "object" && ["next", "eventually", "until"].includes(value.kind);
}
