import * as fc from "fast-check";
import {
    chooseFile, click, fill, online, reload, respond, select, toFileSource,
    type Action, type Download, type FileSource, type Locator, type Navigation, type NetworkChange, type Step
} from "./api.js";
import type { Control } from "./driver.js";
import { latestDownload } from "./files.js";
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
    /** Files to choose from wherever the page asks for one. A string is a path. File fields are left alone if there are none. */
    files?: readonly (string | FileSource)[];
    /** Uses links that download a file. Without this, only buttons can start a download. */
    downloads?: boolean;
    /** Turns these on and off now and then, in place of about one step in ten. */
    network?: readonly Exclude<NetworkChange, { kind: "online" }>[];
}

export interface Screen {
    url: string;
    controls: Control[];
    /** What the page has downloaded so far in the walk. */
    downloads: readonly Download[];
    /** The steps taken so far in the run. */
    steps: readonly Step[];
}

export function explorer(options: Exploration) {
    let { inputs = [], exclude = [], steps = 20, reloads = false, downloads = false, network = [] } = options;
    let files = options.files?.map(toFileSource) ?? [];
    if (!Number.isSafeInteger(steps) || steps < 1)
        throw new RangeError("Expected at least one exploration step");

    let choice = fc.record({
        pick: fc.nat(),
        value: fc.string({ maxLength: 32 }),
        number: fc.integer({ min: 0, max: 999999 }),
        custom: fc.tuple(...inputs.map(([, arbitrary]) => arbitrary)),
        // Generating these when they are not wanted would change every other choice that a seed makes.
        ...reloads && { reload: fc.oneof({ weight: 9, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }) },
        ...files.length && { file: fc.nat() },
        ...network.length && { network: fc.oneof({ weight: 9, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.nat() }) }
    });
    let tried = new Set<string>();
    return {
        locators: [...exclude, ...inputs.map(([locator]) => locator)],
        walks: fc.array(choice, { minLength: steps, maxLength: steps }),
        choose({ url, controls, downloads: downloaded, steps: taken }: Screen, input: typeof choice extends fc.Arbitrary<infer T> ? T : never): Action | Navigation | NetworkChange | undefined {
            if (input.reload)
                return reload();
            if (input.network != null)
                return toggle(network[input.network % network.length]!, taken);

            let availableFiles = files.filter(source => !("download" in source) || latestDownload(source.download, downloaded));
            let eligible = controls.filter(({ type, matches }) => !matches.some(index => index < exclude.length)
                && (type != "file" || availableFiles.length)
                && (type != "download" || downloads));
            if (!eligible.length)
                return;

            let screen = url + JSON.stringify(eligible.map(control => control.target));
            let takesFile = ({ type, opensFiles }: Control) => availableFiles.length > 0 && (type == "file" || !!opensFiles);
            // Choosing a file is something new to try with a button that has only been clicked.
            let key = (control: Control) => screen + JSON.stringify(control.target) + (takesFile(control) ? " with a file" : "");
            let fresh = eligible.filter(control => !tried.has(key(control)));
            let pool = fresh.length ? fresh : eligible;
            let control = pool[input.pick % pool.length]!;
            tried.add(key(control));

            let { target, type, options } = control;
            if (takesFile(control))
                return chooseFile(target, availableFiles[input.file! % availableFiles.length]!);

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

function toggle(change: Exclude<NetworkChange, { kind: "online" }>, taken: readonly Step[]): NetworkChange {
    if (change.kind == "offline")
        return taken.findLast(step => step.kind == "offline" || step.kind == "online")?.kind == "offline" ? online() : change;

    let latest = taken.findLast(step => step.kind == "respond" && step.request == change.request);
    return JSON.stringify(latest) == JSON.stringify(change) ? respond(change.request) : change;
}
