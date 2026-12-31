import { within } from "@testing-library/dom";
import { computeAccessibleName, getRole } from "dom-accessibility-api";
import type { Locator } from "./api.js";
import { isFileInput, isVisible, query, textField } from "./elements.js";

/** Finds a locator that matches only the element. What it learns about the page is kept, so each look at the page needs a new one. */
export function createFinder() {
    let roles = new Map<string, Map<string, HTMLElement[]>>();
    let names = new WeakMap<HTMLElement, string>();
    let labels: Map<string, Set<HTMLElement>> | null | undefined;

    return (element: HTMLElement) => candidateLocators(element, names).find(candidate => candidate.value && matchesUniquely(element, candidate));

    function matchesUniquely(element: HTMLElement, candidate: Locator) {
        if (candidate.by == "role") {
            let group = roleIndex(roles, names, candidate.value).get(candidate.options?.name ?? "");
            return group?.length == 1 && group[0] == element;
        }
        if (candidate.by == "label" && !isFileInput(element)) {
            if (labels === undefined)
                labels = buildLabelIndex();
            if (labels) {
                let group = labels.get(normalize(candidate.value));
                return group?.size == 1 && group.has(element);
            }
        }
        let found = query(candidate).filter(match => isVisible(match) || isFileInput(match) && isFileInput(element));
        return found.length == 1 && found[0] == element;
    }
}

function candidateLocators(element: HTMLElement, names: WeakMap<HTMLElement, string>): Locator[] {
    let input = textField(element);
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
    if (document.body.querySelector("[aria-labelledby]"))
        return null;

    let index = new Map<string, Set<HTMLElement>>();
    let add = (text: string, element: HTMLElement) => {
        let key = normalize(text);
        let group = index.get(key);
        if (group)
            group.add(element);
        else
            index.set(key, new Set([element]));
    };

    for (let label of document.body.querySelectorAll<HTMLLabelElement>("label")) {
        let content = labelText(label);
        let control = label.control instanceof HTMLElement ? label.control : null;
        if (control && ((control as HTMLInputElement).labels?.length ?? 0) > 1)
            return null;

        if (control && isVisible(control))
            add(content, control);
        let nested = label.querySelector<HTMLElement>("button,input,meter,output,progress,select,textarea");
        if (nested && nested != control && isVisible(nested))
            add(content, nested);
    }
    for (let element of document.body.querySelectorAll<HTMLElement>("[aria-label]")) {
        if (isVisible(element))
            add(element.getAttribute("aria-label")!, element);
    }
    return index;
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
