import type { Control } from "./driver.js";
import { isDisabled, isFileInput, isVisible, query, standIns, textField } from "./elements.js";
import { createFinder } from "./finder.js";
import { closest, selectAll } from "./tree.js";

const selector = "button,a[href],input,textarea,select,summary,[role],[tabindex='0']";
let fileButtons = new WeakMap<HTMLElement, string>();
let shownBeforeHover: Set<HTMLElement> | undefined;

/** Nothing on the page says that a button opens a file chooser, so that is only known once one has. */
export function noteFileButton(element: HTMLElement, accept: string) {
    fileButtons.set(element, accept);
}

/** Notes what already shows, to tell what the mouse reveals. Any other action leaves nothing to compare with. */
export function noteAction(isHover: boolean) {
    shownBeforeHover = isHover ? new Set(selectAll(selector).filter(isVisible)) : undefined;
}

export function hiddenControls() {
    return selectAll(selector).filter(element => !isVisible(element) && !isFileInput(element) && isUsable(element) && !closest(element, "[inert],[aria-hidden=true]"));
}

export function controls(): Control[] {
    let watched = window.bushwackWatch.locators.map(locator => new Set(query(locator)));
    let locate = createFinder();

    return selectAll(selector).flatMap(element => {
        let shown = isFileInput(element) ? standIns(element)[0] : isVisible(element) && element;
        if (!shown || !isUsable(element) || closest(shown, "[inert],[aria-hidden=true]"))
            return [];

        let target = locate(element);
        if (!target)
            return [];

        let input = textField(element);
        let options = element instanceof HTMLSelectElement
            ? Array.from(element.options).filter(o => !o.disabled).map(o => o.value)
            : undefined;
        return [{
            target,
            type: element.matches("a[download]") ? "download" : input?.type ?? "click",
            matches: watched.flatMap((set, index) => set.has(element) ? [index] : []),
            options,
            accept: isFileInput(element) ? element.accept : fileButtons.get(element),
            revealed: !!shownBeforeHover && !shownBeforeHover.has(element)
        }];
    });
}

/** Whether exploration has a use for it, as long as it shows. */
function isUsable(element: HTMLElement) {
    if (isDisabled(element))
        return false;

    if (element instanceof HTMLAnchorElement && (element.origin != location.origin || element.target && element.target != "_self"))
        return false;

    let input = textField(element);
    return input
        ? !input.readOnly
        : element.matches("button,a,select,summary,[tabindex='0'],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=radio]");
}
