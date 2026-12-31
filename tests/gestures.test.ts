import { afterAll, describe, expect, test } from "bun:test";
import {
    after, always, browser, button, click, doubleClick, eventually, type Exploration, expectVisible, noPageErrors, rightClick, role, rule, type Step, testId, text, visible
} from "bushwack";
import { webview } from "bushwack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let phone = webview({ screen: { width: 390, height: 844, touch: true } });
let limes = role("option", { name: "Limes" });
let mint = role("option", { name: "Mint" });
let archive = button("Archive");
let menuItem = (name: string) => role("menuitem", { name });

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

function targetsOf(steps: readonly Step[], kind: Step["kind"]) {
    return new Set(steps.flatMap(step => step.kind == kind && "target" in step ? [step.target.options?.name ?? step.target.value] : []));
}

function serve() {
    return new Response(page, { headers: { "content-type": "text/html" } });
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
