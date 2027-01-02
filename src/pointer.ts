import type { WebView } from "bun";
import type { Modifier } from "./api.js";
import { toBits } from "./keyboard.js";

export interface Point {
    x: number;
    y: number;
}

export interface PressOptions {
    touch: boolean;
    modifiers?: Modifier[];
    clickCount?: 1 | 2;
}

let lastTapMs = 0;

export async function press(view: WebView, point: Point, { touch, modifiers = [], clickCount = 1 }: PressOptions) {
    if (touch) {
        await touchTo(view, "touchStart", point, modifiers);
        await touchTo(view, "touchEnd", undefined, modifiers);
        lastTapMs = Date.now();
    } else {
        await view.click(point.x, point.y, { clickCount, modifiers });
    }
}

/** Chrome counts taps by itself, but has to be told that a click of the mouse is the second one. */
export async function doublePress(view: WebView, point: Point, options: PressOptions) {
    await press(view, point, options);
    await press(view, point, { ...options, clickCount: 2 });
}

/** Chrome counts taps in the same place until it has seen none for a while, so an earlier one would make the first of a pair the second. */
export async function untilTapsAreSeparate() {
    await Bun.sleep(Math.max(0, lastTapMs + 500 - Date.now()));
}

/** Only the browser's own mouse makes `:hover` styles apply. It stays there until something else moves it. */
export async function hover(view: WebView, { x, y }: Point, modifiers: Modifier[] = []) {
    await view.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers: toBits(modifiers) });
}

interface DragOptions {
    touch: boolean;
    native: boolean;
    modifiers: Modifier[];
}

export async function drag(view: WebView, start: Point, end: Point, options: DragOptions) {
    if (options.touch)
        await dragByTouch(view, start, end, options);
    else
        await dragByMouse(view, start, end, options);
}

async function dragByTouch(view: WebView, start: Point, end: Point, { modifiers }: DragOptions) {
    await touchTo(view, "touchStart", start, modifiers);
    for (let point of pathBetween(start, end)) {
        await touchTo(view, "touchMove", point, modifiers);
        await nextFrame(view);
    }
    // Chrome takes a finger that lifts while moving fast as a fling, and the next tap would only stop that instead of clicking. Holding still for about 40 ms makes it forget the speed.
    await Bun.sleep(80);
    await touchTo(view, "touchEnd", undefined, modifiers);
}

/** Once Chrome starts dragging something with `draggable`, the mouse no longer moves and drag events have to take over. */
async function dragByMouse(view: WebView, start: Point, end: Point, { native, modifiers: held }: DragOptions) {
    let modifiers = toBits(held);
    let data: unknown;
    let onIntercepted = (event: Event) => data = (event as MessageEvent).data.data;
    let mouseTo = (type: string, point: Point, buttons: number) => view.cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", buttons, clickCount: 1, modifiers });
    let dragTo = (type: string, point: Point) => view.cdp("Input.dispatchDragEvent", { type, ...point, data, modifiers });

    view.addEventListener("Input.dragIntercepted", onIntercepted);
    await view.cdp("Input.setInterceptDrags", { enabled: true });
    try {
        await hover(view, start, held);
        await mouseTo("mousePressed", start, 1);
        let entered = false;
        for (let [index, point] of pathBetween(start, end).entries()) {
            if (data && !entered)
                await dragTo("dragEnter", point);
            entered = !!data;
            await (data ? dragTo("dragOver", point) : mouseTo("mouseMoved", point, 1));
            await nextFrame(view);

            let deadlineMs = Date.now() + 300;
            while (native && !data && index == 1 && Date.now() < deadlineMs)
                await Bun.sleep(4);
        }
        if (data)
            await dragTo("drop", end);

        await mouseTo("mouseReleased", end, 0);
    } finally {
        view.removeEventListener("Input.dragIntercepted", onIntercepted);
        await view.cdp("Input.setInterceptDrags", { enabled: false });
    }
}

/** Starts slowly because libraries wait for a small movement before they treat a press as a drag, and stays at the end because some only notice where they are on the next move. */
function pathBetween(start: Point, end: Point) {
    return [0.05, 0.1, 0.3, 0.5, 0.7, 0.9, 1, 1].map(progress => ({
        x: start.x + (end.x - start.x) * progress,
        y: start.y + (end.y - start.y) * progress
    }));
}

function touchTo(view: WebView, type: string, point?: Point, modifiers: Modifier[] = []) {
    return view.cdp("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [], modifiers: toBits(modifiers) });
}

/** Lets the page react to a movement before the next one. A page that navigates away has no more frames. */
function nextFrame(view: WebView) {
    return view.evaluate("new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))").catch(() => {});
}
