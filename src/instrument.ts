import type { Action, Condition, Locator, Offset } from "./api.js";
import { controls, noteFileButton } from "./controls.js";
import type { Observation, Watch } from "./driver.js";
import { gestures } from "./gestures.js";
import { centerOf, handles } from "./handles.js";
import { noteHovered } from "./hovers.js";
import { isDisabled, isFileInput, isVisible, query, standIns, textField } from "./elements.js";
import { screenText } from "./screen-text.js";
import { noteAction } from "./surroundings.js";
import { closest, contains, elementAt, findRoots, followRoots, trees } from "./tree.js";

declare global {
    interface Window {
        bushwackWatch: Watch;
        bushwackSetupError?: string;
        bushwackObserve(value: string): void;
        bushwack: { read: typeof read; prepare: typeof prepare; mark: typeof mark; leave: typeof leave; fileInput?: HTMLInputElement };
    }
}

// A `beforeLoad` script can replace the page's clock, which would leave an action waiting for a frame that never comes.
let requestFrame = window.requestAnimationFrame.bind(window);
let previous: string | undefined;
let active = false;
let afterAction = false;
let leaving = false;
let dirty = true;
let lastSnapshot = "";
let wasAnimating = false;
let scriptsRan = false;
let lastTarget: HTMLElement | undefined;
let observer = new MutationObserver(records => {
    noteMutations(records);
    sample();
});
window.bushwack = { read, prepare, mark, leave };
addEventListener("DOMContentLoaded", () => {
    scriptsRan = true;
    // The parser can add a shadow root to an element that is already on the page, which nothing reports.
    if (active)
        findRoots(document);
}, true);
// Registered before the page's own listeners, which could otherwise hold the tab with a prompt.
addEventListener("beforeunload", event => leaving && event.stopImmediatePropagation(), true);

/** `chooserAccept` is what a file chooser asked for, if one has opened since the last reading. */
function read(discover: boolean, chooserAccept: string | null) {
    if (window.bushwackSetupError)
        throw new Error("The beforeLoad script failed: " + window.bushwackSetupError);

    // Chrome can run the injected script before the new document has a body.
    if (!document.body)
        return null;

    if (chooserAccept != null && lastTarget)
        noteFileButton(lastTarget, chooserAccept);

    watchChanges();
    let animating = finiteAnimations().length > 0;
    sample(afterAction, animating);
    afterAction = false;
    return { ...discover ? discoverUses() : { controls: [] }, animating, loading: document.readyState != "complete" };
}

function discoverUses() {
    let { drags, gestures: wanted } = window.bushwackWatch;
    let found = controls();
    return { controls: found, handles: drags && handles(drags), gestures: wanted && gestures(wanted, found) };
}

/** Notes where a navigation starts or arrives. The next read records the screen even if it looks the same. */
function mark() {
    if (!document.body)
        return null;

    let timeMs = now();
    watchChanges();
    afterAction = true;
    return { timeMs, url: location.href, loading: document.readyState != "complete" };
}

function leave() {
    leaving = true;
    window.stop();
    location.replace("about:blank");
}

function watchChanges() {
    if (!active) {
        active = true;
        observeTree(document);
        for (let type of ["input", "change", "popstate", "hashchange"])
            addEventListener(type, markAndSample, true);
        // Styles for `:hover` change what shows without changing the document.
        for (let type of ["focusin", "focusout", "mouseover", "mouseout", "transitionend", "animationend", "resize", "load"])
            addEventListener(type, markDirty, true);
        followRoots(root => {
            dirty = true;
            observeTree(root);
            // These do not leave a shadow root, or not while the focus or the mouse stays inside it.
            root.addEventListener("change", markAndSample, true);
            for (let type of ["focusin", "focusout", "mouseover", "mouseout", "transitionend", "animationend", "load", "slotchange"])
                root.addEventListener(type, markDirty, true);
        });
        requestAnimationFrame(frame);
    }
}

function observeTree(tree: Document | ShadowRoot) {
    observer.observe(tree, { subtree: true, attributes: true, childList: true, characterData: true });
}

function noteMutations(records: MutationRecord[]) {
    if (!records.length)
        return;

    dirty = true;
    for (let node of new Set(records.flatMap(({ addedNodes }) => Array.from(addedNodes)))) {
        if (node.isConnected)
            findRoots(node);
    }
}

function markAndSample() {
    dirty = true;
    sample();
}

function markDirty() {
    dirty = true;
}

