import type { WebView } from "bun";

export interface Point {
    x: number;
    y: number;
}

export async function press(view: WebView, point: Point, touch: boolean) {
    if (touch) {
        await touchTo(view, "touchStart", point);
        await touchTo(view, "touchEnd");
    } else {
        await view.click(point.x, point.y);
    }
}

export async function drag(view: WebView, start: Point, end: Point, options: { touch: boolean; native: boolean }) {
    if (options.touch)
        await dragByTouch(view, start, end);
    else
        await dragByMouse(view, start, end, options.native);
}

async function dragByTouch(view: WebView, start: Point, end: Point) {
    await touchTo(view, "touchStart", start);
    for (let point of pathBetween(start, end)) {
        await touchTo(view, "touchMove", point);
        await nextFrame(view);
    }
    await touchTo(view, "touchEnd");
}

/** Once Chrome starts dragging something with `draggable`, the mouse no longer moves and drag events have to take over. */
async function dragByMouse(view: WebView, start: Point, end: Point, native: boolean) {
    let data: unknown;
    let onIntercepted = (event: Event) => data = (event as MessageEvent).data.data;
    let mouseTo = (type: string, point: Point, buttons: number) => view.cdp("Input.dispatchMouseEvent", { type, ...point, button: "left", buttons, clickCount: 1 });
    let dragTo = (type: string, point: Point) => view.cdp("Input.dispatchDragEvent", { type, ...point, data });

    view.addEventListener("Input.dragIntercepted", onIntercepted);
    await view.cdp("Input.setInterceptDrags", { enabled: true });
    try {
        await mouseTo("mouseMoved", start, 0);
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

function touchTo(view: WebView, type: string, point?: Point) {
    return view.cdp("Input.dispatchTouchEvent", { type, touchPoints: point ? [point] : [] });
}

/** Lets the page react to a movement before the next one. A page that navigates away has no more frames. */
function nextFrame(view: WebView) {
    return view.evaluate("new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)))").catch(() => {});
}
