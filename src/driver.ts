import type { Action, Condition, Diagnostic, Download, Locator, Navigation, NetworkChange, State } from "./api.js";

export interface Observation extends State {
    values: (boolean | string | null)[];
}

export interface Control {
    target: Locator;
    matches: number[];
    /** The type of a field, or "download" for a link that downloads a file, or "click" for anything else. */
    type: string;
    options?: string[];
    /** Whether using this has opened a file chooser. */
    opensFiles?: boolean;
}

export interface Watch {
    conditions: Condition<unknown>[];
    locators: Locator[];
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
    evaluate(script: string): Promise<unknown>;
    screenshot(): Promise<string>;
    close(): Promise<void>;
}

export interface Driver {
    connect(): Promise<Session>;
}
