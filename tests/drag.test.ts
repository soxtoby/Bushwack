import { afterAll, describe, expect, test } from "bun:test";
import { after, browser, button, click, drag, eventually, type Exploration, expectVisible, holding, noPageErrors, visible, nth, always, role, rule, settled, testId, text } from "bushwack";
import { webview } from "bushwack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let driver = webview();
let phone = webview({ screen: { width: 390, height: 844, touch: true } });
let grip = (drink: string) => button("Move " + drink);

afterAll(() => server.stop(true));

describe("drag", () => {
    for (let [label, screen] of [["mouse", driver], ["touch", phone]] as const) {
        test("moves something by " + label + " to another element or by a distance", async () => {
            let sut = browser({ driver: screen, url: server.url.href + "list" });

            await sut.run([
                drag(grip("Daiquiri"), grip("Paloma")), expectVisible(text("Order: Negroni, Paloma, Daiquiri")),
                drag(grip("Daiquiri"), { x: 0, y: -40 }), expectVisible(text("Order: Negroni, Daiquiri, Paloma"))
            ]);
        });
    }

    test("leaves a touch screen ready for a tap straight after", async () => {
        let sut = browser({ driver: phone, url: server.url.href + "crop" });
        let crop = drag(button("Crop"), { x: 150, y: 75 });
        let use = click(button("Use photo"));

        await sut.run([crop, use, expectVisible(text("Used 1")), crop, use, expectVisible(text("Used 2")), crop, use, expectVisible(text("Used 3"))]);
    });

    test("drops something that uses the browser's own dragging", async () => {
        let sut = browser({ driver, url: server.url.href + "board" });

        await sut.run([drag(text("Buy limes"), text("Done")), expectVisible(text("Buy limes is done")), expectVisible(text("Finished dragging"))]);
    });

    test("only drops where the page allows it", async () => {
        let sut = browser({ driver, url: server.url.href + "board" });

        await sut.run([drag(text("Buy limes"), text("Notes")), expectVisible(text("Finished dragging")), expectVisible(text("Nothing done"))]);
    });

    test("holds keys down from before the press until after the drop, with the browser's own dragging", async () => {
        let sut = browser({ driver, url: server.url.href + "copying" });

        let result = await sut.run([
            holding("Control", drag(text("Limes"), text("Basket"))), expectVisible(text("Keys down: Control. Events: Control+pointerdown Control+dragstart Control+dragenter Control+dragover Control+drop. Keys up: Control.")), expectVisible(text("Copied")),
            drag(text("Limes"), text("Basket")), expectVisible(text("Keys down: . Events: pointerdown dragstart dragenter dragover drop. Keys up: .")), expectVisible(text("Moved"))
        ]);

        expect(result.runs[0]!.frames.map(frame => frame.label)).toContain("Ctrl-drag Limes to Basket");
    });

    for (let [label, screen] of [["mouse", driver], ["touch", phone]] as const) {
        test("holds keys down while a script follows the pointer by " + label, async () => {
            let sut = browser({ driver: screen, url: server.url.href + "copying" });

            await sut.run([
                holding(["Shift", "Control"], drag(text("Grip"), { x: 0, y: 60 })),
                expectVisible(text("Keys down: Control Shift. Events: Control+Shift+pointerdown Control+Shift+pointermove Control+Shift+pointerup. Keys up: Shift Control."))
            ]);
        });
    }

    test("is a different action to a rule with keys held", async () => {
        let dropped = eventually(visible(text("Copied"))).within(1000);
        let sut = browser({ driver, url: server.url.href + "copying", rules: [
            rule("Moves", after(drag(text("Limes"), text("Basket")), dropped)), rule("Copies", after(holding("Control", drag(text("Limes"), text("Basket"))), dropped))
        ] });

        let result = await sut.run([holding("Control", drag(text("Limes"), text("Basket")))]);

        expect(result.runs[0]!.hits).toEqual({ Moves: 0, Copies: 1 });
    });

    test("sets a slider", async () => {
        let sut = browser({ driver, url: server.url.href + "sliders" });

        await sut.run([drag(role("slider", { name: "Strength" }), { x: 1000, y: 0 }), expectVisible(text("Strength 100"))]);
    });

    test("scrolls to reach both ends", async () => {
        let sut = browser({ driver, url: server.url.href + "tall" });

        await sut.run([drag(testId("card"), testId("place")), expectVisible(text("Dropped in place"))]);
    });

    test("fails if there is nowhere to drag to", async () => {
        let sut = browser({ driver, url: server.url.href + "list" });

        await expect(sut.run([drag(grip("Daiquiri"), grip("Mojito"))])).rejects.toThrow("No actionable match");
    });
});

