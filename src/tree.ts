let roots = new Set<ShadowRoot>();
let onFound: ((root: ShadowRoot) => void) | undefined;
let lookingInside: "text" | "name" | undefined;

// Attaching a root to an element that is already on the page changes nothing that a MutationObserver reports.
let attachShadow = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (init) {
    let root = attachShadow.call(this, init);
    if (onFound && root.mode == "open")
        add(root);
    return root;
};

/** Finds every open shadow root on the page, and then each one that `attachShadow` adds. Others only arrive along with new elements, which `findRoots` looks through. */
export function followRoots(found: (root: ShadowRoot) => void) {
    onFound = found;
    findRoots(document);
}

export function findRoots(node: Node) {
    if (node instanceof Element && node.shadowRoot)
        add(node.shadowRoot);
    if (node instanceof Element || node instanceof Document || node instanceof ShadowRoot) {
        for (let element of node.querySelectorAll("*")) {
            if (element.shadowRoot)
                add(element.shadowRoot);
        }
    }
}

function add(root: ShadowRoot) {
    if (roots.has(root))
        return;

    roots.add(root);
    exposeContents(root);
    onFound!(root);
    findRoots(root);
}

/** The open shadow roots on the page. One that leaves is forgotten, and found again if it comes back. */
export function openRoots() {
    for (let root of roots) {
        if (!root.host.isConnected)
            roots.delete(root);
    }
    return Array.from(roots);
}

/** The page itself and every open shadow root on it. */
export function trees(): (Document | ShadowRoot)[] {
    return [document, ...openRoots()];
}

/** Finds elements inside another one, wherever they are shown from. */
export function selectAll(selector: string, scope = document.body) {
    return partsOf(scope).flatMap(part => Array.from(part.querySelectorAll<HTMLElement>(selector)));
}

/** Everything to search for what an element shows: its own descendants, the shadow roots among them, and what its slots show. */
export function partsOf(scope: HTMLElement): HTMLElement[] {
    let known = openRoots();
    return known.length
        ? [scope, ...slottedInto(scope)].flatMap(top => [
            top == scope ? scope : includingItself(top),
            ...known.filter(({ host }) => isWithin(host, top)) as unknown as HTMLElement[]
        ])
        : [scope];
}

/** The elements that slots inside this one show from outside it. */
function slottedInto(scope: Element): Element[] {
    if (!(scope.getRootNode() instanceof ShadowRoot))
        return [];

    let slots = [...scope instanceof HTMLSlotElement ? [scope] : [], ...scope.querySelectorAll("slot")];
    return slots.flatMap(slot => slot.assignedElements()).flatMap(element => [element, ...slottedInto(element)]);
}

export function includingItself(element: Element) {
    return searchable(selector => [...element.matches(selector) ? [element] : [], ...element.querySelectorAll(selector)]);
}

/** Searches several parts as one, which takes much less time than one search for each when there are hundreds. */
export function together(parts: HTMLElement[]) {
    return parts.length == 1 ? parts[0]! : searchable(selector => parts.flatMap(part => Array.from(part.querySelectorAll(selector))));
}

/** Testing Library only needs these of what it searches in. */
function searchable(querySelectorAll: (selector: string) => Element[]) {
    return { querySelectorAll, querySelector: (selector: string) => querySelectorAll(selector)[0] ?? null } as unknown as HTMLElement;
}

function isWithin(node: Node, ancestor: Element) {
    let current: Node | undefined = node;
    while (current && !ancestor.contains(current))
        current = hostOf(current.getRootNode());

    return !!current;
}

function hostOf(root: Node | null) {
    return root instanceof ShadowRoot ? root.host : undefined;
}

/** The element that something is shown inside, which can be on the other side of a shadow root. */
export function parentOf(node: Node): Element | null {
    let slot = node instanceof Element || node instanceof Text ? node.assignedSlot : null;
    return slot ?? hostOf(node.parentNode) ?? node.parentElement;
}

export function childrenOf(element: Element): Element[] {
    let slotted = element instanceof HTMLSlotElement ? element.assignedElements() : [];
    return slotted.length ? slotted : Array.from((element.shadowRoot ?? element).children);
}

export function closest(element: Element, selector: string) {
    if (!roots.size)
        return element.closest(selector);

    let current: Element | null = element;
    while (current && !current.matches(selector))
        current = parentOf(current);

    return current;
}

export function contains(element: Element, other: Element | null) {
    let current = other;
    while (current && current != element)
        current = parentOf(current);

    return !!current || element.contains(other);
}

/** The innermost element at a point. */
export function elementAt(x: number, y: number) {
    let hit = document.elementFromPoint(x, y);
    let inner = hit;
    while (inner) {
        hit = inner;
        // Chrome gives the host for text that a slot shows, so what the slot is in only comes up further down the list.
        let root: ShadowRoot | null = inner.shadowRoot;
        inner = root?.elementsFromPoint(x, y).find(element => element.getRootNode() == root) ?? null;
    }
    return hit;
}

/** Sorts elements by where they are on the page, with what a shadow root shows in place of its host's contents. */
export function inOrder<T extends Element>(elements: T[]): T[] {
    if (!roots.size)
        return elements;

    let paths = new Map(elements.map(element => [element, pathTo(element)]));
    return elements.toSorted((a, b) => comparePaths(paths.get(a)!, paths.get(b)!));
}

function pathTo(element: Element) {
    let path: Element[] = [];
    for (let current: Element | null = element; current; current = parentOf(current))
        path.unshift(current);
    return path;
}

function comparePaths(a: Element[], b: Element[]) {
    let split = a.findIndex((element, index) => element != b[index]);
    let [before, after] = [a[split], b[split]];
    if (split < 0 || !before || !after)
        return a.length - b.length;

    return before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

/** Runs something that reads `childNodes` to learn the text or the accessible name of an element, and shows it what is in shadow roots too. */
export function lookInside<T>(purpose: "text" | "name", read: () => T) {
    lookingInside = purpose;
    try {
        return read();
    } finally {
        lookingInside = undefined;
    }
}

/** The libraries that find names and text go by `childNodes`, which leaves out shadow roots. The page itself still gets what it always would. */
function exposeContents(root: ShadowRoot) {
    let { host } = root;
    Object.defineProperty(host, "childNodes", {
        configurable: true,
        get() {
            switch (lookingInside) {
                case "name": return root.childNodes;
                // Only text that belongs to the host itself, because every other element is searched too.
                case "text": return [...Array.from(root.childNodes).filter(isText), ...Array.from(ownChildNodes()).filter(node => isText(node) && node.assignedSlot)];
                default: return ownChildNodes();
            }
        }
    });

    function ownChildNodes(): NodeListOf<ChildNode> {
        return Reflect.get(Object.getPrototypeOf(host), "childNodes", host);
    }
}

function isText(node: Node): node is Text {
    return node.nodeType == Node.TEXT_NODE;
}
