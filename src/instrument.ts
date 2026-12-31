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
        bushwhackWatch: Watch;
        bushwhackSetupError?: string;
        bushwhackObserve(value: string): void;
        bushwhack: { read: typeof read; prepare: typeof prepare; mark: typeof mark; leave: typeof leave; fileInput?: HTMLInputElement };
    }
}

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
window.bushwhack = { read, prepare, mark, leave };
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
    if (window.bushwhackSetupError)
        throw new Error("The beforeLoad script failed: " + window.bushwhackSetupError);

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
    let { drags, gestures: wanted } = window.bushwhackWatch;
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
    let values = window.bushwhackWatch.conditions.map(({ target, kind }) => {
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
        window.bushwhackObserve(JSON.stringify(observation));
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

function prepare(action: Action) {
    if (!document.body)
        return null;

    // An action can be the first thing to reach a new document, so its screen is recorded before the action changes it.
    watchChanges();
    sample();
    // A server-rendered button is on screen before the scripts that make it work.
    if (!scriptsRan)
        return null;

    let found = query(action.target);
    let fileInputs = action.kind == "choose" ? found.filter(isFileInput) : [];
    let elements = fileInputs.length ? fileInputs : found.filter(isVisible);
    if (elements.length > 1)
        throw new Error("Ambiguous locator " + JSON.stringify(action.target));

    let element = elements[0];
    // Something disabled can still explain itself while the mouse is over it.
    if (!element || isDisabled(element) && action.kind != "hover" || action.kind == "fill" && textField(element)?.readOnly)
        return null;

    window.bushwhack.fileInput = fileInputs[0];
    let point = (fileInputs[0] ? standIns(fileInputs[0]) : [element]).map(reach).find(reached => reached);
    if (!point)
        return null;

    let end = action.kind == "drag" ? findDragEnd(element, action.to) : undefined;
    if (action.kind == "drag") {
        // Making room for the end can scroll the start.
        point = centerOf(element);
        if (!end || !isOnScreen(point) || !isOnScreen(end))
            return null;
    }

    let trigger = { ...point, end, native: closest(element, "[draggable=true]") != null, matches: matches(element), timeMs: now() };
    lastTarget = element;
    afterAction = true;
    if (window.bushwhackWatch.gestures?.hover)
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

/** Scrolls to an element and returns its center, or nothing if a user could not press it there. */
function reach(element: HTMLElement) {
    element.scrollIntoView({ block: "center", behavior: "instant" });
    let { x, y } = centerOf(element);
    return !isMoving(element) && contains(element, elementAt(x, y)) ? { x, y } : undefined;
}

function findDragEnd(element: HTMLElement, to: Locator | Offset) {
    if (!("by" in to)) {
        let { x, y } = centerOf(element);
        let clamp = (value: number, limit: number) => Math.min(Math.max(value, 0), limit - 1);
        return { x: clamp(x + to.x, innerWidth), y: clamp(y + to.y, innerHeight) };
    }

    let places = query(to).filter(isVisible);
    if (places.length > 1)
        throw new Error("Ambiguous locator " + JSON.stringify(to));

    let place = places[0];
    if (!place || isMoving(place))
        return;

    if (!isOnScreen(centerOf(place)))
        place.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });

    return centerOf(place);
}

function isOnScreen({ x, y }: { x: number; y: number }) {
    return x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
}

function matches(element: HTMLElement) {
    return window.bushwhackWatch.locators.flatMap((locator, index) => query(locator).includes(element) ? [index] : []);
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