describe("nth", () => {
    test("picks one of several visible matches", async () => {
        let sut = browser({ driver, url: server.url.href + "list" });

        await sut.run([drag(nth(testId("grip"), 0), nth(testId("grip"), 2)), expectVisible(text("Order: Negroni, Paloma, Daiquiri"))]);
        await expect(sut.run([click(nth(testId("grip"), 3))])).rejects.toThrow("No actionable match");
    });
});

describe("exploration", () => {
    test("drags nothing unless told to", async () => {
        let steps = await explore("list", { steps: 12 });

        expect(steps.filter(step => step.kind == "drag")).toEqual([]);
    });

    for (let [label, screen] of [["mouse", driver], ["touch", phone]] as const) {
        test("finds what a script lets users drag by " + label + ", and where to", async () => {
            let orders = new Set<string>();
            let sut = browser({ driver: screen, url: server.url.href + "list", rules: [noPageErrors, rule("Records", always(({ text }) => !!orders.add(/Order: .*/.exec(text)?.[0] ?? "")))] });

            let result = await sut.explore({ steps: 25, seed: 1, drags: true });

            let drags = result.runs[0]!.steps.flatMap(step => step.kind == "drag" ? [step] : []);
            expect(drags.some(({ to }) => "by" in to)).toBe(true);
            expect(drags.some(({ to }) => "x" in to)).toBe(true);
            expect(orders.size).toBeGreaterThan(3);
        }, 15000);
    }

    test("finds the places that accept a drop, without disturbing the page", async () => {
        let sut = browser({ driver, url: server.url.href + "board", rules: [noPageErrors, rule("Never looks dragged over", settled(({ text }) => !text.includes("Over")))] });

        let result = await sut.explore({ steps: 12, seed: 1, drags: true });

        let drags = result.runs[0]!.steps.flatMap(step => step.kind == "drag" ? [step] : []);
        expect(new Set(drags.map(({ target }) => target.value))).toEqual(new Set(["Buy limes", "Wash glasses"]));
        expect(new Set(drags.map(({ to }) => "by" in to && to.value))).toEqual(new Set(["Done", "Bin"]));
    }, 15000);

    for (let way of ["display", "visibility", "opacity"]) {
        test("hovers to find handles hidden by " + way + ", and drags them to other rows", async () => {
            let steps = await explore("grips?" + way, { steps: 8, drags: true });

            let drags = steps.flatMap((step, index) => step.kind == "drag" ? [{ ...step, before: steps[index - 1]!.kind }] : []);
            expect(drags).toHaveLength(4);
            expect(drags.every(({ target, before }) => target.value == "::" && before == "hover")).toBe(true);
            expect(drags.flatMap(({ to }) => "by" in to ? [to.value] : []).every(place => ["limes", "mint", "rum"].includes(place))).toBe(true);
            expect(drags.some(({ to }) => "by" in to)).toBe(true);
        }, 15000);
    }

    test("hovers to follow a path that starts from something hidden", async () => {
        let sut = browser({ driver, url: server.url.href + "grips?visibility", rules: [rule("Limes come first", always(({ text }) => !text.includes("Order: mint")))] });

        let failure = await capture(sut.explore({ steps: 10, seed: 1, drags: { from: testId("grip"), to: testId("rum") } }));

        expect(failure.trace.steps).toMatchObject([{ kind: "hover", target: { value: "limes" } }, { kind: "drag", to: { value: "rum" } }]);
        await expect(sut.replay(failure.trace)).rejects.toThrow("Limes come first");
    }, 30000);

    test("moves sliders along their track", async () => {
        let steps = await explore("sliders", { steps: 16, drags: true });

        let drags = steps.flatMap(step => step.kind == "drag" && "x" in step.to ? [{ name: step.target.options?.name ?? step.target.value, ...step.to }] : []);
        expect(new Set(drags.map(({ name }) => name))).toEqual(new Set(["Strength", "Sweetness"]));
        expect(drags.every(({ x }) => Math.abs(x) <= 200)).toBe(true);
    }, 15000);

    test("follows the paths it is given", async () => {
        let steps = await explore("list", { steps: 20, drags: { from: testId("grip"), to: [role("heading", { name: "Drinks" }), { x: 0, y: 40 }] } });

        let drags = steps.flatMap(step => step.kind == "drag" ? [step] : []);
        expect(new Set(drags.map(({ target }) => target.options?.name))).toEqual(new Set(["Move Daiquiri", "Move Negroni", "Move Paloma"]));
        expect(new Set(drags.map(({ to }) => JSON.stringify(to)))).toEqual(new Set([JSON.stringify(role("heading", { name: "Drinks" })), '{"x":0,"y":40}']));
    }, 15000);

    test("leaves excluded things where they are", async () => {
        let steps = await explore("list", { steps: 15, drags: true, exclude: [grip("Daiquiri")] });

        let targets = new Set(steps.flatMap(step => step.kind == "drag" ? [step.target.options?.name] : []));
        expect(targets).toEqual(new Set(["Move Negroni", "Move Paloma"]));
    }, 15000);

    test("reduces and replays a failure that takes a drag", async () => {
        let sut = browser({ driver, url: server.url.href + "board", rules: [rule("Nothing is thrown away", always(({ text }) => !text.includes("is gone")))] });

        let failure = await capture(sut.explore({ steps: 20, seed: 1, drags: true }));

        expect(failure.trace.steps).toMatchObject([{ kind: "drag", to: { value: "Bin" } }]);
        await expect(sut.replay(failure.trace)).rejects.toThrow("Nothing is thrown away");
    }, 30000);

    async function explore(path: string, options: Exploration) {
        let result = await browser({ driver, url: server.url.href + path, rules: [noPageErrors] }).explore({ seed: 1, ...options });
        return result.runs[0]!.steps;
    }
});

