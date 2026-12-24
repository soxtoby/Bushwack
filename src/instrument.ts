import { within } from "@testing-library/dom";
import { computeAccessibleName, getRole } from "dom-accessibility-api";
import type { Action, Locator } from "./api.js";
import type { Control, Observation, Watch } from "./driver.js";

declare global {
    interface Window {
        bushwackWatch: Watch;
        bushwackObserve(value: string): void;
        bushwack: { read: typeof read; prepare: typeof prepare };
    }
}

let watch = window.bushwackWatch;
let previous: string | undefined;
let active = false;
let afterAction = false;
window.bushwack = { read, prepare };

function read(discover: boolean) {
    // Chrome can run the injected script before the new document has a body.
    if (!document.body)
        return null;

    if (!active) {
        active = true;
        new MutationObserver(() => sample()).observe(document, { subtree: true, attributes: true, childList: true, characterData: true });
        requestAnimationFrame(frame);
    }

    sample(afterAction);
    afterAction = false;
    return discover ? controls() : [];
}

function frame() {
    sample();
    requestAnimationFrame(frame);
}

function sample(force = false) {
    let values = watch.conditions.map(({ target, kind }) => {
        let elements = query(target).filter(isVisible);
        return kind == "hidden" ? !elements.length : elements.some(element =>
            kind == "visible" || isDisabled(element) == (kind == "disabled"));
    });
    let state = { url: location.href, text: document.body?.innerText ?? "", values };
    let key = JSON.stringify(state);
    if (force || key != previous) {
        previous = key;
        let observation: Observation = { ...state, timeMs: now() };
        window.bushwackObserve(JSON.stringify(observation));
    }
}

function prepare(action: Action) {
    let elements = query(action.target).filter(isVisible);
    if (elements.length > 1)
        throw new Error("Ambiguous locator " + JSON.stringify(action.target));

    let element = elements[0];
    if (!element || isDisabled(element))
        return null;

    element.scrollIntoView({ block: "center", behavior: "instant" });
    let rect = element.getBoundingClientRect();
    let x = rect.x + rect.width / 2;
    let y = rect.y + rect.height / 2;
    if (!element.contains(document.elementFromPoint(x, y)))
        return null;

    let trigger = { x, y, matches: matches(element), timeMs: now() };
    afterAction = true;
    if (action.kind == "select") {
        if (!(element instanceof HTMLSelectElement) || !Array.from(element.options).some(o => o.value == action.value && !o.disabled))
            throw new Error("Unavailable option " + action.value);

        element.value = action.value;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (action.kind != "click") {
        element.focus();
        if (document.activeElement != element)
            throw new Error("Cannot focus " + JSON.stringify(action.target));

        if (action.kind == "fill") {
            if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || element.readOnly)
                throw new Error("Expected an editable field");

            element.select();
        }
    }
    return trigger;
}

function controls(): Control[] {
    let selector = "button,a[href],input,textarea,select,summary,[role],[tabindex='0']";
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).flatMap(element => {
        if (!isVisible(element) || isDisabled(element) || element.closest("[inert]"))
            return [];

        if (element instanceof HTMLAnchorElement && (element.origin != location.origin || element.target && element.target != "_self" || element.hasAttribute("download")))
            return [];

        let input = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : undefined;
        if (input?.readOnly || input?.type == "file")
            return [];

        let role = getRole(element);
        let accessibleName = computeAccessibleName(element);
        let label = input?.labels?.[0]?.innerText.trim();
        let target: Locator = label || input && accessibleName && !role ? { by: "label", value: label || accessibleName }
            : role ? { by: "role", value: role, options: { name: accessibleName } }
            : { by: "text", value: element.innerText.trim() };

        if (!input && !element.matches("button,a,select,summary,[tabindex='0'],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=radio]"))
            return [];

        let found = query(target).filter(isVisible);
        if (found.length != 1 || found[0] != element)
            return [];

        let options = element instanceof HTMLSelectElement
            ? Array.from(element.options).filter(o => !o.disabled).map(o => o.value)
            : undefined;
        return [{ target, type: input?.type ?? "click", matches: matches(element), options }];
    });
}

function matches(element: HTMLElement) {
    return watch.locators.flatMap((locator, index) => query(locator).includes(element) ? [index] : []);
}

function query(locator: Locator): HTMLElement[] {
    let scopes = locator.scope ? query(locator.scope) : [document.body];
    return scopes.flatMap(scope => {
        let screen = within(scope);
        switch (locator.by) {
            case "role": return screen.queryAllByRole(locator.value, locator.options);
            case "label": return screen.queryAllByLabelText(locator.value);
            case "text": return screen.queryAllByText(locator.value);
            case "testId": return screen.queryAllByTestId(locator.value);
        }
    });
}

function isDisabled(element: HTMLElement) {
    return element.matches(":disabled") || !!element.closest("[aria-disabled=true],[inert]");
}

function isVisible(element: HTMLElement) {
    return element.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !!element.getClientRects().length;
}

function now() {
    return performance.timeOrigin + performance.now();
}
