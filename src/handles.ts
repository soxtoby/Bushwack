import { getRole } from "dom-accessibility-api";
import type { DragPath, Locator, Offset } from "./api.js";
import type { Area, Handle } from "./driver.js";
import { isDisabled, isVisible, query } from "./elements.js";
import { createFinder } from "./finder.js";

interface Draggable {
    element: HTMLElement;
    kind: "native" | "range" | "pointer";
}

let probing = false;
// Registered before the page's own listeners, so an error that only a probe causes never looks like the app's.
addEventListener("error", event => {
    if (probing) {
        event.preventDefault();
        event.stopImmediatePropagation();
    }
}, true);

/** Finds what can be dragged and where to, either by the paths given or from how the page describes itself. */
export function handles(paths: true | readonly DragPath[]): Handle[] {
    let watched = window.bushwackWatch.locators.map(locator => new Set(query(locator)));
    let locate = createLocator();
    let found = paths == true ? detectHandles(locate) : paths.flatMap(path => followPath(path, locate));
    return found.flatMap(({ element, to, reach }) => {
        let target = isDisabled(element) ? undefined : locate(element);
        return target && (to.length || reach) ? [{ target, to, reach, matches: watched.flatMap((set, index) => set.has(element) ? [index] : []) }] : [];
    });
}

interface FoundHandle {
    element: HTMLElement;
    to: (Locator | Offset)[];
    reach?: Area;
}

function followPath({ from, to }: DragPath, locate: (element: HTMLElement) => Locator | undefined): FoundHandle[] {
    let places = to == null ? [] : [to].flat() as (Locator | Offset)[];
    return query(from).filter(isVisible).map(element => ({
        element,
        to: places.flatMap<Locator | Offset>(place => "by" in place
            ? query(place).filter(other => other != element && isVisible(other)).flatMap(other => locate(other) ?? [])
            : [place]),
        reach: to == null ? nearby() : undefined
    }));
}

function detectHandles(locate: (element: HTMLElement) => Locator | undefined): FoundHandle[] {
    let draggables = findDraggables();
    let natives = draggables.filter(({ kind }) => kind == "native").map(({ element }) => element);
    let zones = natives.length ? findDropZones() : [];
    let nativePlaces = [...zones, ...natives.filter(element => !zones.length || zones.some(zone => zone.contains(element)))];

    return draggables.map(({ element, kind }) => {
        if (kind == "range")
            return { element, to: [], reach: reachOf(element, findTrack(element)) };

        let places = kind == "native"
            ? nativePlaces.filter(place => !place.contains(element))
            : draggables.filter(other => other.kind == kind && other.element != element && looksLike(other.element, element)).map(other => other.element);
        let to = places.filter(place => fitsOnScreenWith(place, element)).flatMap(place => locate(place) ?? []);
        return { element, to, reach: kind == "pointer" || !to.length ? nearby() : undefined };
    });
}

function findDraggables() {
    let draggables = Array.from(document.body.querySelectorAll<HTMLElement>("*")).flatMap(element => {
        let kind = element instanceof HTMLElement && isVisible(element) ? draggableKind(element) : undefined;
        return kind ? [{ element, kind } satisfies Draggable] : [];
    });
    // The style that suggests dragging can be on a container as well as on what is dragged.
    return draggables.filter(({ element, kind }) => kind != "pointer"
        || !draggables.some(other => other.kind != "range" && other.element != element
            && (element.contains(other.element) || other.kind == "native" && other.element.contains(element))));
}

/** No standard says what a script lets users drag, so this goes by what such elements usually need to work. */
function draggableKind(element: HTMLElement): Draggable["kind"] | undefined {
    if (element.matches("[draggable=true]"))
        // Browsers start these with a long press on a touch screen.
        return matchMedia("(pointer: coarse)").matches ? undefined : "native";

    if (element.matches("input[type=range],[role=slider],[role=scrollbar],[role=separator][tabindex]"))
        return "range";

    let { cursor, touchAction } = getComputedStyle(element);
    let startsGrab = cursor == "grab" && getComputedStyle(element.parentElement!).cursor != "grab";
    let isDescribed = /drag|sort/i.test(element.getAttribute("aria-roledescription") ?? "");
    return isDescribed || startsGrab || touchAction == "none" ? "pointer" : undefined;
}

