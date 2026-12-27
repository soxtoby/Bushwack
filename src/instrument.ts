import { within } from "@testing-library/dom";
import { computeAccessibleName, getRole } from "dom-accessibility-api";
import type { Action, Condition, Locator } from "./api.js";
import type { Control, Observation, Watch } from "./driver.js";

declare global {
    interface Window {
        bushwackWatch: Watch;
        bushwackObserve(value: string): void;
        bushwack: { read: typeof read; prepare: typeof prepare; leave: typeof leave };
    }
}

let previous: string | undefined;
let active = false;
let afterAction = false;
let leaving = false;
let dirty = true;
let lastUrl = "";
let lastReadyState = "";
let lastFields = "";
let wasAnimating = false;
window.bushwack = { read, prepare, leave };
// Registered before the page's own listeners, which could otherwise hold the tab with a prompt.
addEventListener("beforeunload", event => leaving && event.stopImmediatePropagation(), true);

function read(discover: boolean) {
    // Chrome can run the injected script before the new document has a body.
    if (!document.body)
        return null;

    watchChanges();
    let animating = finiteAnimations().length > 0;
    sample(afterAction, animating);
    afterAction = false;
    return { controls: discover ? controls() : [], animating, loading: document.readyState != "complete" };
}

function leave() {
    leaving = true;
    window.stop();
    location.replace("about:blank");
}

function watchChanges() {
    if (!active) {
        active = true;
        let markAndSample = () => {
            dirty = true;
            sample();
        };
        let markDirty = () => {
            dirty = true;
        };
        new MutationObserver(markAndSample).observe(document, { subtree: true, attributes: true, childList: true, characterData: true });
        for (let type of ["input", "change", "popstate", "hashchange"])
            addEventListener(type, markAndSample, true);
        for (let type of ["focusin", "focusout", "transitionend", "animationend", "resize", "load"])
            addEventListener(type, markDirty, true);
        requestAnimationFrame(frame);
    }
}

function frame() {
    sample();
    requestAnimationFrame(frame);
}

function needsSample(animating: boolean) {
    let animatingChanged = animating || wasAnimating;
    wasAnimating = animating;
    if (dirty || animatingChanged || location.href != lastUrl || document.readyState != lastReadyState)
        return true;

    return fieldSnapshot() != lastFields;
}

function fieldSnapshot() {
    let snapshot = "";
    for (let element of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input,textarea,select"))
        snapshot += element.value + "\0" + ("checked" in element ? element.checked : "") + "\x1f";
    return snapshot;
}

function sample(force = false, animating = finiteAnimations().length > 0) {
    if (!force && !needsSample(animating))
        return;

    dirty = false;
    lastUrl = location.href;
    lastReadyState = document.readyState;
    lastFields = fieldSnapshot();
    let queried = new Map<string, HTMLElement[]>();
    let values = window.bushwackWatch.conditions.map(({ target, kind }) => {
        let key = JSON.stringify(target);
        let elements = queried.get(key);
        if (!elements) {
            elements = query(target).filter(isVisible);
            queried.set(key, elements);
        }
        return evaluate(kind, elements);
    });
    let state = { url: lastUrl, text: document.body?.innerText ?? "", values };
    let key = JSON.stringify(state);
    if (force || key != previous) {
        previous = key;
        let observation: Observation = { ...state, timeMs: now() };
        window.bushwackObserve(JSON.stringify(observation));
    }
}

function evaluate(kind: Condition["kind"], elements: HTMLElement[]) {
    switch (kind) {
        case "hidden": return !elements.length;
        case "visible": return elements.length > 0;
        case "disabled": return elements.some(isDisabled);
        case "enabled": return elements.some(element => !isDisabled(element));
        case "readOnly": return elements.some(element => !!textField(element)?.readOnly);
        case "editable": return elements.some(element => textField(element)?.readOnly == false && !isDisabled(element));
        case "value": return elements.length == 1 ? fieldValue(elements[0]!) : null;
    }
}

function prepare(action: Action) {
    if (!document.body)
        return null;

    // An action can be the first thing to reach a new document, so its screen is recorded before the action changes it.
    watchChanges();
    sample();
    let elements = query(action.target).filter(isVisible);
    if (elements.length > 1)
        throw new Error("Ambiguous locator " + JSON.stringify(action.target));

    let element = elements[0];
    if (!element || isDisabled(element) || action.kind == "fill" && textField(element)?.readOnly)
        return null;

    element.scrollIntoView({ block: "center", behavior: "instant" });
    if (isMoving(element))
        return null;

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
            let input = textField(element);
            if (!input)
                throw new Error("Expected an editable field");

            input.select();
        }
    }
    return trigger;
}

