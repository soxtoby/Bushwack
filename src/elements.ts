import { within } from "@testing-library/dom";
import type { Locator } from "./api.js";

export function query(locator: Locator): HTMLElement[] {
    let scopes = locator.scope ? query(locator.scope) : [document.body];
    let found = scopes.flatMap(scope => {
        let screen = within(scope);
        switch (locator.by) {
            case "role": return screen.queryAllByRole(locator.value, locator.options);
            case "label": return screen.queryAllByLabelText(locator.value);
            case "text": return screen.queryAllByText(locator.value);
            case "testId": return screen.queryAllByTestId(locator.value);
        }
    });
    return locator.nth == null ? found : found.filter(isVisible).slice(locator.nth, locator.nth + 1);
}

export function textField(element: HTMLElement) {
    return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : undefined;
}

export function isFileInput(element: Element): element is HTMLInputElement {
    return element instanceof HTMLInputElement && element.type == "file";
}

/** A file input is usually hidden behind something nicer, so what stands in for it is its label or whatever surrounds it. */
export function standIns(input: HTMLInputElement): HTMLElement[] {
    return [input, ...input.labels ?? [], ...input.parentElement ? [input.parentElement] : []].filter(isVisible);
}

export function isDisabled(element: HTMLElement) {
    return element.matches(":disabled") || !!element.closest("[aria-disabled=true],[inert]");
}

export function isVisible(element: HTMLElement) {
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !!element.getClientRects().length;
}
