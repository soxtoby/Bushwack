import * as fc from "fast-check";
import { click, fill, reload, select, type Action, type Locator, type Navigation } from "./api.js";
import type { Control } from "./driver.js";
import type { Scenario } from "./scenario.js";

export interface Options {
    runs?: number;
    seed?: number;
    /** Runs up to this many cases at once. Only use when runs do not share mutable server state. */
    concurrency?: number;
}

export interface Exploration extends Options {
    setup?: Scenario;
    steps?: number;
    inputs?: readonly [Locator, fc.Arbitrary<string>][];
    exclude?: readonly Locator[];
    /** Reloads the page now and then, in place of about one step in ten. */
    reloads?: boolean;
}

export function explorer(options: Exploration) {
    let { inputs = [], exclude = [], steps = 20, reloads = false } = options;
    if (!Number.isSafeInteger(steps) || steps < 1)
        throw new RangeError("Expected at least one exploration step");

    let choice = fc.record({
        pick: fc.nat(),
        value: fc.string({ maxLength: 32 }),
        number: fc.integer({ min: 0, max: 999999 }),
        custom: fc.tuple(...inputs.map(([, arbitrary]) => arbitrary)),
        // Generating this when it is not wanted would change every other choice that a seed makes.
        ...reloads && { reload: fc.oneof({ weight: 9, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }) }
    });
    let tried = new Set<string>();
    return {
        locators: [...exclude, ...inputs.map(([locator]) => locator)],
        walks: fc.array(choice, { minLength: steps, maxLength: steps }),
        choose(controls: Control[], url: string, input: typeof choice extends fc.Arbitrary<infer T> ? T : never): Action | Navigation | undefined {
            if (input.reload)
                return reload();

            let eligible = controls.filter(control => !control.matches.some(index => index < exclude.length));
            if (!eligible.length)
                return;

            let screen = url + JSON.stringify(eligible.map(control => control.target));
            let key = (control: Control) => screen + JSON.stringify(control.target);
            let fresh = eligible.filter(control => !tried.has(key(control)));
            let pool = fresh.length ? fresh : eligible;
            let control = pool[input.pick % pool.length]!;
            tried.add(key(control));

            let { target, type, options } = control;
            let custom = inputs.findIndex((_, index) => control.matches.includes(exclude.length + index));
            if (custom >= 0)
                return fill(target, input.custom[custom]!);

            if (options?.length)
                return select(target, options[input.number % options.length]!);

            if (type == "number")
                return fill(target, String(input.number));

            if (type == "email" && input.number % 2)
                return fill(target, "user" + input.number + "@example.test");

            if (["text", "textarea", "search", "url", "email", "password", "tel"].includes(type))
                return fill(target, input.value);

            return click(target);
        }
    };
}

