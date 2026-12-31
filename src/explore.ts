import * as fc from "fast-check";
import {
    chooseFile, click, doubleClick, drag, fill, hover, online, reload, respond, rightClick, select, toFileSource,
    type Action, type Download, type DragPath, type FileSource, type Locator, type Navigation, type NetworkChange, type Step
} from "./api.js";
import type { Control, Gesture, Handle } from "./driver.js";
import { isAccepted, latestDownload } from "./files.js";
import type { Discovery } from "./monitor.js";
import type { Scenario } from "./scenario.js";

/** How many places that look the same can reveal nothing when hovered over before the rest are left alone. */
const maxTriesPerLook = 3;

export interface Options {
    runs?: number;
    seed?: number;
    /** Runs up to this many cases at once. Only use when runs do not share mutable server state. */
    concurrency?: number;
}

export interface FileChoice {
    /** A file field, or a button that opens a file chooser, to give exactly these files. Without this, they go to any other field that accepts them. */
    target?: Locator;
    /** A string is a path. */
    files: readonly (string | FileSource)[];
}

export interface Exploration extends Options {
    setup?: Scenario;
    steps?: number;
    inputs?: readonly [Locator, fc.Arbitrary<string>][];
    exclude?: readonly Locator[];
    /** Reloads the page now and then, in place of about one step in ten. */
    reloads?: boolean;
    /** Files to choose from when the page asks for one. A plain list is for any field that accepts them. A field that none of them suit is left alone. */
    files?: readonly (string | FileSource)[] | readonly FileChoice[];
    /** Uses links that download a file. Without this, only buttons can start a download. */
    downloads?: boolean;
    /** Drags things as well as clicking them. Give paths to say what can go where, or `true` to work it out from the page. */
    drags?: boolean | DragPath | readonly DragPath[];
    /** Double-clicks things as well as clicking them. Say what to double-click, or `true` for every button, link and similar control, and every item of a list, tree or table. */
    doubleClicks?: boolean | Locator | readonly Locator[];
    /** Right-clicks things as well as clicking them, except on touch screens. Say what to right-click, or `true` for every control and every item of a list, tree or table. */
    rightClicks?: boolean | Locator | readonly Locator[];
    /** Turns these on and off now and then, in place of about one step in ten. */
    network?: readonly Exclude<NetworkChange, { kind: "online" }>[];
}

export interface Screen {
    url: string;
    controls: Control[];
    handles: Handle[];
    gestures: Gesture[];
    /** What the page has downloaded so far in the walk. */
    downloads: readonly Download[];
    /** The steps taken so far in the run. */
    steps: readonly Step[];
}

