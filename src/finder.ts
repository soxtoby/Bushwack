import { computeAccessibleName, getRole } from "dom-accessibility-api";
import type { Locator } from "./api.js";
import { isFileInput, isVisible, query, textField } from "./elements.js";
import { closest, contains, inOrder, lookInside, selectAll } from "./tree.js";

/** Finds a locator that matches only the element. What it learns about the page is kept, so each look at the page needs a new one. */
export function createFinder(findVisible = createSearch()) {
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
        let found = isFileInput(element) ? query(candidate).filter(match => isVisible(match) || isFileInput(match)) : findVisible(candidate);
        return found.length == 1 && found[0] == element;
    }
}

/** Things that are not controls are often plain boxes with no name, so this also goes by the text inside one, and then by its position among similar ones. */
export function createLocator() {
    let findVisible = createSearch();
    let locateNamed = createFinder(findVisible);
    let known = new Map<HTMLElement, Locator | undefined>();

    return (element: HTMLElement) => {
        if (!known.has(element))
            known.set(element, locateNamed(element) ?? locateByContents(element) ?? locateByPosition(element));

        return known.get(element);
    };

    function locateByContents(element: HTMLElement) {
        return [...testIdOf(element), ...textsIn(element)].find(candidate => findVisible(candidate).length == 1);
    }

    function locateByPosition(element: HTMLElement): Locator | undefined {
        let role = getRole(element);
        let candidates: Locator[] = [...testIdOf(element), ...role ? [{ by: "role", value: role } as const] : [], ...textsIn(element)];
        return candidates.flatMap(candidate => {
            let index = inOrder(findVisible(candidate)).findIndex(match => match == element || candidate.by == "text" && contains(element, match));
            return index < 0 ? [] : [{ ...candidate, nth: index }];
        })[0];
    }
}

/** Looking through a whole page for some text is slow, and the same text often comes up again. */
function createSearch() {
    let known = new Map<string, HTMLElement[]>();

    return (locator: Locator) => {
        let key = JSON.stringify(locator);
        let found = known.get(key);
        if (!found) {
            found = query(locator).filter(isVisible);
            known.set(key, found);
        }
        return found;
    };
}

function testIdOf(element: HTMLElement): Locator[] {
    let value = element.dataset.testid;
    return value ? [{ by: "testId", value }] : [];
}

/** Pressing text inside an element presses the element, unless the text belongs to something with a use of its own. */
function textsIn(element: HTMLElement): Locator[] {
    return [element, ...selectAll("*", element)]
        .filter(part => !part.childElementCount && part.textContent!.trim() && (part == element || !hasOwnUse(part, element)))
        .slice(0, 5)
        .map(part => ({ by: "text", value: part.textContent!.trim().replace(/\s+/g, " ") }));
}

function hasOwnUse(part: HTMLElement, element: HTMLElement) {
    let control = closest(part, "button,a,input,select,textarea,label");
    return !!control && !contains(control, element);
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
        name = lookInside("name", () => computeAccessibleName(element));
        names.set(element, name);
    }
    return name;
}

function roleIndex(cache: Map<string, Map<string, HTMLElement[]>>, names: WeakMap<HTMLElement, string>, role: string) {
    let index = cache.get(role);
    if (!index) {
        index = new Map();
        for (let element of query({ by: "role", value: role })) {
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
    if (selectAll("[aria-labelledby]").length)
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

    for (let label of selectAll("label") as HTMLLabelElement[]) {
        let content = lookInside("name", () => labelText(label));
        let control = label.control instanceof HTMLElement ? label.control : null;
        if (control && ((control as HTMLInputElement).labels?.length ?? 0) > 1)
            return null;

        if (control && isVisible(control))
            add(content, control);
        let nested = label.querySelector<HTMLElement>("button,input,meter,output,progress,select,textarea");
        if (nested && nested != control && isVisible(nested))
            add(content, nested);
    }
    for (let element of selectAll("[aria-label]")) {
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