function serve(request: Request) {
    let pages: Record<string, string> = { "/list": listPage(), "/board": boardPage(), "/sliders": slidersPage(), "/tall": tallPage(), "/copying": copyingPage(), "/crop": cropPage(), "/grips": gripsPage(new URL(request.url).search.slice(1)) };
    return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">' + pages[new URL(request.url).pathname], {
        headers: { "content-type": "text/html" }
    });
}

/** Reorders with pointer events, as most sortable lists do. */
function listPage() {
    return `
        <style>li { height: 40px } button { cursor: grab; touch-action: none; width: 40px; height: 30px }</style>
        <h1>Drinks</h1><ul></ul><p></p>
        <script>
            let drinks = ["Daiquiri", "Negroni", "Paloma"];
            let list = document.querySelector("ul");
            let show = () => {
                list.innerHTML = drinks.map(drink => '<li><button data-testid="grip" aria-label="Move ' + drink + '">⠿</button> ' + drink + '</li>').join("");
                document.querySelector("p").textContent = "Order: " + drinks.join(", ");
            };
            show();
            let dragged;
            list.onpointerdown = event => {
                dragged = event.target.closest("button")?.ariaLabel.slice(5);
                list.setPointerCapture(event.pointerId);
            };
            list.onpointerup = event => {
                if (dragged) {
                    let index = Math.min(2, Math.max(0, Math.floor((event.clientY - list.getBoundingClientRect().top) / 40)));
                    drinks = drinks.filter(drink => drink != dragged).toSpliced(index, 0, dragged);
                    dragged = undefined;
                    show();
                }
            };
        </script>`;
}

/** Uses the browser's own dragging. The bin fails for a drag that never started, as a probe is. */
function boardPage() {
    return `
        <style>section { width: 200px; height: 90px; border: 1px solid }</style>
        <div draggable="true">Buy limes</div><div draggable="true"><i></i><span>Wash glasses</span></div>
        <section id="done"><h2>Done</h2></section><section id="bin"><h2>Bin</h2></section><section><h2>Notes</h2></section>
        <p id="result">Nothing done</p><p id="state"></p><p id="over"></p>
        <script>
            let dragged;
            let show = (id, message) => document.querySelector(id).textContent = message;
            for (let card of document.querySelectorAll("[draggable]")) {
                card.ondragstart = event => {
                    dragged = card;
                    event.dataTransfer.setData("text/plain", card.textContent);
                };
                card.ondragend = () => {
                    dragged = undefined;
                    show("#state", "Finished dragging");
                };
            }
            let accept = (zone, drop) => {
                zone.ondragover = event => {
                    event.preventDefault();
                    show("#over", "Over");
                    if (zone.id == "bin")
                        dragged.classList.add("doomed");
                };
                zone.ondragleave = () => show("#over", "");
                zone.ondrop = event => {
                    show("#over", "");
                    show("#result", event.dataTransfer.getData("text/plain") + drop);
                };
            };
            accept(document.querySelector("#done"), " is done");
            accept(document.querySelector("#bin"), " is gone");
        </script>`;
}

