import type { Action, Condition, Diagnostic, Download, DragPath, Locator, Navigation, NetworkChange, Offset, State } from "./api.js";

export interface Observation extends State {
    values: (boolean | string | null)[];
}

export interface Control {
    target: Locator;
    matches: number[];
    /** The type of a field, or "download" for a link that downloads a file, or "click" for anything else. */
    type: string;
    options?: string[];
    /** Which files it asks for, in the form of the `accept` attribute, if it is a file field or has opened a file chooser. */
    accept?: string;
    /** Whether it only started to show once the last action moved the mouse over something. */
    revealed?: boolean;
}

/** Something that can be dragged. */
export interface Handle {
    target: Locator;
    matches: number[];
    /** Places to drop it. */
    to: (Locator | Offset)[];
    /** How far it can go from its center, if it does not need a particular place. */
    reach?: Area;
    /** Whether it only started to show once the last action moved the mouse over something. */
    revealed?: boolean;
}

export interface Area {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

/** Something to do to an element that it may respond to in its own way, unlike a plain click. */
export interface Gesture {
    kind: "doubleClick" | "rightClick" | "hover";
    target: Locator;
    matches: number[];
    /** For a hover, describes how the things hidden there are built into the page, which is usually the same for every row of a list. */
    look?: string;
}

export interface Watch {
    conditions: Condition<unknown>[];
    locators: Locator[];
    /** What can be dragged and where to, or `true` to find out from the page. Handles are not looked for without this. */
    drags?: true | readonly DragPath[];
    /** What each gesture can be used on, or `true` to find out from the page. Only the gestures given here are looked for. */
    gestures?: Partial<Record<Gesture["kind"], true | readonly Locator[]>>;
}

export interface Reading {
    observations: Observation[];
    diagnostics: Diagnostic[];
    /** Files that have finished downloading since the last reading. */
    downloads?: Download[];
    pending: boolean;
    /** Whether an animation that will end is running anywhere on the page. */
    animating: boolean;
    controls: Control[];
    handles?: Handle[];
    gestures?: Gesture[];
}

export interface Trigger {
    timeMs: number;
    matches: number[];
    /** Whether the page was replaced by another document, which happened at `timeMs`. */
    newDocument?: boolean;
    /** Why the action did not do what it was meant to, if it had already affected the page by the time that was clear. */
    shortfall?: string;
}

/** Scripts are source code, ready to evaluate. */
export interface Setup {
    /** Runs in every document before the app's own scripts. */
    beforeLoad?: string;
    /** Runs to completion on a blank page that shares the app's storage, before the app opens. */
    seed?: string;
    /** Answers a request in place of the network. Any that it returns nothing for go ahead. It never rejects. */
    respond?: (request: Request) => Promise<Response | undefined>;
}

export interface Session {
    /** Opens a page that can request things from its own origin and `allowedOrigins`. Nothing is stored for any of them, besides what the setup stores. */
    open(url: string, watch: Watch, allowedOrigins: readonly string[], setup: Setup): Promise<void>;
    read(discover: boolean): Promise<Reading>;
    /** Resolves to null if the target cannot be acted on, or no page is reached, within `waitMs`. An address to open is always absolute, and so are the paths of files to choose. */
    perform(action: Action | Navigation | NetworkChange, waitMs: number): Promise<Trigger | null>;
    /** Why the last action could not be performed, if there is more to say than that its target was not there or not usable. */
    obstacle?(): Promise<string | undefined>;
    evaluate(script: string): Promise<unknown>;
    screenshot(): Promise<string>;
    close(): Promise<void>;
}

export interface Driver {
    connect(): Promise<Session>;
}
