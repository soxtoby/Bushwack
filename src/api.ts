export interface RoleOptions {
    name?: string;
    selected?: boolean;
    checked?: boolean;
    pressed?: boolean;
    expanded?: boolean;
    level?: number;
    busy?: boolean;
}

export interface Locator {
    by: "role" | "label" | "text" | "testId";
    value: string;
    options?: RoleOptions;
    scope?: Locator;
}

export let role = (value: string, options?: RoleOptions): Locator => ({ by: "role", value, options });
export let button = (accessibleName: string) => role("button", { name: accessibleName });
export let link = (accessibleName: string) => role("link", { name: accessibleName });
export let dialog = (accessibleName: string) => role("dialog", { name: accessibleName });
export let field = (value: string): Locator => ({ by: "label", value });
export let text = (value: string): Locator => ({ by: "text", value });
export let testId = (value: string): Locator => ({ by: "testId", value });
export let within = (scope: Locator, target: Locator): Locator => ({ ...target, scope });

export type Action =
    | { kind: "click"; target: Locator }
    | { kind: "fill" | "press" | "select"; target: Locator; value: string };

export type Expectation = { kind: "expect"; condition: Condition };
/** Leaves the current page the way a user would, keeping what the app has stored. */
export type Navigation =
    | { kind: "reload" }
    | { kind: "back" }
    | { kind: "open"; url: string };
/** The check is the source of a function that runs in the page, so a step read back from JSON still works. */
export type PageExpectation = { kind: "expectPage"; description: string; check: string; argument?: unknown };
export type Step = Action | Navigation | Expectation | PageExpectation;
export let click = (target: Locator): Action => ({ kind: "click", target });
export let fill = (target: Locator, value: string): Action => ({ kind: "fill", target, value });
export let press = (target: Locator, value: string): Action => ({ kind: "press", target, value });
export let select = (target: Locator, value: string): Action => ({ kind: "select", target, value });
export let reload = (): Navigation => ({ kind: "reload" });
export let back = (): Navigation => ({ kind: "back" });
/** The address can be relative to the application URL. */
export let open = (url: string): Navigation => ({ kind: "open", url });

export interface Condition<Value = string> {
    kind: "visible" | "hidden" | "disabled" | "enabled" | "readOnly" | "editable" | "value";
    target: Locator;
    value?: Value;
}

export let visible = (target: Locator): Condition => ({ kind: "visible", target });
export let hidden = (target: Locator): Condition => ({ kind: "hidden", target });
export let disabled = (target: Locator): Condition => ({ kind: "disabled", target });
export let enabled = (target: Locator): Condition => ({ kind: "enabled", target });
export let readOnly = (target: Locator): Condition => ({ kind: "readOnly", target });
export let editable = (target: Locator): Condition => ({ kind: "editable", target });
export let hasValue = <Value extends string | (() => string)>(target: Locator, value: Value): Condition<Value> => ({ kind: "value", target, value });
export let expectState = (condition: Condition): Step => ({ kind: "expect", condition });
export let expectVisible = (target: Locator) => expectState(visible(target));
/** Waits until a function that runs in the page returns true. It cannot capture local variables, so pass values through the argument. The description completes "Expected ...". */
export let expectPage = <A = undefined>(description: string, check: (argument: A) => Verdict | Promise<Verdict>, argument?: A): Step =>
    ({ kind: "expectPage", description, check: check.toString(), argument });

export interface State {
    url: string;
    text: string;
    timeMs: number;
}

export interface Page {
    /** Runs a standalone function in the page and returns its JSON result. The function cannot capture local variables, so pass values through the argument. */
    read<T, A = undefined>(callback: (argument: A) => T, argument?: A): Promise<Awaited<T>>;
}

export type Verdict = boolean | { failure: string };
export type Predicate<T = boolean> = Condition<string | (() => string)> | ((state: State, steps: readonly Step[]) => T);
export type Requirement =
    | { kind: "next"; condition: Predicate }
    | { kind: "eventually"; condition: Predicate; timeoutMs: number }
    | { kind: "until"; condition: Predicate; end: Predicate; timeoutMs: number };

export interface Diagnostic {
    kind: "console" | "exception" | "http" | "network";
    message: string;
    url?: string;
    status?: number;
}

export type Formula = Requirement
    | { kind: "always"; condition: Predicate<Verdict> }
    | { kind: "settled"; check: (state: State, page: Page, steps: readonly Step[]) => Verdict | Promise<Verdict> }
    | { kind: "never"; condition: Predicate }
    | { kind: "after"; action: Action; then: Requirement }
    | { kind: "when"; condition: Predicate; then: Predicate | Requirement }
    | { kind: "diagnostic"; accepts: (event: Diagnostic, state: State) => boolean };

export interface Rule {
    readonly name: string;
    readonly formula: Formula;
}

export function rule(ruleName: string, formula: Formula): Rule {
    return { name: ruleName, formula };
}

export let always = (condition: Predicate<Verdict>): Formula => ({ kind: "always", condition });
export let settled = (check: (state: State, page: Page, steps: readonly Step[]) => Verdict | Promise<Verdict>): Formula => ({ kind: "settled", check });
export let never = (condition: Predicate): Formula => ({ kind: "never", condition });
export let next = (condition: Predicate): Requirement => ({ kind: "next", condition });
export let eventually = (condition: Predicate) => ({
    within: (timeoutMs: number): Requirement => ({ kind: "eventually", condition, timeoutMs: duration(timeoutMs) })
});
export let until = (condition: Predicate, end: Predicate) => ({
    within: (timeoutMs: number): Requirement => ({ kind: "until", condition, end, timeoutMs: duration(timeoutMs) })
});
export let after = (action: Action, then: Requirement): Formula => ({ kind: "after", action, then });
export let when = (condition: Predicate, then: Predicate | Requirement): Formula => ({ kind: "when", condition, then });

export let noConsoleErrors = rule("No console errors", { kind: "diagnostic", accepts: event => event.kind != "console" });
export let noPageErrors = rule("No uncaught page errors", { kind: "diagnostic", accepts: event => event.kind != "exception" });
export let noFailedRequests = requestsExcept();

export function requestsExcept(allow: (event: Diagnostic, state: State) => boolean = () => false): Rule {
    return rule("No failed requests", {
        kind: "diagnostic",
        accepts: (event, state) => event.kind != "http" && event.kind != "network" || allow(event, state)
    });
}

function duration(timeoutMs: number) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
        throw new RangeError("Expected a positive finite timeout in milliseconds");

    return timeoutMs;
}