/** The handle of a row is a plain box that only shows while the mouse is over the row. */
function gripsPage(way: string) {
    let [hidden, shown] = { visibility: ["visibility: hidden", "visibility: visible"], opacity: ["opacity: 0", "opacity: 1"] }[way] ?? ["display: none", "display: inline"];
    return `
        <style>p { height: 40px } p span { cursor: grab; touch-action: none; ${hidden} } p:hover span { ${shown} }</style>
        <main></main><output></output>
        <script>
            let items = ["limes", "mint", "rum"];
            let main = document.querySelector("main");
            let show = () => {
                main.innerHTML = items.map(item => '<p data-testid="' + item + '">' + item + ' <span data-testid="grip">::</span></p>').join("");
                document.querySelector("output").textContent = "Order: " + items.join(", ");
            };
            show();
            let dragged;
            main.onpointerdown = event => {
                dragged = event.target.matches("span") && event.target.parentElement.dataset.testid;
                main.setPointerCapture(event.pointerId);
            };
            main.onpointerup = event => {
                let place = document.elementsFromPoint(event.clientX, event.clientY).find(element => element.matches("p"));
                if (dragged && place) {
                    let index = items.indexOf(place.dataset.testid);
                    items = items.filter(item => item != dragged).toSpliced(index, 0, dragged);
                    show();
                }
                dragged = undefined;
            };
        </script>`;
}

/** Copies while Control is held, and lists the keys that each kind of event came with. */
function copyingPage() {
    return `
        <style>div { width: 200px; height: 60px } #grip { touch-action: none }</style>
        <div id="grip">Grip</div><div id="card" draggable="true">Limes</div><div id="basket">Basket</div><p></p><output></output>
        <script>
            let down, up, events;
            let reset = () => { down = []; up = []; events = new Set(); };
            let show = () => document.querySelector("p").textContent = "Keys down: " + down.join(" ") + ". Events: " + [...events].join(" ") + ". Keys up: " + up.join(" ") + ".";
            let note = event => {
                if (event.type == "pointerdown" && !event.ctrlKey)
                    reset();
                events.add([event.ctrlKey && "Control", event.shiftKey && "Shift", event.type].filter(Boolean).join("+"));
            };
            reset();
            onkeydown = event => {
                if (!down.length || up.length)
                    reset();
                down.push(event.key);
            };
            onkeyup = event => { up.push(event.key); show(); };
            onpointerdown = note;
            grip.addEventListener("pointerdown", event => grip.setPointerCapture(event.pointerId));
            grip.onpointermove = event => event.buttons && note(event);
            grip.onpointerup = note;
            card.ondragstart = event => { event.dataTransfer.setData("text/plain", "Limes"); event.dataTransfer.effectAllowed = "copyMove"; note(event); };
            basket.ondragenter = note;
            basket.ondragover = event => { event.preventDefault(); event.dataTransfer.dropEffect = event.ctrlKey ? "copy" : "move"; note(event); };
            basket.ondrop = event => { note(event); document.querySelector("output").textContent = event.ctrlKey ? "Copied" : "Moved"; show(); };
        </script>`;
}

function cropPage() {
    return `
        <button style="touch-action: none; margin: 100px 0 300px">Crop</button><br>
        <button onclick="document.querySelector('p').textContent = 'Used ' + ++uses">Use photo</button><p></p>
        <script>let uses = 0;</script>`;
}

function slidersPage() {
    return `
        <label>Strength<input type="range" value="50" style="width: 200px" oninput="document.querySelector('p').textContent = 'Strength ' + value"></label>
        <div style="width: 200px; height: 20px; position: relative; background: silver">
            <span role="slider" aria-label="Sweetness" tabindex="0" style="position: absolute; left: 90px; width: 20px; height: 20px; background: black"></span>
        </div><p></p>`;
}

function tallPage() {
    return `
        <div style="height: 1500px"></div>
        <div data-testid="place" style="height: 40px">Place</div><div style="height: 600px"></div>
        <div data-testid="card" style="height: 40px; touch-action: none">Card</div><div style="height: 1500px"></div>
        <p></p>
        <script>
            let place = document.querySelector("[data-testid=place]");
            onpointerdown = event => window.started = event.target.dataset.testid;
            onpointerup = event => {
                if (started == "card" && document.elementFromPoint(event.clientX, event.clientY) == place)
                    place.textContent = "Dropped in place";
            };
        </script>`;
}
