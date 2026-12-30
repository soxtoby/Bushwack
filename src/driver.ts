import type { Action, Condition, Diagnostic, Locator, Navigation, State } from "./api.js";

export interface Observation extends State {
    values: (boolean | string | null)[];
}

export interface Control {
    target: Locator;
    matches: number[];
    type: string;
    options?: string[];
}

export interface Watch {
    conditions: Condition<unknown>[];
    locators: Locator[];
}

export interface Reading {
    observations: Observation[];
    diagnostics: Diagnostic[];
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
}

export interface Session {
    /** Opens a page that can request things from its own origin and `allowedOrigins`, with nothing stored for any of them. */
    open(url: string, watch: Watch, allowedOrigins: readonly string[]): Promise<void>;
    read(discover: boolean): Promise<Reading>;
    /** Resolves to null if the target cannot be acted on, or no page is reached, within `waitMs`. An address to open is always absolute. */
    perform(action: Action | Navigation, waitMs: number): Promise<Trigger | null>;
    evaluate(script: string): Promise<unknown>;
    screenshot(): Promise<string>;
    close(): Promise<void>;
}

export interface Driver {
    connect(): Promise<Session>;
}
