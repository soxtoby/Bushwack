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
    /** The position among the visible matches, counting from 0. */
    nth?: number;
}

export let role = (value: string, options?: RoleOptions): Locator => ({ by: "role", value, options });
export let button = (accessibleName: string) => role("button", { name: accessibleName });
export let link = (accessibleName: string) => role("link", { name: accessibleName });
export let dialog = (accessibleName: string) => role("dialog", { name: accessibleName });
export let field = (value: string): Locator => ({ by: "label", value });
export let text = (value: string): Locator => ({ by: "text", value });
export let testId = (value: string): Locator => ({ by: "testId", value });
export let within = (scope: Locator, target: Locator): Locator => ({ ...target, scope });
/** Picks one of several visible matches by its position, counting from 0. */
export let nth = (target: Locator, index: number): Locator => ({ ...target, nth: index });

export type Action =
    | { kind: "click" | "doubleClick" | "rightClick"; target: Locator; modifiers?: Modifier[] }
    | { kind: "hover"; target: Locator }
    | { kind: "press"; target: Locator; value: string; modifiers?: Modifier[] }
    | { kind: "fill" | "select"; target: Locator; value: string }
    | { kind: "choose"; target: Locator; files: FileSource[] }
    | { kind: "drag"; target: Locator; to: Locator | Offset; modifiers?: Modifier[] };

export type Modifier = "Control" | "Alt" | "Shift" | "Meta";

/** A distance in CSS pixels. */
export interface Offset {
    x: number;
    y: number;
}

export interface DragPath {
    /** What can be dragged. Unlike the target of an action, this can match any number of elements. */
    from: Locator;
    /** Where it can go. Every element that matches is a possible place. Without this, it can go anywhere nearby. */
    to?: Locator | Offset | readonly (Locator | Offset)[];
}

/** A path is relative to the working directory. The contents of other files are part of the step, so it can be read back from JSON. */
export type FileSource =
    | { path: string }
    | { name: string; text: string }
    | { name: string; base64: string }
    | { download: FileName };
export type FileName = string | { pattern: string; flags: string };

export type Expectation = { kind: "expect"; condition: Condition };
/** Leaves the current page the way a user would, keeping what the app has stored. */
export type Navigation =
    | { kind: "reload" }
    | { kind: "back" }
    | { kind: "open"; url: string };
/** The check is the source of a function that runs in the page, so a step read back from JSON still works. */
export type PageExpectation = { kind: "expectPage"; description: string; check: string; argument?: unknown };
export type DownloadExpectation = { kind: "expectDownload"; name: FileName; check?: string; argument?: unknown };
/** Changes how the network behaves until another step changes it back. */
export type NetworkChange =
    | { kind: "offline" }
    | { kind: "online" }
    | { kind: "respond"; request: string; reply?: Reply };
export type Reply = { status?: number; headers?: Record<string, string>; json?: unknown; body?: string } | { failed: true };
export type Step = Action | Navigation | NetworkChange | Expectation | PageExpectation | DownloadExpectation;
export let click = (target: Locator): Action => ({ kind: "click", target });
/** Clicks twice, quickly enough that the page also gets a `dblclick`. */
export let doubleClick = (target: Locator): Action => ({ kind: "doubleClick", target });
/** Clicks with the right mouse button, which opens a context menu. A touch screen has no equivalent, so there it fails. */
export let rightClick = (target: Locator): Action => ({ kind: "rightClick", target });
/** Moves the mouse over something and leaves it there, for what only shows while it is. A touch screen has no equivalent, so there it fails. */
export let hover = (target: Locator): Action => ({ kind: "hover", target });
export let fill = (target: Locator, value: string): Action => ({ kind: "fill", target, value });
export let press = (target: Locator, value: string): Action => ({ kind: "press", target, value });
export let select = (target: Locator, value: string): Action => ({ kind: "select", target, value });
/** Holds keys down during a click of any kind, a key press or a drag. */
export let holding = (modifiers: Modifier | readonly Modifier[], action: Action): Action => {
    if (action.kind != "click" && action.kind != "doubleClick" && action.kind != "rightClick" && action.kind != "press" && action.kind != "drag")
        throw new TypeError("Expected a click, a key press or a drag to hold keys during, not " + JSON.stringify(action.kind));

    let held = [...action.modifiers ?? [], ...[modifiers].flat() as Modifier[]];
    let unknown = held.find(modifier => !modifierKeys.includes(modifier));
    if (unknown)
        throw new TypeError("Expected keys to hold to be " + modifierKeys.join(", ") + ", not " + JSON.stringify(unknown));

    return { ...action, modifiers: modifierKeys.filter(modifier => held.includes(modifier)) };
};
/** Drags from the center of the target to the center of another element, or by an offset that ends inside the visible part of the page. */
export let drag = (target: Locator, to: Locator | Offset): Action => ({ kind: "drag", target, to });
/** Chooses files in a file field, or in the file chooser that the target opens. A string is a path. */
export let chooseFile = (target: Locator, ...files: (string | FileSource)[]): Action => ({ kind: "choose", target, files: files.map(toFileSource) });
export let file = (fileName: string, contents: string | Uint8Array): FileSource =>
    typeof contents == "string" ? { name: fileName, text: contents } : { name: fileName, base64: Buffer.from(contents).toString("base64") };
/** The latest file with this name that the page downloaded earlier in the run. */
export let downloaded = (fileName: string | RegExp): FileSource => ({ download: toFileName(fileName) });
export let reload = (): Navigation => ({ kind: "reload" });
export let back = (): Navigation => ({ kind: "back" });
/** The address can be relative to the application URL. */
export let open = (url: string): Navigation => ({ kind: "open", url });

export let offline = () => ({ kind: "offline" }) satisfies NetworkChange;
export let online = () => ({ kind: "online" }) satisfies NetworkChange;
/** Answers matching requests with `reply`, or lets them through again if there is none. The request is an address with an optional method, such as "POST /api/orders/*". */
export let respond = (request: string, reply?: Reply) => {
    if (!/^([A-Z]+ )?(\/|https?:|\*)/.test(request))
        throw new TypeError("Expected a request such as \"POST /api/orders\", not " + JSON.stringify(request));

    return { kind: "respond", request, reply } satisfies NetworkChange;
};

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
/** Waits for the page to download a file. Each download meets one expectation. The check runs in the page, so like `expectPage` it cannot capture local variables. */
export let expectDownload = <A = undefined>(fileName: string | RegExp, check?: (file: File, argument: A) => Verdict | Promise<Verdict>, argument?: A): Step =>
    ({ kind: "expectDownload", name: toFileName(fileName), check: check?.toString(), argument });

/** In this order, the same keys always make the same step. */
const modifierKeys: Modifier[] = ["Control", "Alt", "Shift", "Meta"];

export interface State {
    url: string;
    text: string;
    timeMs: number;
}

export interface Download {
    name: string;
    /** Where the contents are, until the run ends. */
    path: string;
}

export interface Page {
    /** The files that the page has downloaded in this run. */
    readonly downloads: readonly Download[];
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

export function toFileSource(source: string | FileSource): FileSource {
    return typeof source == "string" ? { path: source } : source;
}

function toFileName(fileName: string | RegExp): FileName {
    return typeof fileName == "string" ? fileName : { pattern: fileName.source, flags: fileName.flags };
}

function duration(timeoutMs: number) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
        throw new RangeError("Expected a positive finite timeout in milliseconds");

    return timeoutMs;
}
