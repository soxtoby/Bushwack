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
    controls: Control[];
}

export interface Session {
    open(url: string, watch: Watch): Promise<void>;
    read(discover: boolean): Promise<Reading>;
    perform(action: Action): Promise<{ timeMs: number; matches: number[] }>;
    evaluate(script: string): Promise<unknown>;
    screenshot(): Promise<string>;
    close(): Promise<void>;
}

export interface Driver {
    connect(): Promise<Session>;
}
