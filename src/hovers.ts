import type { Locator } from "./api.js";
import { hiddenControls } from "./controls.js";
import { isVisible } from "./elements.js";
import { parentOf } from "./tree.js";

export interface HoverPlace {
    element: HTMLElement;
    target: Locator;
    look: string;
}

const maxPlacesPerLook = 3;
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

/** Describes the hidden parts of everything that has a control hidden in it. */
function findSurroundings() {
    let hiddenParts = new Map<HTMLElement, Set<string>>();
    // Controls hidden together have the same surroundings, and a long list can have thousands of them.
    let known = new Map<Element, { shown?: Element; path: string }>();
    for (let control of hiddenControls()) {
        let { shown, path } = lookOutFrom(control);
        if (shown instanceof HTMLElement && !isPage(shown))
            hiddenParts.set(shown, (hiddenParts.get(shown) ?? new Set()).add(path));
    }
    return hiddenParts;

    function lookOutFrom(element: Element): { shown?: Element; path: string } {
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

function groupByLook(hiddenParts: Map<HTMLElement, Set<string>>) {
    let groups = new Map<string, HTMLElement[]>();
    for (let [element, parts] of hiddenParts) {
        let look = [lookOf(element), ...Array.from(parts).sort()].join("\n");
        let group = groups.get(look);
        if (group)
            group.push(element);
        else
            groups.set(look, [element]);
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

function lookOf(element: Element) {
    return element.localName + " " + (element.getAttribute("class") ?? "");
}

/** Picks up to `count` items from all along a list. */
function spread<T>(items: T[], count: number) {
    return items.length <= count ? items : Array.from({ length: count }, (_, index) => items[Math.floor(index * items.length / count)]!);
}
