import { afterAll, describe, expect, test } from "bun:test";
import {
    after, always, browser, button, click, doubleClick, eventually, expectState, type Exploration, expectVisible, field, fill, hasValue, holding, noPageErrors, press, rightClick, role, rule,
    type Step, testId, text, type Trace, visible, within
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let phone = webview({ screen: { width: 390, height: 844, touch: true } });
let limes = role("option", { name: "Limes" });
let mint = role("option", { name: "Mint" });
let archive = button("Archive");
let menuItem = (accessibleName: string) => role("menuitem", { name: accessibleName });

afterAll(() => server.stop(true));

describe("rightClick", () => {
    test("opens a context menu that can be used", async () => {
        let sut = browser({ driver, url });

        let result = await sut.run([rightClick(limes), expectVisible(text("Menu for Limes")), click(menuItem("Delete")), expectVisible(text("Deleted Limes"))]);

        expect(result.runs[0]!.frames[1]!.label).toBe("Right-click Limes");
    });

    test("is a different action from a click to a rule", async () => {
        let menu = eventually(visible(text("Menu for Limes"))).within(1000);
        let sut = browser({ driver, url, rules: [rule("Clicked", after(click(limes), menu)), rule("Right-clicked", after(rightClick(limes), menu))] });

        let result = await sut.run([rightClick(limes)]);

        expect(result.runs[0]!.hits).toEqual({ "Clicked": 0, "Right-clicked": 1 });
    });

    test("fails on a touch screen", async () => {
        let sut = browser({ driver: phone, url });

        await expect(sut.run([rightClick(limes)])).rejects.toThrow("Cannot right-click on a touch screen");
    });
});

describe("doubleClick", () => {
    for (let [label, screen] of [["mouse", driver], ["touch", phone]] as const) {
        test("clicks twice before the page gets a dblclick, by " + label, async () => {
            let sut = browser({ driver: screen, url });

            let result = await sut.run([doubleClick(limes), expectVisible(text("click 1, click 2, dblclick 2"))]);

            expect(result.runs[0]!.frames[1]!.label).toBe("Double-click Limes");
        });

        test("does not count earlier clicks, by " + label, async () => {
            let sut = browser({ driver: screen, url });

            await sut.run([click(limes), doubleClick(limes), expectVisible(text("click 1, click 1, click 2, dblclick 2"))]);
        });
    }

    test("is a different action from a click to a rule", async () => {
        let clicked = eventually(visible(text("click 1, click 2, dblclick 2"))).within(1000);
        let sut = browser({ driver, url, rules: [rule("Clicked", after(click(limes), clicked)), rule("Double-clicked", after(doubleClick(limes), clicked))] });

        let result = await sut.run([doubleClick(limes)]);

        expect(result.runs[0]!.hits).toEqual({ "Clicked": 0, "Double-clicked": 1 });
    });
});

describe("holding", () => {
    let note = field("Note");
    let keys = testId("keys");
    let pressed = (events: string) => expectState({ kind: "visible", target: within(keys, text(events)) });

    for (let [label, screen] of [["mouse", driver], ["touch", phone]] as const) {
        test("holds keys down during clicks, by " + label, async () => {
            let sut = browser({ driver: screen, url: url + "keys" });

            let result = await sut.run([
                holding(["Shift", "Control"], click(archive)), holding("Alt", doubleClick(archive)), click(archive),
                pressed("Control Control+Shift Control+Shift+click Alt Alt+click Alt+click Alt+dblclick click")
            ]);

            expect(labelsOf(result.runs[0]!)).toEqual(["Ctrl+Shift-click Archive", "Alt-double-click Archive", "Click Archive"]);
        });
    }

    test("holds keys down during a right-click", async () => {
        let sut = browser({ driver, url: url + "keys" });

        let result = await sut.run([holding("Shift", rightClick(archive)), pressed("Shift Shift+contextmenu")]);

        expect(labelsOf(result.runs[0]!)).toEqual(["Shift-right-click Archive"]);
    });

    test("presses shortcuts without typing their character", async () => {
        let sut = browser({ driver, url: url + "keys" });

        let result = await sut.run([
            fill(note, "Two limes"), holding("Control", press(note, "Enter")), expectState(hasValue(note, "Two limes")),
            holding("Control", press(note, "z")), expectState(hasValue(note, "")),
            holding(["Control", "Shift"], press(note, "z")), expectState(hasValue(note, "Two limes")),
            pressed("Control Control+Enter Control Control+z Control Control+Shift Control+Shift+Z")
        ]);

        expect(labelsOf(result.runs[0]!)).toEqual(["Fill Note · Two limes", "Press Note · Ctrl+Enter", "Press Note · Ctrl+z", "Press Note · Ctrl+Shift+z"]);
    });

    test("types what Shift makes of a key", async () => {
        let sut = browser({ driver, url: url + "keys" });

        await sut.run([
            holding("Shift", press(note, "a")), holding("Shift", press(note, ",")), holding("Shift", press(note, "?")), holding("Shift", press(note, "Enter")), press(note, "b"),
            expectState(hasValue(note, "A<?\nb"))
        ]);
    });

    test("opens a context menu from the keyboard", async () => {
        let sut = browser({ driver, url });

        await sut.run([holding("Shift", press(archive, "F10")), expectVisible(text("Menu for Archive"))]);
        await sut.run([press(archive, "ContextMenu"), expectVisible(text("Menu for Archive"))]);
    });

    test("is a different action to a rule from the one without keys", async () => {
        let sent = eventually(visible(keys)).within(1000);
        let sut = browser({ driver, url: url + "keys", rules: [
            rule("Enter", after(press(note, "Enter"), sent)), rule("Ctrl+Enter", after(holding("Control", press(note, "Enter")), sent)),
            rule("Click", after(click(archive), sent)), rule("Ctrl+Shift-click", after(holding(["Shift", "Control"], click(archive)), sent))
        ] });

        let result = await sut.run([holding("Control", press(note, "Enter")), holding("Control", holding("Shift", click(archive)))]);

        expect(result.runs[0]!.hits).toEqual({ "Enter": 0, "Ctrl+Enter": 1, "Click": 0, "Ctrl+Shift-click": 1 });
    });

    test("rejects actions and keys that it cannot hold", () => {
        expect(() => holding("Control", fill(note, "Limes"))).toThrow("Expected a click, a key press or a drag");
        expect(() => holding("Ctrl" as "Control", click(archive))).toThrow("Expected keys to hold to be Control, Alt, Shift, Meta");
    });
});

describe("exploration", () => {
    test("only clicks unless told to do more", async () => {
        let steps = await explore({ steps: 10 });

        expect(kindsOf(steps)).toEqual(new Set(["click"]));
    });

    test("right-clicks controls and the items of a list", async () => {
        let steps = await explore({ steps: 25, rightClicks: true });

        expect(kindsOf(steps)).toEqual(new Set(["click", "rightClick"]));
        expect([...targetsOf(steps, "rightClick")]).toEqual(expect.arrayContaining(["Limes", "Mint", "Archive"]));
    }, 15000);

    test("right-clicks only what it is given, besides what is excluded", async () => {
        let steps = await explore({ steps: 15, rightClicks: [role("option"), testId("note")], exclude: [mint] });

        expect(targetsOf(steps, "rightClick")).toEqual(new Set(["Limes", "Buy today"]));
    }, 15000);

    test("does not right-click on a touch screen", async () => {
        let result = await browser({ driver: phone, url }).explore({ steps: 8, seed: 1, rightClicks: true });

        expect(kindsOf(result.runs[0]!.steps)).toEqual(new Set(["click"]));
    }, 15000);

    for (let [label, screen] of [["mouse", driver], ["touch", phone]] as const) {
        test("double-clicks controls and the items of a list, by " + label, async () => {
            let result = await browser({ driver: screen, url }).explore({ steps: 15, seed: 1, doubleClicks: true });

            let { steps } = result.runs[0]!;
            expect(kindsOf(steps)).toEqual(new Set(["click", "doubleClick"]));
            expect(targetsOf(steps, "doubleClick")).toEqual(new Set(["Limes", "Mint", "Archive"]));
        }, 15000);
    }

    test("double-clicks only what it is given", async () => {
        let steps = await explore({ steps: 10, doubleClicks: testId("note") });

        expect(targetsOf(steps, "doubleClick")).toEqual(new Set(["Buy today"]));
    }, 15000);

    test("reduces and replays a failure that takes a right-click", async () => {
        let sut = browser({ driver, url, rules: [rule("Keeps limes", always(({ text }) => !text.includes("Deleted Limes")))] });

        let failure = await capture(sut.explore({ steps: 20, seed: 1, rightClicks: limes }));

        expect(failure.trace.steps).toEqual([rightClick(limes), click(menuItem("Delete"))]);
        await expect(sut.replay(JSON.parse(JSON.stringify(failure.trace.steps)))).rejects.toThrow("Keeps limes");
    }, 30000);

    async function explore(options: Exploration) {
        let result = await browser({ driver, url, rules: [noPageErrors] }).explore({ seed: 1, ...options });
        return result.runs[0]!.steps;
    }
});

function kindsOf(steps: readonly Step[]) {
    return new Set(steps.map(step => step.kind));
}

function labelsOf(trace: Trace) {
    return trace.frames.map(frame => frame.label).filter(label => !/^(Open|Expect) /.test(label));
}

function targetsOf(steps: readonly Step[], kind: Step["kind"]) {
    return new Set(steps.flatMap(step => step.kind == kind && "target" in step ? [step.target.options?.name ?? step.target.value] : []));
}

function serve(request: Request) {
    return new Response(new URL(request.url).pathname == "/keys" ? keysPage : page, { headers: { "content-type": "text/html" } });
}

/** Only answers events that come from a real mouse or keyboard. */
let page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">
    <ul role="listbox" aria-label="Shopping"><li role="option">Limes</li><li role="option">Mint</li></ul>
    <button>Archive</button> <span data-testid="note">Buy today</span>
    <div role="menu" hidden><p></p><button role="menuitem">Delete</button></div>
    <p id="result"></p><p id="clicks"></p>
    <script>
        let menu = document.querySelector("[role=menu]");
        let chosen;
        oncontextmenu = event => {
            event.preventDefault();
            chosen = event.isTrusted && event.target.textContent;
            menu.hidden = false;
            menu.firstChild.textContent = "Menu for " + chosen;
        };
        onclick = event => {
            if (event.target.role == "menuitem")
                document.querySelector("#result").textContent = "Deleted " + chosen;
            menu.hidden = true;
        };
        let clicks = [];
        for (let type of ["click", "dblclick"])
            addEventListener(type, event => {
                clicks.push(type + " " + event.detail);
                document.querySelector("#clicks").textContent = clicks.join(", ");
            });
    </script>`;

/** Shows everything that happened, with the keys that the page saw held each time. */
let keysPage = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">
    <label>Note <textarea></textarea></label> <button>Archive</button> <p data-testid="keys"><span></span></p>
    <script>
        let events = [];
        for (let type of ["keydown", "click", "dblclick", "contextmenu"])
            addEventListener(type, event => {
                if (type == "contextmenu")
                    event.preventDefault();

                let held = ["Control", "Alt", "Shift", "Meta"].filter(key => event.getModifierState(key));
                events.push([...new Set([...held, event.key ?? type])].join("+"));
                document.querySelector("span").textContent = events.join(" ");
            });
    </script>`;