export function explorer(options: Exploration) {
    let { inputs = [], exclude = [], steps = 20, reloads = false, downloads = false, network = [] } = options;
    let fileChoices = toFileChoices(options.files ?? []);
    let targetedChoices = fileChoices.flatMap(({ target, files }) => target ? [{ target, files }] : []);
    let sharedFiles = fileChoices.flatMap(({ target, files }) => target ? [] : files);
    let drags = !options.drags || options.drags == true ? options.drags || undefined : [options.drags].flat() as DragPath[];
    let [doubleClicks, rightClicks] = [options.doubleClicks, options.rightClicks].map(toGesturePlaces);
    let discovery: Discovery = { drags, gestures: { ...doubleClicks && { doubleClick: doubleClicks }, ...rightClicks && { rightClick: rightClicks }, hover: true } };
    if (!Number.isSafeInteger(steps) || steps < 1)
        throw new RangeError("Expected at least one exploration step");

    let choice = fc.record({
        pick: fc.nat(),
        value: fc.string({ maxLength: 32 }),
        number: fc.integer({ min: 0, max: 999999 }),
        custom: fc.tuple(...inputs.map(([, arbitrary]) => arbitrary)),
        // Generating these when they are not wanted would change every other choice that a seed makes.
        ...reloads && { reload: fc.oneof({ weight: 9, arbitrary: fc.constant(false) }, { weight: 1, arbitrary: fc.constant(true) }) },
        ...options.files?.length && { file: fc.nat() },
        ...network.length && { network: fc.oneof({ weight: 9, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.nat() }) },
        ...drags && { drag: fc.record({ place: fc.nat(), x: fc.nat({ max: 1000 }), y: fc.nat({ max: 1000 }) }) }
    });
    type Input = typeof choice extends fc.Arbitrary<infer T> ? T : never;
    let tried = new Set<string>();
    let looks = new WeakMap<object, string>();
    let uselessPlaces = new Map<string, Set<string>>();
    return {
        discovery,
        locators: [...exclude, ...inputs.map(([locator]) => locator), ...targetedChoices.map(({ target }) => target)],
        walks: fc.array(choice, { minLength: steps, maxLength: steps }),
        choose({ url, controls, handles, gestures, downloads: downloaded, steps: taken }: Screen, input: Input): Action | Navigation | NetworkChange | undefined {
            if (input.reload)
                return reload();
            if (input.network != null)
                return toggle(network[input.network % network.length]!, taken);

            let usable = usableControls(controls, downloaded);
            let draggable = handles.filter(handle => !isExcluded(handle));
            let screen = url + JSON.stringify(usable.map(control => control.target));

            // Choosing a file is something new to try with a button that has only been clicked, and so is dragging it.
            let options = [
                ...usable.map(control => control.files.length
                    ? { key: "choose for", target: control.target, act: () => chooseFile(control.target, control.files[input.file! % control.files.length]!) }
                    : { key: "use", target: control.target, act: () => use(control, input) }),
                ...draggable.map(handle =>
                    ({ key: "drag", target: handle.target, act: () => dragHandle(handle, input.drag!) })),
                ...gestures.filter(gesture => !isExcluded(gesture) && !isUseless(gesture)).map(gesture =>
                    ({ key: gesture.kind, target: gesture.target, act: () => makeGesture(gesture) }))
            ].map(option => ({ ...option, key: screen + option.key + JSON.stringify(option.target) }));
            if (!options.length)
                return;

            // What a hover reveals is gone once the mouse moves on.
            let revealed = new Set([...usable, ...draggable].filter(found => found.revealed).map(found => JSON.stringify(found.target)));
            let reachable = revealed.size ? options.filter(option => revealed.has(JSON.stringify(option.target))) : options;
            let fresh = reachable.filter(option => !tried.has(option.key));
            let pool = fresh.length ? fresh : reachable;
            let option = pool[input.pick % pool.length]!;
            tried.add(option.key);
            return option.act();
        },
        /** Whether the last hover led to anything that the walk can use. */
        hasRevealed({ controls, handles, downloads: downloaded }: Screen) {
            return usableControls(controls, downloaded).some(control => control.revealed) || handles.some(handle => handle.revealed && !isExcluded(handle));
        },
        /** Controls are often hidden for other reasons, such as being in a closed menu, so a place is not hovered over again, and neither is anything that looks like it after a few tries. */
        giveUpOn(action: { target: Locator }) {
            let look = looks.get(action);
            if (look)
                uselessPlaces.set(look, (uselessPlaces.get(look) ?? new Set()).add(JSON.stringify(action.target)));
        }
    };

    function isUseless({ target, look = "" }: Gesture) {
        let places = uselessPlaces.get(look);
        return !!places && (places.size >= maxTriesPerLook || places.has(JSON.stringify(target)));
    }

    function usableControls(controls: readonly Control[], downloaded: readonly Download[]) {
        return controls.map(control => ({ ...control, files: filesFor(control, downloaded) })).filter(control => !isExcluded(control)
            && (control.type != "file" || control.files.length)
            && (control.type != "download" || downloads));
    }

    function makeGesture({ kind, target, look }: Gesture) {
        let action = { doubleClick, rightClick, hover }[kind](target);
        if (look)
            looks.set(action, look);
        return action;
    }

    function isExcluded({ matches }: Control | Handle | Gesture) {
        return matches.some(index => index < exclude.length);
    }

    /** The files that the control could be given now, which for most controls is none. */
    function filesFor({ accept, matches }: Control, downloaded: readonly Download[]) {
        if (accept == null)
            return [];

        let own = targetedChoices.filter((_, index) => matches.includes(exclude.length + inputs.length + index));
        let files = own.length ? own.flatMap(choice => choice.files) : sharedFiles.filter(source => isAccepted(source, accept, downloaded));
        return files.filter(source => !("download" in source) || latestDownload(source.download, downloaded));
    }

    function use({ target, type, options, matches }: Control, input: Input) {
        let custom = inputs.findIndex((_, index) => matches.includes(exclude.length + index));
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
}

function toGesturePlaces(places: Exploration["rightClicks"]) {
    return typeof places == "object" ? [places].flat() as Locator[] : places;
}

function toFileChoices(entries: NonNullable<Exploration["files"]>) {
    let choices = entries.filter(isFileChoice);
    let files = entries.flatMap(entry => isFileChoice(entry) ? [] : [entry]);
    if (choices.length && files.length)
        throw new TypeError("Expected files to be a list of files or a list of { target, files }, not a mixture");

    return [...choices, { target: undefined, files }].map(({ target, files }) => ({ target, files: files.map(toFileSource) }));
}

function isFileChoice(entry: string | FileSource | FileChoice): entry is FileChoice {
    return typeof entry == "object" && "files" in entry;
}

/** Being dropped anywhere counts as one more place. */
function dragHandle({ target, to, reach }: Handle, { place, x, y }: { place: number; x: number; y: number }) {
    let destination = to[place % (to.length + (reach ? 1 : 0))];
    return drag(target, destination ?? {
        x: Math.round(reach!.left + (reach!.right - reach!.left) * x / 1000),
        y: Math.round(reach!.top + (reach!.bottom - reach!.top) * y / 1000)
    });
}

function toggle(change: Exclude<NetworkChange, { kind: "online" }>, taken: readonly Step[]): NetworkChange {
    if (change.kind == "offline")
        return taken.findLast(step => step.kind == "offline" || step.kind == "online")?.kind == "offline" ? online() : change;

    let latest = taken.findLast(step => step.kind == "respond" && step.request == change.request);
    return JSON.stringify(latest) == JSON.stringify(change) ? respond(change.request) : change;
}