/** Only the page's own handlers know where something can be dropped, and accepting a `dragover` is how they say so. */
function findDropZones() {
    probing = true;
    try {
        // Many pages accept drops everywhere to stop the browser opening a dropped file, which says nothing about any one place.
        return acceptsDrop(document.body) ? [] : zonesIn(document.body);
    } finally {
        probing = false;
    }
}

function zonesIn(container: HTMLElement): HTMLElement[] {
    return Array.from(container.children).flatMap(child => {
        if (!(child instanceof HTMLElement))
            return [];

        return isVisible(child) && acceptsDrop(child) ? [child] : zonesIn(child);
    });
}

function acceptsDrop(element: HTMLElement) {
    let { x: clientX, y: clientY } = centerOf(element);
    let dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "");
    let options = { bubbles: true, cancelable: true, composed: true, clientX, clientY, dataTransfer };
    let accepted = !element.dispatchEvent(new DragEvent("dragover", options));
    element.dispatchEvent(new DragEvent("dragleave", options));
    return accepted;
}

/** The thumb of a custom slider moves along something longer that contains it. */
function findTrack(element: HTMLElement) {
    let { width, height } = element.getBoundingClientRect();
    let track = element;
    let isLonger = () => track.offsetWidth > width * 2 || track.offsetHeight > height * 2;
    while (!element.matches("input") && !isLonger() && track.parentElement)
        track = track.parentElement;

    return track;
}

function reachOf(element: HTMLElement, container: HTMLElement): Area {
    let { x, y } = centerOf(element);
    let { left, right, top, bottom } = container.getBoundingClientRect();
    return { left: left - x, right: right - x, top: top - y, bottom: bottom - y };
}

function nearby(): Area {
    let [x, y] = [innerWidth / 2, innerHeight / 2];
    return { left: -x, right: x, top: -y, bottom: y };
}

function looksLike(element: HTMLElement, other: HTMLElement) {
    return element.tagName == other.tagName && element.className == other.className;
}

function fitsOnScreenWith(place: HTMLElement, element: HTMLElement) {
    let [from, to] = [centerOf(element), centerOf(place)];
    return Math.abs(from.x - to.x) < innerWidth * 0.8 && Math.abs(from.y - to.y) < innerHeight * 0.8;
}

export function centerOf(element: HTMLElement) {
    let { x, y, width, height } = element.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
}

/** Draggable things are often plain boxes with no name, so this also goes by the text inside one, and then by its position among similar ones. */
function createLocator() {
    let locateNamed = createFinder();
    let known = new Map<HTMLElement, Locator | undefined>();

    return (element: HTMLElement) => {
        if (!known.has(element))
            known.set(element, locateNamed(element) ?? locateByContents(element) ?? locateByPosition(element));

        return known.get(element);
    };
}

function locateByContents(element: HTMLElement) {
    return [...testIdOf(element), ...textsIn(element)].find(candidate => query(candidate).filter(isVisible).length == 1);
}

function locateByPosition(element: HTMLElement): Locator | undefined {
    let role = getRole(element);
    let candidates: Locator[] = [...testIdOf(element), ...role ? [{ by: "role", value: role } as const] : [], ...textsIn(element)];
    return candidates.flatMap(candidate => {
        let index = query(candidate).filter(isVisible).findIndex(match => match == element || candidate.by == "text" && element.contains(match));
        return index < 0 ? [] : [{ ...candidate, nth: index }];
    })[0];
}

function testIdOf(element: HTMLElement): Locator[] {
    let value = element.dataset.testid;
    return value ? [{ by: "testId", value }] : [];
}

/** Pressing text inside an element presses the element, unless the text belongs to something with a use of its own. */
function textsIn(element: HTMLElement): Locator[] {
    return [element, ...element.querySelectorAll<HTMLElement>("*")]
        .filter(part => !part.childElementCount && part.textContent!.trim() && (part == element || !part.closest("button,a,input,select,textarea,label") || part.closest("button,a,label")!.contains(element)))
        .slice(0, 5)
        .map(part => ({ by: "text", value: part.textContent!.trim().replace(/\s+/g, " ") }));
}
