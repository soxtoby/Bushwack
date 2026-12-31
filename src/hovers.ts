import type { Locator } from "./api.js";
import { hiddenControls } from "./controls.js";
import { isVisible } from "./elements.js";
import { parentOf } from "./tree.js";

export interface HoverPlace {
    element: HTMLElement;
    target: Locator;
    look: string;
}

interface HiddenPart {
    path: string;
    label: string;
}

const maxPlacesPerLook = 3;
const maxKindsPerTrait = 5;
let hovered = new WeakSet<HTMLElement>();
let offered = new Map<string, HTMLElement>();

export function noteHovered(target: Locator) {
    let surroundings = offered.get(JSON.stringify(target));
    if (surroundings)
        hovered.add(surroundings);
}

/** Finds what shows around each hidden control, which is where the mouse usually has to be for it to show. A long list has a place in every row, so only a few that look alike are given at a time, starting with new ones. */
export function findHoverPlaces(locate: (element: HTMLElement) => Locator | undefined): HoverPlace[] {
    offered.clear();
    return Array.from(groupByLook(findSurroundings())).flatMap(([look, alike]) => {
        let fresh = alike.filter(element => !hovered.has(element));
        return spread(fresh.length ? fresh : alike, maxPlacesPerLook).flatMap(surroundings => {
            let place = findNearestTarget(surroundings, locate);
            if (place)
                offered.set(JSON.stringify(place.target), surroundings);

            return place ? [{ ...place, look }] : [];
        });
    });
}

/** Finds the hidden parts of everything that has a control hidden in it. */
function findSurroundings() {
    let surroundings = new Map<HTMLElement, HiddenPart[]>();
    // Controls hidden together have the same surroundings, and a long list can have thousands of them.
    let known = new Map<Element, { shown: Element; path: string }>();
    for (let control of hiddenControls()) {
        let { shown, path } = lookOutFrom(control);
        // The mouse is already over it, so moving there would change nothing.
        if (shown instanceof HTMLElement && !isPage(shown) && !shown.matches(":hover")) {
            let parts = surroundings.get(shown) ?? [];
            parts.push({ path, label: labelOf(control) });
            surroundings.set(shown, parts);
        }
    }
    return surroundings;

    function lookOutFrom(element: Element): { shown: Element; path: string } {
        let found = known.get(element);
        if (!found) {
            let parent = parentOf(element);
            let outside = hasVisibleArea(element) || !parent ? undefined : lookOutFrom(parent);
            found = outside ? { ...outside, path: lookOf(element) + " < " + outside.path } : { shown: element, path: "" };
            known.set(element, found);
        }
        return found;
    }
}

function groupByLook(surroundings: Map<HTMLElement, HiddenPart[]>) {
    let built = groupBy(surroundings.keys(), element => [lookOf(element), ...element.getAttributeNames().sort(), ...surroundings.get(element)!.map(({ path }) => path).sort()].join("\n"));
    return new Map(Array.from(built).flatMap(([look, alike]) =>
        Array.from(groupBy(alike, tellApart(alike, surroundings)), ([differences, places]) => [look + differences, places] as const)));
}

/** Rows that are built the same can still differ, such as by a status or by the name of a button. What most of them have a value of their own for, such as an ID, says nothing about how they behave. */
function tellApart(alike: HTMLElement[], surroundings: Map<HTMLElement, HiddenPart[]>) {
    let traits = [
        ...alike[0]!.getAttributeNames().map(attributeName => (element: HTMLElement) => element.getAttribute(attributeName)),
        (element: HTMLElement) => surroundings.get(element)!.map(({ label }) => label).sort().join("\n")
    ].filter(trait => {
        let { size } = new Set(alike.map(trait));
        return size > 1 && size <= maxKindsPerTrait && size < alike.length;
    });
    return (element: HTMLElement) => traits.map(trait => "\n" + trait(element)).join("");
}

function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string) {
    let groups = new Map<string, T[]>();
    for (let item of items) {
        let key = keyOf(item);
        let group = groups.get(key);
        if (group)
            group.push(item);
        else
            groups.set(key, [item]);
    }
    return groups;
}

/** What surrounds a hidden control can be a plain box that nothing identifies, but then it is usually part of something that also responds to the mouse. */
function findNearestTarget(surroundings: HTMLElement, locate: (element: HTMLElement) => Locator | undefined) {
    let element: Element | null = surroundings;
    let target: Locator | undefined;
    while (element instanceof HTMLElement && !isPage(element) && !(target = locate(element)))
        element = parentOf(element);

    return target && { element: element as HTMLElement, target };
}

/** The mouse is always somewhere on the page itself, so that is never what makes something show. */
function isPage(element: Element) {
    return element == document.body || element == document.documentElement;
}

function hasVisibleArea(element: Element) {
    let { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && isVisible(element as HTMLElement);
}

function labelOf(control: HTMLElement) {
    return control.getAttribute("aria-label") || control.title || control.textContent!.trim();
}

function lookOf(element: Element) {
    return element.localName + " " + (element.getAttribute("class") ?? "");
}

/** Picks up to `count` items from all along a list. */
function spread<T>(items: T[], count: number) {
    return items.length <= count ? items : Array.from({ length: count }, (_, index) => items[Math.floor(index * items.length / count)]!);
}
