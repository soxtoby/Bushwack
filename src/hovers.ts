import type { Locator } from "./api.js";
import { hiddenControls } from "./controls.js";
import { hiddenHandles } from "./handles.js";
import { createLookout, findNearestTarget, isPage, lookOf } from "./surroundings.js";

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

/** Finds what shows around each hidden control or drag handle, which is where the mouse usually has to be for it to show. A long list has a place in every row, so only a few that look alike are given at a time, starting with new ones. */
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

/** Finds the hidden parts of everything that has something to use hidden in it. */
function findSurroundings() {
    let surroundings = new Map<HTMLElement, HiddenPart[]>();
    let lookOutFrom = createLookout();
    for (let element of findHidden()) {
        let { shown, path } = lookOutFrom(element);
        // The mouse is already over it, so moving there would change nothing.
        if (shown instanceof HTMLElement && !isPage(shown) && !shown.matches(":hover")) {
            let parts = surroundings.get(shown) ?? [];
            parts.push({ path, label: labelOf(element) });
            surroundings.set(shown, parts);
        }
    }
    return surroundings;
}

function findHidden() {
    let { drags } = window.bushwhackWatch;
    return new Set([...hiddenControls(), ...drags ? hiddenHandles(drags) : []]);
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

function labelOf(element: HTMLElement) {
    return element.getAttribute("aria-label") || element.title || element.textContent!.trim();
}

/** Picks up to `count` items from all along a list. */
function spread<T>(items: T[], count: number) {
    return items.length <= count ? items : Array.from({ length: count }, (_, index) => items[Math.floor(index * items.length / count)]!);
}
