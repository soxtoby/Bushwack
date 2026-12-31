import { openRoots, parentOf } from "./tree.js";

/** Text, or a number of line breaks that this needs between it and its neighbors. */
type Piece = { text: string; preformatted: boolean } | number;

/** What the page shows as text, as `innerText` gives it but with open shadow roots included, each in its place. */
export function screenText() {
    let roots = openRoots();
    return !document.body || !roots.length
        ? document.body?.innerText ?? ""
        : join(piecesOf(document.body, leadingTo(roots)));
}

/** The elements that `innerText` would be wrong for, because a shadow root or a slot is somewhere inside them. */
function leadingTo(roots: ShadowRoot[]) {
    let found = new Set<Element>();
    for (let start of roots.flatMap(root => [root.host, ...root.querySelectorAll("slot")])) {
        for (let element: Element | null = start; element && !found.has(element); element = parentOf(element))
            found.add(element);
    }
    return found;
}

function piecesOf(node: Node, mixed: Set<Element>): Piece[] {
    if (node instanceof Text)
        return textPieces(node);

    if (!(node instanceof Element))
        return [];

    let { display, whiteSpace } = getComputedStyle(node);
    if (display == "none" || display != "contents" && !node.checkVisibility())
        return [];

    if (node instanceof HTMLBRElement)
        return [{ text: "\n", preformatted: true }];

    if (node instanceof HTMLSelectElement)
        return [1, { text: node.innerText, preformatted: true }, 1];

    let contents = node instanceof HTMLElement && !mixed.has(node)
        ? [{ text: display.startsWith("table-") ? node.innerText.replace(/[\t\n]$/, "") : node.innerText, preformatted: isPreformatted(whiteSpace) }]
        : shownBy(node).flatMap(child => piecesOf(child, mixed));
    if (display == "table-cell")
        return node.nextElementSibling ? [...contents, { text: "\t", preformatted: true }] : contents;

    return /^(inline|contents|ruby)/.test(display) ? contents : [breaksAt(node, "firstChild"), ...contents, breaksAt(node, "lastChild")];
}

/** A paragraph has an empty line on each side, even when it is the first or last thing in something else. */
function breaksAt(element: Element, edge: "firstChild" | "lastChild") {
    let current: Node | null = element;
    while (current instanceof Element && !(current instanceof HTMLParagraphElement)) {
        let next: ChildNode | null = current[edge];
        while (next && !(next instanceof Element) && !next.textContent!.trim())
            next = edge == "firstChild" ? next.nextSibling : next.previousSibling;
        current = next;
    }
    return current instanceof HTMLParagraphElement ? 2 : 1;
}

function shownBy(element: Element): Node[] {
    let slotted = element instanceof HTMLSlotElement ? element.assignedNodes() : [];
    return slotted.length ? slotted : Array.from((element.shadowRoot ?? element).childNodes);
}

function textPieces(node: Text): Piece[] {
    let range = document.createRange();
    range.selectNodeContents(node);
    let parent = parentOf(node)!;
    let { visibility, whiteSpace, textTransform } = getComputedStyle(parent);
    if (visibility != "visible" || !range.getClientRects().length || parent.matches("details:not([open])"))
        return [];

    let preformatted = isPreformatted(whiteSpace);
    let collapsed = whiteSpace == "pre-line" ? node.data.replace(/ *\n */g, "\n").replace(/[ \t]+/g, " ") : node.data.replace(/\s+/g, " ");
    return [{ text: transform(preformatted ? node.data : collapsed, textTransform), preformatted }];
}

function isPreformatted(whiteSpace: string) {
    return !["normal", "nowrap", "pre-line"].includes(whiteSpace);
}

function transform(text: string, textTransform: string) {
    switch (textTransform) {
        case "uppercase": return text.toUpperCase();
        case "lowercase": return text.toLowerCase();
        case "capitalize": return text.replace(/(?<![\p{L}\p{N}'’])\p{L}/gu, letter => letter.toUpperCase());
        default: return text;
    }
}

/** Neighbors share their line breaks, and spaces next to a break or another space are not shown. */
function join(pieces: Piece[]) {
    let joined = "";
    let breaks = 0;
    let endsWithSpace = false;
    for (let piece of pieces) {
        if (typeof piece == "number") {
            breaks = Math.max(breaks, piece);
        } else {
            let startsLine = !joined || breaks > 0 || joined.endsWith("\n");
            let text: string = !piece.preformatted && (startsLine || endsWithSpace) ? piece.text.replace(/^ /, "") : piece.text;
            if (text) {
                if (breaks && joined)
                    joined = (endsWithSpace ? joined.slice(0, -1) : joined) + "\n".repeat(breaks);
                joined += text;
                breaks = 0;
                endsWithSpace = !piece.preformatted && text.endsWith(" ");
            }
        }
    }
    return endsWithSpace ? joined.slice(0, -1) : joined;
}