function frame() {
    sample();
    requestAnimationFrame(frame);
}

function cheapSnapshot() {
    let snapshot = location.href + "\0" + document.readyState + "\0";
    for (let tree of trees()) {
        for (let element of tree.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input,textarea,select"))
            snapshot += element.value + "\0" + ("checked" in element ? element.checked : "") + "\x1f";
    }
    return snapshot;
}

function sample(force = false, animating = finiteAnimations().length > 0) {
    // Something can ask for a sample before the browser reports what has changed.
    noteMutations(observer.takeRecords());
    let animatingChanged = animating || wasAnimating;
    wasAnimating = animating;
    let snapshot = cheapSnapshot();
    if (!force && !dirty && !animatingChanged && snapshot == lastSnapshot)
        return;

    dirty = false;
    lastSnapshot = snapshot;
    let queried = new Map<string, HTMLElement[]>();
    let values = window.bushwackWatch.conditions.map(({ target, kind }) => {
        let key = JSON.stringify(target);
        let elements = queried.get(key);
        if (!elements) {
            elements = query(target).filter(isVisible);
            queried.set(key, elements);
        }
        return evaluate(kind, elements);
    });
    let state = { url: location.href, text: screenText(), values };
    let key = JSON.stringify(state);
    if (force || key != previous) {
        previous = key;
        let observation: Observation = { ...state, timeMs: now() };
        window.bushwackObserve(JSON.stringify(observation));
    }
}

function evaluate(kind: Condition["kind"], elements: HTMLElement[]) {
    switch (kind) {
        case "hidden": return !elements.length;
        case "visible": return elements.length > 0;
        case "disabled": return elements.some(isDisabled);
        case "enabled": return elements.some(element => !isDisabled(element));
        case "readOnly": return elements.some(element => !!textField(element)?.readOnly);
        case "editable": return elements.some(element => textField(element)?.readOnly == false && !isDisabled(element));
        case "value": return elements.length == 1 ? fieldValue(elements[0]!) : null;
    }
}

interface Target {
    element: HTMLElement;
    /** Present if files are set on a field directly instead of by pressing something. */
    fileInput?: HTMLInputElement;
}

interface Place extends Point {
    /** Where a drag ends. */
    end?: Point;
    moving: boolean;
}

interface Point {
    x: number;
    y: number;
}

/** Gets the target ready and returns how to act on it, or what stands in the way if that is worth telling, or null if it is not there or not usable. */
async function prepare(action: Action) {
    if (!document.body)
        return null;

    // An action can be the first thing to reach a new document, so its screen is recorded before the action changes it.
    watchChanges();
    sample();
    // A server-rendered button is on screen before the scripts that make it work.
    if (!scriptsRan)
        return null;

    let target = findTarget(action);
    let place = target && findPlace(action, target, { scroll: true });
    if (target && place && !place.moving && isPressed(action, target)) {
        // What just changed on the page can start to move only after the next layout, so only the frame after that shows whether it will.
        await nextFrame();
        let earlierPlace = findPlace(action, target);
        await nextFrame();
        target = findTarget(action);
        place = target && findPlace(action, target);
        if (place && earlierPlace)
            place.moving ||= !isSamePlace(place, earlierPlace);
        else
            place = undefined;
        sample();
    }

    if (!target || !place)
        return null;

    return place.moving ? { obstacle: "it was still moving" } : begin(action, target, place);
}

function findTarget(action: Action): Target | undefined {
    let found = query(action.target);
    let fileInputs = action.kind == "choose" ? found.filter(isFileInput) : [];
    let elements = fileInputs.length ? fileInputs : found.filter(isVisible);
    if (elements.length > 1)
        throw new Error("Ambiguous locator " + JSON.stringify(action.target));

    let element = elements[0];
    // Something disabled can still explain itself while the mouse is over it.
    let unusable = !element || isDisabled(element) && action.kind != "hover" || action.kind == "fill" && textField(element)?.readOnly;
    return unusable ? undefined : { element: element!, fileInput: fileInputs[0] };
}

/** Everything else reaches its target without the mouse or a finger, so it does not matter where that is. */
function isPressed({ kind }: Action, { fileInput }: Target) {
    return !["fill", "press", "select"].includes(kind) && !fileInput;
}

/** Finds where a user could press the target, and where to drag it. */
function findPlace(action: Action, { element, fileInput }: Target, { scroll = false } = {}): Place | undefined {
    let reached = (fileInput ? standIns(fileInput) : [element]).flatMap(shown => reach(shown, scroll) ?? []);
    let start = reached.find(({ moving }) => !moving) ?? reached[0];
    if (!start || action.kind != "drag")
        return start;

    let end = findDragEnd(element, action.to, scroll);
    // Making room for the end can scroll the start.
    let point = centerOf(element);
    let moving = start.moving || !!end?.moving;
    return end && (moving || isOnScreen(point) && isOnScreen(end)) ? { ...point, end: { x: end.x, y: end.y }, moving } : undefined;
}

/** Returns the center of an element, or nothing if a user could not press it there. */
function reach(element: HTMLElement, scroll: boolean): Place | undefined {
    if (scroll)
        element.scrollIntoView({ block: "center", behavior: "instant" });

    let point = centerOf(element);
    let moving = isMoving(element);
    return moving || contains(element, elementAt(point.x, point.y)) ? { ...point, moving } : undefined;
}

function findDragEnd(element: HTMLElement, to: Locator | Offset, scroll: boolean): Place | undefined {
    if (!("by" in to)) {
        let { x, y } = centerOf(element);
        let clamp = (value: number, limit: number) => Math.min(Math.max(value, 0), limit - 1);
        return { x: clamp(x + to.x, innerWidth), y: clamp(y + to.y, innerHeight), moving: false };
    }

    let places = query(to).filter(isVisible);
    if (places.length > 1)
        throw new Error("Ambiguous locator " + JSON.stringify(to));

    let place = places[0];
    if (!place)
        return;

    if (scroll && !isOnScreen(centerOf(place)))
        place.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });

    return { ...centerOf(place), moving: isMoving(place) };
}

