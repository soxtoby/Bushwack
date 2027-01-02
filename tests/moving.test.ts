import { afterAll, describe, expect, test } from "bun:test";
import { browser, button, chooseFile, click, doubleClick, drag, expectVisible, field, file, hover, noPageErrors, press, rightClick, select, text, type Action, type Step } from "bushwack";
import { webview } from "bushwack/bun";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let desktop = webview();
let phone = webview({ screen: { width: 390, height: 844, touch: true } });

afterAll(() => server.stop(true));

describe("an action on something that moves", () => {
    let save = button("Save");
    let actions: [outcome: string, action: Action, screen: typeof phone][] = [
        ["tapped", click(save), phone],
        ["clicked", click(save), desktop],
        ["double-clicked", doubleClick(save), desktop],
        ["right-clicked", rightClick(save), desktop],
        ["hovered", hover(save), desktop],
        ["filled", chooseFile(button("Attach"), file("photo.txt", "Lime")), desktop],
        ["dragged out", drag(save, text("Shelf")), phone],
        ["dropped in", drag(text("Shelf"), save), phone]
    ];

    for (let [outcome, action, screen] of actions) {
        test("is " + outcome + " once a script stops moving it", async () => {
            let sut = browser({ driver: screen, url: server.url.href + "sheet?script" });

            await sut.run(slides(2, outcome, action));
        });
    }

    // A tap that gets in before the next frame is fine, so it takes a few to be sure that one would miss.
    test("is tapped once a slide that starts in the next frame ends", async () => {
        let sut = browser({ driver: phone, url: server.url.href + "sheet?observer" });

        await sut.run(slides(6, "tapped", click(save)));
    });

    test("fails with the reason if it never stops", async () => {
        let result = attempt([click(button("Drifting"))], 500);

        await expect(result).rejects.toThrow(/^No actionable match for .*"Drifting".*: it was still moving/);
    });

    test("fails with the reason if the place to drag to never stops", async () => {
        let result = attempt([drag(button("Resting"), button("Drifting"))], 500);

        await expect(result).rejects.toThrow("it was still moving");
    });

    test("still works with a key, wherever it has moved to", async () => {
        await attempt([press(button("Drifting"), "Enter"), expectVisible(text("Used Drifting"))]);
    });

    test("is not left waiting for a frame by a page whose clock is replaced", async () => {
        let sut = browser({ driver: desktop, url: server.url.href + "endless", beforeLoad: () => { window.requestAnimationFrame = () => 0; } });

        await sut.run([click(button("Resting")), expectVisible(text("Used Resting"))]);
    });

    test("does not wait for something that changes size around the same center", async () => {
        await attempt([click(button("Pulsing")), expectVisible(text("Used Pulsing"))]);
    });

    test("does not wait for something else that moves", async () => {
        await attempt([click(button("Resting")), expectVisible(text("Used Resting"))]);
    });

    function slides(times: number, outcome: string, action: Action) {
        return Array.from({ length: times }, (_, index) => [
            select(field("Warning"), index % 2 ? "shown" : "hidden"), action, expectVisible(text(index + 1 + " " + outcome + " while still"))
        ]).flat();
    }

    function attempt(steps: Step[], timeoutMs?: number) {
        return browser({ driver: desktop, url: server.url.href + "endless", timeoutMs }).run(steps);
    }
});

describe("exploration", () => {
    test("leaves alone what never stops moving", async () => {
        let sut = browser({ driver: desktop, url: server.url.href + "endless", rules: [noPageErrors] });

        let result = await sut.explore({ steps: 8, seed: 1 });

        let used = result.runs[0]!.steps.map(step => "target" in step && step.target.options?.name);
        expect(used).toHaveLength(8);
        expect(new Set(used)).toEqual(new Set(["Pulsing", "Resting"]));
    }, 15000);
});

function serve(request: Request) {
    let pages: Record<string, string> = { "/sheet": sheetPage(new URL(request.url).search.slice(1)), "/endless": endlessPage() };
    return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">' + pages[new URL(request.url).pathname], {
        headers: { "content-type": "text/html" }
    });
}

/** Slides to its new position whenever its size changes, as a sheet at the bottom of a phone does. A script can do that itself from the start, or an observer that runs after the next layout can start an animation. */
function sheetPage(way: string) {
    return `
        <style>
            #sheet { position: fixed; bottom: 0; left: 0; width: 390px; background: silver }
            #sheet button, #shelf { display: block; height: 40px; touch-action: none; user-select: none }
        </style>
        <label>Warning<select onchange="resize(value)"><option>shown</option><option>hidden</option></select></label><div id="shelf">Shelf</div><output></output>
        <div id="sheet"><div id="warning" style="height: 100px">Out of limes</div><button id="save">Save</button><button id="attach">Attach</button></div>
        <script>
            let movingByScript = false;
            let isMoving = () => movingByScript || sheet.getAnimations().length > 0;
            let counts = {};
            let note = (outcome, tooEarly = isMoving()) => {
                counts[outcome] = (counts[outcome] ?? 0) + 1;
                document.querySelector("output").append(Object.assign(document.createElement("p"), { textContent: counts[outcome] + " " + outcome + " while " + (tooEarly ? "moving" : "still") }));
            };

            let height = sheet.offsetHeight;
            let slide = start => {
                let change = sheet.offsetHeight - height;
                height += change;
                if (change)
                    start(change);
            };
            let slideByScript = change => {
                let startMs = performance.now();
                let move = () => {
                    let remaining = Math.max(0, 1 - (performance.now() - startMs) / 400);
                    movingByScript = remaining > 0;
                    sheet.style.translate = "0 " + change * remaining + "px";
                    if (movingByScript)
                        requestAnimationFrame(move);
                };
                move();
            };
            let resize = warningState => {
                warning.hidden = warningState == "hidden";
                if ("${way}" == "script")
                    slide(slideByScript);
            };
            if ("${way}" == "observer")
                new ResizeObserver(() => slide(change => sheet.animate({ translate: ["0 " + change + "px", "0 0"] }, 400))).observe(sheet);

            save.onclick = event => note(event.pointerType == "touch" ? "tapped" : "clicked");
            save.ondblclick = () => note("double-clicked");
            save.oncontextmenu = event => { event.preventDefault(); note("right-clicked"); };
            // Something that arrives under a resting mouse is entered, but the mouse does not move.
            save.onmousemove = () => note("hovered");
            attach.onclick = () => {
                let tooEarly = isMoving();
                let input = Object.assign(document.createElement("input"), { type: "file", onchange: () => note("filled", tooEarly) });
                input.click();
            };

            let pressed;
            let isIn = (element, { clientX, clientY }) => document.elementFromPoint(clientX, clientY) == element;
            onpointerdown = event => pressed = event.target;
            onpointerup = event => {
                if (pressed == save && isIn(shelf, event))
                    note("dragged out");
                if (pressed == shelf && isIn(save, event))
                    note("dropped in");
            };
        </script>`;
}

function endlessPage() {
    return `
        <style>
            button { display: block; margin: 40px; width: 100px }
            #drifting { animation: drift 2s linear infinite } @keyframes drift { to { translate: 800px } }
            #pulsing { animation: pulse 1s infinite alternate } @keyframes pulse { to { scale: 1.3 } }
            i { display: block; width: 20px; height: 20px; background: red; animation: drift 5s }
        </style>
        <button id="drifting" onclick="use(this)">Drifting</button><button id="pulsing" onclick="use(this)">Pulsing</button><button onclick="use(this)">Resting</button><i></i><p></p>
        <script>let use = button => document.querySelector("p").textContent = "Used " + button.textContent;</script>`;
}
