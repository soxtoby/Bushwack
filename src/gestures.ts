import type { Locator } from "./api.js";
import type { Control, Gesture, Watch } from "./driver.js";
import { isDisabled, isVisible, query } from "./elements.js";
import { createLocator } from "./finder.js";
import { findHoverPlaces } from "./hovers.js";
import { closest, selectAll } from "./tree.js";

type Wanted = NonNullable<Watch["gestures"]>;

/** Finds what each gesture can be used on. Nothing on the page says what responds to one, so without places to look this goes by what usually does. */
export function gestures(wanted: Wanted, controls: readonly Control[]): Gesture[] {
    let locate = createLocator();
    let watched: Set<HTMLElement>[] | undefined;

    return kindsOf(wanted).flatMap(kind => {
        let found = kind == "hover"
            ? findHoverPlaces(locate).map(({ element, target, look }) => ({ target, look, matches: matchesOf(element) }))
            : [...wanted[kind] == true ? usualControls(kind, controls) : [], ...elementsFor(wanted[kind]!).flatMap(element => {
                let target = locate(element);
                return target ? [{ target, matches: matchesOf(element) }] : [];
            })];
        // An item of a list can also be a control.
        return Array.from(new Map(found.map(gesture => [JSON.stringify(gesture.target), { ...gesture, kind }])).values());
    });

    function matchesOf(element: HTMLElement) {
        watched ??= window.bushwhackWatch.locators.map(locator => new Set(query(locator)));
        return watched.flatMap((set, index) => set.has(element) ? [index] : []);
    }
}

function kindsOf(wanted: Wanted) {
    let kinds = Object.keys(wanted) as Gesture["kind"][];
    return kinds.filter(kind => kind == "doubleClick" || !matchMedia("(pointer: coarse)").matches);
}

function usualControls(kind: "doubleClick" | "rightClick", controls: readonly Control[]) {
    return controls.flatMap(({ target, matches, type }) => (kind == "doubleClick" ? type == "click" : type != "file") ? [{ target, matches }] : []);
}

function elementsFor(places: true | readonly Locator[]) {
    let elements = places == true
        ? selectAll("[role=option],[role=row],[role=treeitem],tr,li")
        : places.flatMap(place => query(place));
    return elements.filter(element => isVisible(element) && !isDisabled(element) && !closest(element, "[aria-hidden=true]"));
}
