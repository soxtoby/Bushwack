import { afterAll, describe, expect, test } from "bun:test";
import {
    always, browser, button, click, expectState, expectVisible, hidden, holding, hover, rule, testId, text, visible, when, within, type Exploration, type Step, type Trace
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let phone = webview({ screen: { width: 390, height: 844, touch: true } });
let limes = testId("limes");
let mint = testId("mint");

afterAll(() => server.stop(true));

describe("hover", () => {
    for (let way of ["display", "visibility", "opacity", "script", "shadow"]) {
        test("shows a button hidden by " + way + " for the next step to click", async () => {
            let sut = browser({ driver, url: url + way });

            let result = await sut.run([
                expectState(hidden(button("Remove"))), hover(limes), expectVisible(within(limes, button("Remove"))),
                click(within(limes, button("Remove"))), expectVisible(text("Removed limes"))
            ]);

            expect(labelsOf(result.runs[0]!)).toEqual(["Hover over limes", "Click Remove"]);
        });
    }

    test("leaves the mouse there until another step moves it", async () => {
        let sut = browser({ driver, url: url + "display" });

        await sut.run([
            hover(limes), expectVisible(within(limes, button("Remove"))), hover(mint), expectState(hidden(within(limes, button("Remove")))),
            click(within(mint, button("Remove"))), expectVisible(text("Removed mint"))
        ]);
    });

    test("notices what shows once something else moves under the mouse", async () => {
        let sut = browser({ driver, url: url + "sliding" });

        await sut.run([hover(limes), click(within(limes, button("Remove"))), expectState(hidden(limes)), expectVisible(within(mint, button("Remove")))]);
    });

    test("reaches a button far down something taller than the screen", async () => {
        let sut = browser({ driver, url: url + "tall" });

        await sut.run([hover(limes), click(within(limes, button("Remove"))), expectVisible(text("Removed limes"))]);
    });

    test("shows rules what only a style reveals", async () => {
        let sut = browser({ driver, url: url + "display", rules: [rule("Shows one", when(visible(button("Remove")), hidden(within(mint, button("Remove")))))] });

        let result = await sut.run([hover(limes)]);

        expect(result.runs[0]!.hits["Shows one"]).toBeGreaterThan(0);
    });

    test("works on something disabled", async () => {
        let sut = browser({ driver, url: url + "disabled" });

        await sut.run([hover(button("Order")), expectVisible(text("Choose a drink first"))]);
    });

    test("waits for its target as long as timeoutMs", async () => {
        let sut = browser({ driver, url: url + "display", timeoutMs: 200 });

        await expect(sut.run([hover(testId("rum"))])).rejects.toThrow("No actionable match");
    });

    test("fails on a touch screen", async () => {
        let sut = browser({ driver: phone, url: url + "display" });

        await expect(sut.run([hover(limes)])).rejects.toThrow("Cannot hover on a touch screen");
    });

    test("cannot have keys held during it", () => {
        expect(() => holding("Control", hover(limes))).toThrow("Expected a click, a key press or a drag");
    });
});

describe("exploration", () => {
    for (let way of ["display", "visibility", "opacity", "script", "shadow", "wrapper"]) {
        test("hovers to use what is hidden by " + way, async () => {
            let steps = await explore(way, { steps: 4 });

            expect(steps).toEqual([hover(expect.anything()), click(button("Remove")), hover(expect.anything()), click(button("Remove"))]);
            expect(steps[0]).not.toEqual(steps[2]);
        });
    }

    test("reduces and replays a failure that takes a hover", async () => {
        let sut = browser({ driver, url: url + "mixed", timeoutMs: 1000, rules: [rule("Keeps mint", always(({ text }) => !text.includes("Removed mint")))] });

        let failure = await capture(sut.explore({ steps: 30, seed: 1 }));

        expect(failure.trace.steps).toEqual([hover(mint), click(button("Remove"))]);
        expect(failure.message).toContain("Hover over mint");
        await expect(sut.replay(JSON.parse(JSON.stringify(failure.trace.steps)))).rejects.toThrow("Keeps mint");
    }, 30000);

    test("tries only a few places that look the same if they reveal nothing, on top of the steps it was asked for", async () => {
        let sut = browser({ driver, url: url + "menus" });

        let result = await sut.explore({ steps: 12, runs: 2, seed: 1 });

        let steps = result.runs.flatMap(run => run.steps);
        let hovers = steps.filter(step => step.kind == "hover");
        expect(steps.filter(step => step.kind == "click")).toEqual(Array(24).fill(click(button("Refresh"))));
        expect(hovers.length).toBeWithin(1, 4);
        expect(new Set(hovers.map(step => JSON.stringify(step))).size).toBe(hovers.length);
    });

    test("uses what a hover in the setup adds to the page", async () => {
        let result = await browser({ driver, url: url + "absence" }).explore({ steps: 1, runs: 8, seed: 1, setup: [hover(mint)] });

        expect(result.runs.map(({ steps }) => steps)).toEqual(Array(8).fill([hover(mint), click(button("Remove"))]));
    });

    test("replays a failure that takes a hover which revealed nothing", async () => {
        let sut = browser({ driver, url: url + "menus?armed", rules: [rule("Refreshes", always(({ text }) => !text.includes("Broken")))] });

        let failure = await capture(sut.explore({ steps: 12, seed: 1 }));

        expect(failure.trace.steps).toEqual([hover(expect.anything()), click(button("Refresh"))]);
        await expect(sut.replay(JSON.parse(JSON.stringify(failure.trace.steps)))).rejects.toThrow("Refreshes");
    }, 30000);

    for (let difference of ["attribute", "control"]) {
        test("finds the one row among many alike that differs by its " + difference, async () => {
            let steps = await explore("odd-" + difference, { steps: 12 });

            expect(steps).toContainEqual(click(button("Resolve")));
        }, 15000);
    }

    test("leaves alone what is excluded", async () => {
        let steps = await explore("mixed", { steps: 6, exclude: [button("Remove")] });

        expect(steps.filter(step => step.kind != "hover")).toEqual(Array(6).fill(click(button("Refresh"))));
    });

    test("does not hover on a touch screen", async () => {
        let result = await browser({ driver: phone, url: url + "mixed" }).explore({ steps: 5, seed: 1 });

        expect(result.runs[0]!.steps).toEqual(Array(5).fill(click(button("Refresh"))));
    });

    async function explore(way: string, options: Exploration): Promise<Step[]> {
        let result = await browser({ driver, url: url + way, timeoutMs: 1000 }).explore({ seed: 1, ...options });
        return [...result.runs[0]!.steps];
    }
});

function labelsOf(trace: Trace) {
    return trace.frames.map(frame => frame.label).filter(label => !/^(Open|Expect) /.test(label));
}

function serve(request: Request) {
    let { pathname, search } = new URL(request.url);
    return new Response(pageFor(pathname.slice(1), search), { headers: { "content-type": "text/html" } });
}

function pageFor(way: string, search: string) {
    let styles: Record<string, string> = {
        display: "li button { display: none } li:hover button { display: inline }",
        visibility: "li button { visibility: hidden } li:hover button { visibility: visible }",
        opacity: "li button { opacity: 0; transition: opacity 150ms } li:hover button { opacity: 1 }",
        script: "li button { display: none } li[data-hovered] button { display: inline }",
        sliding: "li button { display: none } li:hover button { display: inline } li.removed { display: none }",
        tall: "li { height: 1800px; position: relative } li button { display: none; position: absolute; bottom: 0 } li:hover button { display: inline }",
        wrapper: "li div { display: inline-block; padding: 4px } li button { visibility: hidden } li:hover button { visibility: visible }",
        mixed: "li button { display: none } li:hover button { display: inline }",
        disabled: "p { display: none } button:hover + p { display: block }"
    };
    if (way == "menus")
        return `<!doctype html><link rel="icon" href="data:,"><style>.closed button { display: none }</style>
            <button onclick="if (window.armed) this.after('Broken')">Refresh</button>
            ${["limes", "mint", "rum", "gin", "ice", "salt"].map(item => `<div ${search && `onmouseenter="armed = true"`}>${item} <div class="closed"><button>Remove</button></div></div>`).join("")}`;

    if (way.startsWith("odd-"))
        return oddPage(way);

    return `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><style>li { padding: 8px } ${styles[way] ?? ""}</style>
        ${way == "disabled" ? "<button disabled>Order</button><p>Choose a drink first</p>" : `<ul>${["limes", "mint"].map(item => row(item, way)).join("")}</ul>`}
        ${way == "mixed" ? "<button>Refresh</button>" : ""}
        <output></output>
        ${way == "script" ? markHovered : way == "absence" ? addWhileHovered : ""}
        ${way == "absence" ? "<button>Refresh</button>" : ""}`;
}

/** One of forty rows can do something that the others cannot, but is built the same. */
function oddPage(way: string) {
    let isOdd = (index: number) => index == 22;
    return `<!doctype html><link rel="icon" href="data:,">
        <style>li button { display: none } ${way == "odd-attribute" ? "li[data-status=conflict]:hover button" : "li:hover button"} { display: inline }</style>
        <ul>${Array.from({ length: 40 }, (_, index) => `<li data-id="${index}" data-status="${way == "odd-attribute" && isOdd(index) ? "conflict" : "clean"}">Item ${index}
            <button>${way == "odd-attribute" || isOdd(index) ? "Resolve" : "Open"}</button></li>`).join("")}</ul>`;
}

/** Goes by pointer events, as React Aria does. */
let markHovered = `<script>
    for (let row of document.querySelectorAll("li")) {
        row.onpointerenter = event => event.pointerType == "mouse" && (row.dataset.hovered = "");
        row.onpointerleave = () => delete row.dataset.hovered;
    }
</script>`;

/** Leaves no sign of the buttons in the page, as a component that only renders them while hovered does. */
let addWhileHovered = `<script>
    for (let row of document.querySelectorAll("li")) {
        let remove = row.querySelector("button");
        remove.remove();
        row.onpointerenter = () => row.append(remove);
        row.onpointerleave = () => remove.remove();
    }
</script>`;

function row(item: string, way: string) {
    let remove = `<button onclick="document.querySelector('output').textContent='Removed ${item}'${way == "sliding" ? ";setTimeout(() => this.closest('li').className='removed', 300)" : ""}">Remove</button>`;
    return way == "shadow"
        ? `<section data-testid="${item}"><template shadowrootmode="open"><style>button { display: none } div:hover button { display: inline }</style><div><slot></slot> ${remove}</div></template>${item}</section>`
        : `<li data-testid="${item}">${item} ${way == "wrapper" ? `<div>${remove}</div>` : remove}</li>`;
}
