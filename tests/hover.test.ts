import { afterAll, describe, expect, test } from "bun:test";
import {
    browser, button, click, expectState, expectVisible, hidden, holding, hover, role, rule, testId, text, visible, when, within, type Trace
} from "bushwack";
import { webview } from "bushwack/bun";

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
        expect(() => holding("Control", hover(limes))).toThrow("Expected a click or a key press");
    });
});

function labelsOf(trace: Trace) {
    return trace.frames.map(frame => frame.label).filter(label => !/^(Open|Expect) /.test(label));
}

function serve(request: Request) {
    let way = new URL(request.url).pathname.slice(1);
    return new Response(pageFor(way), { headers: { "content-type": "text/html" } });
}

function pageFor(way: string) {
    let styles: Record<string, string> = {
        display: "li button { display: none } li:hover button { display: inline }",
        visibility: "li button { visibility: hidden } li:hover button { visibility: visible }",
        opacity: "li button { opacity: 0; transition: opacity 150ms } li:hover button { opacity: 1 }",
        script: "li button { display: none } li[data-hovered] button { display: inline }",
        sliding: "li button { display: none } li:hover button { display: inline } li.removed { display: none }",
        tall: "li { height: 1800px; position: relative } li button { display: none; position: absolute; bottom: 0 } li:hover button { display: inline }",
        disabled: "p { display: none } button:hover + p { display: block }"
    };
    return `<!doctype html><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><style>li { padding: 8px } ${styles[way] ?? ""}</style>
        ${way == "disabled" ? "<button disabled>Order</button><p>Choose a drink first</p>" : `<ul>${["limes", "mint"].map(item => row(item, way)).join("")}</ul>`}
        <output></output>
        ${way == "script" ? markHovered : ""}`;
}

/** Goes by pointer events, as React Aria does. */
let markHovered = `<script>
    for (let row of document.querySelectorAll("li")) {
        row.onpointerenter = event => event.pointerType == "mouse" && (row.dataset.hovered = "");
        row.onpointerleave = () => delete row.dataset.hovered;
    }
</script>`;

function row(item: string, way: string) {
    let remove = `<button onclick="document.querySelector('output').textContent='Removed ${item}'${way == "sliding" ? ";setTimeout(() => this.closest('li').className='removed', 300)" : ""}">Remove</button>`;
    return way == "shadow"
        ? `<section data-testid="${item}"><template shadowrootmode="open"><style>button { display: none } div:hover button { display: inline }</style><div><slot></slot> ${remove}</div></template>${item}</section>`
        : `<li data-testid="${item}">${item} ${remove}</li>`;
}