function controls(): Control[] {
    let selector = "button,a[href],input,textarea,select,summary,[role],[tabindex='0']";
    let watched = window.bushwackWatch.locators.map(locator => new Set(query(locator)));
    let roles = new Map<string, Map<string, HTMLElement[]>>();
    let names = new WeakMap<HTMLElement, string>();
    let labels: Map<string, Set<HTMLElement>> | undefined;

    return Array.from(document.querySelectorAll<HTMLElement>(selector)).flatMap(element => {
        if (!isVisible(element) || isDisabled(element) || element.closest("[inert]"))
            return [];

        if (element instanceof HTMLAnchorElement && (element.origin != location.origin || element.target && element.target != "_self" || element.hasAttribute("download")))
            return [];

        let input = textField(element);
        if (input?.readOnly || input?.type == "file")
            return [];

        if (!input && !element.matches("button,a,select,summary,[tabindex='0'],[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=radio]"))
            return [];

        let target = candidateLocators(element, names, input).find(candidate => matchesUniquely(element, candidate));
        if (!target)
            return [];

        let options = element instanceof HTMLSelectElement
            ? Array.from(element.options).filter(o => !o.disabled).map(o => o.value)
            : undefined;
        return [{
            target,
            type: input?.type ?? "click",
            matches: watched.flatMap((set, index) => set.has(element) ? [index] : []),
            options
        }];
    });

    function matchesUniquely(element: HTMLElement, candidate: Locator) {
        if (candidate.by == "role") {
            let group = roleIndex(roles, names, candidate.value).get(candidate.options?.name ?? "");
            return group?.length == 1 && group[0] == element;
        }
        if (candidate.by == "label") {
            labels ??= buildLabelIndex();
            let group = labels.get(normalize(candidate.value));
            return group?.size == 1 && group.has(element);
        }
        let found = query(candidate).filter(isVisible);
        return found.length == 1 && found[0] == element;
    }
}

function candidateLocators(element: HTMLElement, names: WeakMap<HTMLElement, string>, input?: HTMLInputElement | HTMLTextAreaElement): Locator[] {
    let role = getRole(element);
    let accessibleName = accessibleNameOf(names, element);
    let label = input?.labels?.[0]?.innerText.trim();

    return [
        ...(label ? [{ by: "label", value: label } as const] : []),
        ...(role ? [{ by: "role", value: role, options: { name: accessibleName } } as const] : []),
        // Testing Library ignores the implicit role of an element with an empty role attribute, so its accessible name is the fallback.
        ...(input && accessibleName ? [{ by: "label", value: accessibleName } as const] : []),
        ...(role ? [] : [{ by: "text", value: element.innerText.trim() } as const])
    ];
}

function accessibleNameOf(names: WeakMap<HTMLElement, string>, element: HTMLElement) {
    let name = names.get(element);
    if (name == null) {
        name = computeAccessibleName(element);
        names.set(element, name);
    }
    return name;
}

