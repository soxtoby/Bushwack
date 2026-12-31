import type { WebView } from "bun";
import type { Modifier } from "./api.js";

interface Key {
    key: string;
    code: string;
    windowsVirtualKeyCode: number;
    /** What it types, if anything. */
    text?: string;
}

const modifierKeys: Record<Modifier, Key & { bit: number }> = {
    Alt: { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18, bit: 1 },
    Control: { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, bit: 2 },
    Meta: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, bit: 4 },
    Shift: { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, bit: 8 }
};

const keysUnknownToBun: Record<string, number> = {
    Insert: 45, ContextMenu: 93,
    F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119, F9: 120, F10: 121, F11: 122, F12: 123
};

const namedKeys: Record<string, number> = {
    ...keysUnknownToBun,
    Backspace: 8, Tab: 9, Enter: 13, Escape: 27, Space: 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
    ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46
};

/** What each key of a US keyboard types on its own and with Shift. */
const characterKeys: [characters: string, code: string, keyCode: number][] = [
    ..."abcdefghijklmnopqrstuvwxyz".split("").map((letter): [string, string, number] =>
        [letter + letter.toUpperCase(), "Key" + letter.toUpperCase(), letter.toUpperCase().charCodeAt(0)]),
    ...")!@#$%^&*(".split("").map((symbol, digit): [string, string, number] => [digit + symbol, "Digit" + digit, 48 + digit]),
    [";:", "Semicolon", 186], ["=+", "Equal", 187], [",<", "Comma", 188], ["-_", "Minus", 189], [".>", "Period", 190], ["/?", "Slash", 191],
    ["`~", "Backquote", 192], ["[{", "BracketLeft", 219], ["\\|", "Backslash", 220], ["]}", "BracketRight", 221], ["'\"", "Quote", 222]
];

/** Bun's own `press` types a character even while Control is held, and does not know every key. */
export async function pressKey(view: WebView, value: string, modifiers: Modifier[] = []) {
    let key = findKey(value, modifiers.includes("Shift"));
    if (key && (modifiers.length || value in keysUnknownToBun))
        await holdKeys(view, modifiers, async () => {
            let types = !!key.text && modifiers.every(modifier => modifier == "Shift");
            await send(view, types ? "keyDown" : "rawKeyDown", types ? key : { ...key, text: undefined }, modifiers);
            await send(view, "keyUp", { ...key, text: undefined }, modifiers);
        });
    else
        await view.press(value, { modifiers });
}

/** Presses the keys one after another, as a user does, so a page that only listens for them notices. */
export async function holdKeys(view: WebView, modifiers: Modifier[] = [], act: (modifiers: Modifier[]) => Promise<void>) {
    let held: Modifier[] = [];
    try {
        for (let modifier of modifiers) {
            held.push(modifier);
            await send(view, "rawKeyDown", modifierKeys[modifier], held);
        }
        await act(modifiers);
    } finally {
        while (held.length)
            await send(view, "keyUp", modifierKeys[held.pop()!], held);
    }
}

export function toBits(modifiers: readonly Modifier[]) {
    let bits = 0;
    for (let modifier of modifiers)
        bits |= modifierKeys[modifier].bit;
    return bits;
}

function findKey(value: string, shifted: boolean): Key | undefined {
    let namedKey = namedKeys[value];
    if (namedKey)
        return { key: value == "Space" ? " " : value, code: value, windowsVirtualKeyCode: namedKey, text: { Enter: "\r", Space: " " }[value] };

    if (value.length != 1)
        return;

    let [characters, code, windowsVirtualKeyCode] = characterKeys.find(([characters]) => characters.includes(value)) ?? [value, "", 0];
    let character = shifted ? characters.at(-1)! : value;
    return { key: character, code, windowsVirtualKeyCode, text: character };
}

function send(view: WebView, type: string, { key, code, windowsVirtualKeyCode, text }: Key, modifiers: readonly Modifier[]) {
    return view.cdp("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, text, modifiers: toBits(modifiers) });
}
