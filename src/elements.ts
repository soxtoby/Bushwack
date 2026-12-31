import { queryAllByLabelText, queryAllByRole, queryAllByTestId, queryAllByText } from "@testing-library/dom";
import type { Locator } from "./api.js";
import { closest, includingItself, inOrder, lookInside, parentOf, partsOf, together } from "./tree.js";

export function query(locator: Locator): HTMLElement[] {
    let scopes = locator.scope ? query(locator.scope) : [document.body];
    let found = scopes.flatMap(scope => search(scope, locator));
    return locator.nth == null ? found : inOrder(found.filter(isVisible)).slice(locator.nth, locator.nth + 1);
}

function search(scope: HTMLElement, { by, value, options }: Locator): HTMLElement[] {
    let parts = partsOf(scope);
    switch (by) {
        // Testing Library only notices when something in the same shadow root hides an element.
        case "role": return lookInside("name", () => queryAllByRole(together(parts), value, options)).filter(element => !closest(element, "[aria-hidden=true]"));
        // A label refers to IDs, which only mean something within one shadow root.
        case "label": return lookInside("name", () => parts.flatMap(part => queryAllByLabelText(part, value)));
        case "text": return lookInside("text", () => queryAllByText(together(parts.with(0, includingItself(scope))), value)).flatMap(showsText);
        case "testId": return queryAllByTestId(together(parts), value);
    }
}

/** A slot has no box of its own, so text it shows for want of anything else belongs to what it is in. */
function showsText(element: HTMLElement): HTMLElement[] {
    if (!(element instanceof HTMLSlotElement))
        return [element];

    let parent = element.assignedNodes().length ? null : parentOf(element);
    return parent ? [parent as HTMLElement] : [];
}

export function textField(element: HTMLElement) {
    return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : undefined;
}

export function isFileInput(element: Element): element is HTMLInputElement {
    return element instanceof HTMLInputElement && element.type == "file";
}

/** A file input is usually hidden behind something nicer, so what stands in for it is its label or whatever surrounds it. */
export function standIns(input: HTMLInputElement): HTMLElement[] {
    let parent = parentOf(input);
    return [input, ...input.labels ?? [], ...parent instanceof HTMLElement ? [parent] : []].filter(isVisible);
}

export function isDisabled(element: HTMLElement) {
    return element.matches(":disabled") || !!closest(element, "[aria-disabled=true],[inert]");
}

export function isVisible(element: HTMLElement) {
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !!element.getClientRects().length;
}
