import type { DragPath, Locator, Offset } from "./api.js";
import type { Area, Handle } from "./driver.js";
import { isDisabled, isVisible, query } from "./elements.js";
import { createLocator } from "./finder.js";
import { createLookout, isRevealed } from "./surroundings.js";
import { childrenOf, closest, contains, parentOf, selectAll } from "./tree.js";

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
    let watched = window.bushwhackWatch.locators.map(locator => new Set(query(locator)));
    let locate = createLocator();
    let found = paths == true ? detectHandles(locate) : paths.flatMap(path => followPath(path, locate));
    return found.flatMap(({ element, to, reach }) => {
        let target = isDisabled(element) ? undefined : locate(element);
        return target && (to.length || reach)
            ? [{ target, to, reach, matches: watched.flatMap((set, index) => set.has(element) ? [index] : []), revealed: isRevealed(element) }]
            : [];
    });
}

/** What could be dragged if it showed, as some handles only do while the mouse is over what they move. */
export function hiddenHandles(paths: true | readonly DragPath[]) {
    let hidden = paths == true
        ? findDraggables(element => !isVisible(element)).map(({ element }) => element)
        : paths.flatMap(({ from }) => query(from)).filter(element => !isVisible(element));
    return hidden.filter(element => !isDisabled(element) && !closest(element, "[aria-hidden=true]"));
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
    let draggables = findDraggables(isVisible);
    let hidden = findDraggables(element => !isVisible(element));
    let lookOutFrom = createLookout();
    let natives = draggables.filter(({ kind }) => kind == "native").map(({ element }) => element);
    let zones = natives.length ? findDropZones() : [];
    let nativePlaces = [...zones, ...natives.filter(element => !zones.length || zones.some(zone => contains(zone, element)))];

    return draggables.map(({ element, kind }) => {
        if (kind == "range")
            return { element, to: [], reach: reachOf(element, findTrack(element)) };

        let isSimilar = (other: Draggable) => other.kind == kind && other.element != element && looksLike(other.element, element);
        let places = kind == "native" ? nativePlaces : draggables.filter(isSimilar).map(other => other.element);
        // The handles of other rows can be hidden while the mouse is over this one, but what they belong to still shows.
        let standIns = kind == "native" && zones.length ? [] : hidden.filter(isSimilar).map(other => lookOutFrom(other.element).shown as HTMLElement);
        let to = Array.from(new Set([...places, ...standIns]))
            .filter(place => !contains(place, element) && fitsOnScreenWith(place, element))
            .flatMap(place => locate(place) ?? []);
        return { element, to, reach: kind == "pointer" || !to.length ? nearby() : undefined };
    });
}

function findDraggables(isWanted: (element: HTMLElement) => boolean) {
    let draggables = selectAll("*").flatMap(element => {
        let kind = element instanceof HTMLElement && isWanted(element) ? draggableKind(element) : undefined;
        return kind ? [{ element, kind } satisfies Draggable] : [];
    });
    // The style that suggests dragging can be on a container as well as on what is dragged.
    let containers = new Set(draggables.filter(({ kind }) => kind != "range").flatMap(({ element }) => ancestorsOf(element)));
    let natives = new Set<Element>(draggables.filter(({ kind }) => kind == "native").map(({ element }) => element));
    return draggables.filter(({ element, kind }) => kind != "pointer"
        || !containers.has(element) && !ancestorsOf(element).some(ancestor => natives.has(ancestor)));
}

function ancestorsOf(element: Element) {
    let ancestors: Element[] = [];
    for (let ancestor = parentOf(element); ancestor; ancestor = parentOf(ancestor))
        ancestors.push(ancestor);
    return ancestors;
}

/** No standard says what a script lets users drag, so this goes by what such elements usually need to work. */
function draggableKind(element: HTMLElement): Draggable["kind"] | undefined {
    if (element.matches("[draggable=true]"))
        // Browsers start these with a long press on a touch screen.
        return matchMedia("(pointer: coarse)").matches ? undefined : "native";

    if (element.matches("input[type=range],[role=slider],[role=scrollbar],[role=separator][tabindex]"))
        return "range";

    let { cursor, touchAction } = getComputedStyle(element);
    let startsGrab = cursor == "grab" && getComputedStyle(parentOf(element)!).cursor != "grab";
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
    return childrenOf(container).flatMap(child => {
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
    while (!element.matches("input") && !isLonger() && track != document.documentElement)
        track = parentOf(track) as HTMLElement;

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
