import type { Locator } from "./api.js";
import { isVisible } from "./elements.js";
import { parentOf, selectAll } from "./tree.js";

let shownBeforeHover: Set<Element> | undefined;

/** Notes what already shows, to tell what the mouse reveals. Any other action leaves nothing to compare with. */
export function noteAction(isHover: boolean) {
    shownBeforeHover = isHover ? new Set(selectAll("*").filter(isVisible)) : undefined;
}

export function isRevealed(element: Element) {
    return !!shownBeforeHover && !shownBeforeHover.has(element);
}

/** Finds the nearest part of the page that shows around something hidden, and describes how it is built into that. */
export function createLookout() {
    // Things hidden together have the same surroundings, and a long list can have thousands of them.
    let known = new Map<Element, { shown: Element; path: string }>();

    return function lookOutFrom(element: Element): { shown: Element; path: string } {
        let found = known.get(element);
        if (!found) {
            let parent = parentOf(element);
            let outside = hasVisibleArea(element) || !parent ? undefined : lookOutFrom(parent);
            found = outside ? { ...outside, path: lookOf(element) + " < " + outside.path } : { shown: element, path: "" };
            known.set(element, found);
        }
        return found;
    };
}

/** What surrounds something hidden can be a plain box that nothing identifies, but then it is usually part of something that also responds to the mouse. */
export function findNearestTarget(surroundings: Element, locate: (element: HTMLElement) => Locator | undefined) {
    let element: Element | null = surroundings;
    let target: Locator | undefined;
    while (element instanceof HTMLElement && !isPage(element) && !(target = locate(element)))
        element = parentOf(element);

    return target && { element: element as HTMLElement, target };
}

/** The mouse is always somewhere on the page itself, so that is never what makes something show. */
export function isPage(element: Element) {
    return element == document.body || element == document.documentElement;
}

export function lookOf(element: Element) {
    return element.localName + " " + (element.getAttribute("class") ?? "");
}

function hasVisibleArea(element: Element) {
    let { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && isVisible(element as HTMLElement);
}
