import type { Locator } from "./api.js";
import type { Control, Gesture, Watch } from "./driver.js";
import { isDisabled, isVisible, query } from "./elements.js";
import { createLocator } from "./finder.js";
import { closest, selectAll } from "./tree.js";

/** Finds what each gesture can be used on. Nothing on the page says what responds to one, so without places to look this goes by what usually does. */
export function gestures(wanted: NonNullable<Watch["gestures"]>, controls: readonly Control[]): Gesture[] {
    let watched = window.bushwackWatch.locators.map(locator => new Set(query(locator)));
    let locate = createLocator();

    return kindsOf(wanted).flatMap(kind => {
        let places = wanted[kind]!;
        let usual = places == true ? controls.filter(({ type }) => kind == "doubleClick" ? type == "click" : type != "file") : [];
        let found = [...usual, ...elementsFor(places).flatMap(element => {
            let target = locate(element);
            return target ? [{ target, matches: watched.flatMap((set, index) => set.has(element) ? [index] : []) }] : [];
        })];
        // An item of a list can also be a control.
        return Array.from(new Map(found.map(({ target, matches }) => [JSON.stringify(target), { kind, target, matches }])).values());
    });
}

function kindsOf(wanted: NonNullable<Watch["gestures"]>) {
    let kinds = Object.keys(wanted) as Gesture["kind"][];
    return kinds.filter(kind => kind != "rightClick" || !matchMedia("(pointer: coarse)").matches);
}

function elementsFor(places: true | readonly Locator[]) {
    let elements = places == true
        ? selectAll("[role=option],[role=row],[role=treeitem],tr,li")
        : places.flatMap(place => query(place));
    return elements.filter(element => isVisible(element) && !isDisabled(element) && !closest(element, "[aria-hidden=true]"));
}