/** Only compares the points to press, so something that grows or turns around its center can be used at any time. */
function isSamePlace(place: Place, other: Place) {
    return isSamePoint(place, other) && (!place.end || !other.end || isSamePoint(place.end, other.end));
}

/** Chrome rounds the position and size of something that changes size, so its center seems to move by a tiny amount. */
function isSamePoint(point: Point, other: Point) {
    return Math.abs(point.x - other.x) < 0.01 && Math.abs(point.y - other.y) < 0.01;
}

function nextFrame() {
    return new Promise(requestFrame);
}

/** Notes that the action starts now, and does the parts that the page's own scripts can do. */
function begin(action: Action, { element, fileInput }: Target, { x, y, end }: Place) {
    window.bushwack.fileInput = fileInput;
    let trigger = { x, y, end, native: closest(element, "[draggable=true]") != null, matches: matches(element), timeMs: now() };
    lastTarget = element;
    afterAction = true;
    if (window.bushwackWatch.gestures?.hover)
        noteAction(action.kind == "hover");
    if (action.kind == "hover")
        noteHovered(action.target);
    if (action.kind == "select") {
        if (!(element instanceof HTMLSelectElement) || !Array.from(element.options).some(o => o.value == action.value && !o.disabled))
            throw new Error("Unavailable option " + action.value);

        element.value = action.value;
        element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (action.kind == "fill" || action.kind == "press") {
        element.focus();
        if ((element.getRootNode() as Document | ShadowRoot).activeElement != element)
            throw new Error("Cannot focus " + JSON.stringify(action.target));

        if (action.kind == "fill") {
            let input = textField(element);
            if (!input)
                throw new Error("Expected an editable field");

            input.select();
        }
    }
    return trigger;
}

function isOnScreen({ x, y }: { x: number; y: number }) {
    return x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
}

function matches(element: HTMLElement) {
    return window.bushwackWatch.locators.flatMap((locator, index) => query(locator).includes(element) ? [index] : []);
}

function fieldValue(element: HTMLElement) {
    return textField(element)?.value ?? (element instanceof HTMLSelectElement ? element.value : null);
}

function isMoving(element: HTMLElement) {
    return finiteAnimations().some(effect => effect.target && contains(effect.target, element) && effect.getKeyframes().some(changesGeometry));
}

function changesGeometry({ offset, computedOffset, easing, composite, ...properties }: ComputedKeyframe) {
    return Object.keys(properties).some(property => !/color|opacity|shadow|filter|visibility|background|outline/i.test(property));
}

function finiteAnimations() {
    return trees().flatMap(tree => tree.getAnimations()).flatMap(({ playState, effect }) =>
        playState == "running" && effect instanceof KeyframeEffect && effect.getComputedTiming().endTime != Infinity ? [effect] : []);
}

function now() {
    return performance.timeOrigin + performance.now();
}
