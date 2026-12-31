import type { Control } from "./driver.js";
import { isDisabled, isFileInput, isVisible, query, standIns, textField } from "./elements.js";
import { createFinder } from "./finder.js";
import { closest, selectAll } from "./tree.js";

let fileButtons = new WeakMap<HTMLElement, string>();

/** Nothing on the page says that a button opens a file chooser, so that is only known once one has. */
export function noteFileButton(element: HTMLElement, accept: string) {
    fileButtons.set(element, accept);
}

export function controls(): Control[] {
    let selector = "button,a[href],input,textarea,select,summary,[role],[tabindex='0']";
    let watched = window.bushwackWatch.locators.map(locator => new Set(query(locator)));
    let locate = createFinder();

    return selectAll(selector).flatMap(element => {
        let shown = isFileInput(element) ? standIns(element)[0] : isVisible(element) && element;
        if (!shown || isDisabled(element) || closest(shown, "[inert],[aria-hidden=true]"))
            return [];

        if (element instanceof HTMLAnchorElement && (element.origin != location.origin || element.target && element.target != "_self"))
            return [];

        let input = textField(element);
        if (input?.readOnly)
            return [];

        if (!input && !element.matches("button,a,select,summary,[tabindex='0'],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=radio]"))
            return [];

        let target = locate(element);
        if (!target)
            return [];

        let options = element instanceof HTMLSelectElement
            ? Array.from(element.options).filter(o => !o.disabled).map(o => o.value)
            : undefined;
        return [{
            target,
            type: element.matches("a[download]") ? "download" : input?.type ?? "click",
            matches: watched.flatMap((set, index) => set.has(element) ? [index] : []),
            options,
            accept: isFileInput(element) ? element.accept : fileButtons.get(element)
        }];
    });
}