function roleIndex(cache: Map<string, Map<string, HTMLElement[]>>, names: WeakMap<HTMLElement, string>, role: string) {
    let index = cache.get(role);
    if (!index) {
        index = new Map();
        for (let element of within(document.body).queryAllByRole(role)) {
            if (!isVisible(element))
                continue;

            let name = accessibleNameOf(names, element);
            let group = index.get(name);
            if (group)
                group.push(element);
            else
                index.set(name, [element]);
        }
        cache.set(role, index);
    }
    return index;
}

function buildLabelIndex() {
    let index = new Map<string, Set<HTMLElement>>();
    let add = (text: string, element: HTMLElement) => {
        let key = normalize(text);
        let group = index.get(key);
        if (group)
            group.add(element);
        else
            index.set(key, new Set([element]));
    };
    let addLabelCombinations = (element: HTMLElement, values: string[]) => {
        if (!values.length)
            return;

        add(values.join(" "), element);
        if (values.length > 1) {
            for (let i = 0; i < values.length; i++) {
                add(values[i]!, element);
                let rest = values.toSpliced(i, 1);
                if (rest.length > 1)
                    add(rest.join(" "), element);
            }
        }
    };

    let formControlSelector = "button,input,meter,output,progress,select,textarea";
    let labelled = new Set<HTMLElement>();
    for (let label of document.body.querySelectorAll<HTMLLabelElement>("label")) {
        let content = labelContent(label);
        let nested = label.querySelector<HTMLElement>(formControlSelector);
        if (nested && isVisible(nested))
            add(content, nested);
        if (label.control instanceof HTMLElement && isVisible(label.control))
            labelled.add(label.control);
    }
    for (let element of labelled) {
        let elementLabels = (element as HTMLInputElement).labels;
        if (elementLabels?.length)
            addLabelCombinations(element, Array.from(elementLabels, labelContent).filter(Boolean));
    }
    for (let element of document.body.querySelectorAll<HTMLElement>("[aria-labelledby]")) {
        if (!isVisible(element))
            continue;

        let ids = element.getAttribute("aria-labelledby")!.split(" ");
        let values = ids.map(id => {
            let source = document.body.querySelector<HTMLElement>('[id="' + CSS.escape(id) + '"]');
            return source ? labelContent(source) : "";
        }).filter(Boolean);
        addLabelCombinations(element, values);
    }
    for (let element of document.body.querySelectorAll<HTMLElement>("[aria-label]")) {
        if (isVisible(element))
            add(element.getAttribute("aria-label")!, element);
    }
    return index;
}

function labelContent(element: HTMLElement): string {
    if (element.tagName == "LABEL")
        return labelText(element);

    return (element as HTMLInputElement).value || element.textContent || "";
}

function labelText(node: Node): string {
    if (/^(BUTTON|METER|OUTPUT|PROGRESS|SELECT|TEXTAREA|INPUT)$/.test(node.nodeName))
        return "";

    if (node.nodeType == Node.TEXT_NODE)
        return node.textContent ?? "";

    return Array.from(node.childNodes, labelText).join("");
}

function normalize(value: string) {
    return value.trim().replace(/\s+/g, " ");
}

function matches(element: HTMLElement) {
    return window.bushwackWatch.locators.flatMap((locator, index) => query(locator).includes(element) ? [index] : []);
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

function textField(element: HTMLElement) {
    return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : undefined;
}

function fieldValue(element: HTMLElement) {
    return textField(element)?.value ?? (element instanceof HTMLSelectElement ? element.value : null);
}

function isMoving(element: HTMLElement) {
    return finiteAnimations().some(effect => effect.target?.contains(element) && effect.getKeyframes().some(changesGeometry));
}

function changesGeometry({ offset, computedOffset, easing, composite, ...properties }: ComputedKeyframe) {
    return Object.keys(properties).some(property => !/color|opacity|shadow|filter|visibility|background|outline/i.test(property));
}

function finiteAnimations() {
    return document.getAnimations().flatMap(({ playState, effect }) =>
        playState == "running" && effect instanceof KeyframeEffect && effect.getComputedTiming().endTime != Infinity ? [effect] : []);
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
