import type { Action, Condition, Diagnostic, Locator, State } from "./api.js";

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

export interface Session {
    /** Opens a page that can request things from its own origin and `allowedOrigins`, with nothing stored for any of them. */
    open(url: string, watch: Watch, allowedOrigins: readonly string[]): Promise<void>;
    read(discover: boolean): Promise<Reading>;
    /** Resolves to null if the target cannot be acted on within `waitMs`. */
    perform(action: Action, waitMs: number): Promise<{ timeMs: number; matches: number[] } | null>;
    evaluate(script: string): Promise<unknown>;
    screenshot(): Promise<string>;
    close(): Promise<void>;
}

export interface Driver {
    connect(): Promise<Session>;
}
