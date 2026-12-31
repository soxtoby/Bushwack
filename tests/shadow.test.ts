import { afterAll, describe, expect, test } from "bun:test";
import {
    always, browser, button, click, disabled, drag, enabled, type Exploration, expectState, expectVisible, field, fill, hasValue, hidden, holding,
    noPageErrors, nth, press, rightClick, role, rule, select, settled, testId, text, visible, within
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let sut = browser({ driver, url, rules: [noPageErrors] });
let line = (content: string) => within(testId("diff"), text(content));

afterAll(() => server.stop(true));

describe("locators", () => {
    test("find elements in shadow roots, including nested ones", async () => {
        await sut.run([
            expectVisible(role("heading", { name: "Review" })), expectVisible(text("let price = 5;")), expectVisible(field("Reply")), expectVisible(testId("gutter")),
            click(button("Expand")), expectVisible(text("Expanded"))
        ]);
    });

    test("find a match on either side of a boundary from their scope", async () => {
        let page = role("region", { name: "Changes" });
        let rows = role("group", { name: "Lines" });

        await sut.run([
            expectVisible(within(page, button("Expand"))), expectVisible(within(rows, button("Expand"))),
            expectVisible(within(rows, button("Resolve"))), expectVisible(within(within(page, rows), within(testId("note"), button("Resolve")))),
            expectState(hidden(within(testId("note"), button("Expand")))), expectState(hidden(within(rows, button("Outside"))))
        ]);
    });

    test("count matches in the order that they are shown", async () => {
        await sut.run([
            click(nth(testId("mark"), 0)), expectVisible(text("Marked before")), click(nth(testId("mark"), 1)), expectVisible(text("Marked first line")),
            click(nth(testId("mark"), 2)), expectVisible(text("Marked note")), click(nth(testId("mark"), 3)), expectVisible(text("Marked last line")),
            click(nth(testId("mark"), 4)), expectVisible(text("Marked after"))
        ]);
    });

    test("name elements by what their shadow roots and slots show", async () => {
        await sut.run([
            click(button("Save draft")), expectVisible(text("Clicked save")),
            click(button("Send now")), expectVisible(text("Clicked send")),
            click(text("Loose text")), expectVisible(text("Clicked loose"))
        ]);
    });

    test("find labels by ID only in their own shadow root", async () => {
        await sut.run([fill(field("Width"), "4"), fill(field("Height"), "3"), expectState(hasValue(field("Width"), "4")), expectState(hasValue(field("Height"), "3"))]);
    });

    test("leave out what is not shown", async () => {
        await sut.run([expectState(hidden(text("Unused fallback"))), expectState(hidden(button("Hidden copy"))), expectState(hidden(text("Never slotted")))]);
    });
});

describe("actions", () => {
    test("fill, press, select and right-click inside shadow roots", async () => {
        let reply = field("Reply");

        await sut.run([
            fill(reply, "Looks good"), expectState(hasValue(reply, "Looks good")), holding("Control", press(reply, "Enter")), expectVisible(text("Sent Looks good")),
            select(field("Side"), "right"), expectVisible(text("Side right")),
            rightClick(line("let price = 5;")), expectVisible(text("Menu for let price = 5;"))
        ]);
    });

    test("wait for something in a shadow root to stop moving and be uncovered", async () => {
        await sut.run([click(button("Slide")), click(button("Moved")), expectVisible(text("Clicked moved"))]);
    });

    test("drag between shadow roots", async () => {
        await sut.run([drag(text("Card"), text("Bin")), expectVisible(text("Dropped Card in Bin"))]);
    });
});

describe("conditions and text", () => {
    test("follow changes that only happen in a shadow root", async () => {
        let approve = button("Approve");
        let agree = role("checkbox", { name: "Agree" });

        await sut.run([
            expectState(disabled(approve)), click(agree), expectState(enabled(approve)),
            click(button("Later")), expectVisible(text("Arrived later"))
        ]);
    });

    test("treat something in a shadow root as disabled along with its host", async () => {
        await sut.run([expectState(disabled(button("Inert"))), click(button("Wake")), expectState(enabled(button("Inert")))]);
    });

    test("follow roots that are attached late, leave the page and come back", async () => {
        await sut.run([
            click(button("Attach")), expectVisible(text("Attached late")),
            click(button("Detach")), expectState(hidden(text("Attached late"))),
            click(button("Return")), expectVisible(text("Attached late")), click(button("Attached button")), expectVisible(text("Clicked attached"))
        ]);
    });

    test("see shadow roots that are part of the page's HTML", async () => {
        let declared = browser({ driver, url: url + "declared" });

        await declared.run([click(button("In the page")), expectVisible(text("Clicked"))]);
    });

    test("put the text of a shadow root where it is shown", async () => {
        let text = "";
        let sut = browser({ driver, url: url + "total", rules: [rule("Total matches", always(state => {
            text = state.text;
            let [, count, price, total] = /(\d+) tickets at \$(\d+)\s+Total: \$(\d+) today/.exec(text) ?? [];
            return !total || Number(count) * Number(price) == Number(total);
        }))] });

        await sut.run([expectVisible(role("heading", { name: "Order" }))]);

        expect(text).toBe("Order\n2 tickets at $5\nTotal: $10 today\nPay first\n    indented\nthen\nTHANKS");
    });

    test("give the same text as the browser if the shadow roots are empty", async () => {
        let texts: [string, string][] = [];
        let plain = browser({ driver, url: url + "plain", rules: [rule("Records", settled(async (state, page) => {
            texts.push([state.text, await page.read(() => document.body.innerText)]);
            return true;
        }))] });

        await plain.run([click(button("Save it")), expectVisible(text("Saved"))]);

        expect(texts.length).toBeGreaterThan(0);
        for (let [found, expected] of texts)
            expect(found).toBe(expected);
    });
});

describe("exploration", () => {
    test("uses the controls in shadow roots", async () => {
        let steps = await explore({ steps: 45, exclude: [button("Wake")] });

        let targets = steps.flatMap(step => "target" in step ? [step.target.options?.name ?? step.target.value] : []);
        expect(targets).toEqual(expect.arrayContaining(["Expand", "Resolve", "Reply", "Side", "Save draft", "Outside"]));
        expect(targets).not.toContain("Hidden copy");
        expect(targets).not.toContain("Inert");
    }, 15000);

    test("drags and right-clicks things in shadow roots", async () => {
        let steps = await explore({ steps: 30, drags: true, rightClicks: testId("diff") });

        expect(steps).toContainEqual(expect.objectContaining({ kind: "drag", target: text("Card") }));
        expect(steps).toContainEqual(expect.objectContaining({ kind: "rightClick" }));
    }, 15000);

    test("reduces and replays a failure in a shadow root", async () => {
        let sut = browser({ driver, url, rules: [rule("Stays folded", always(({ text }) => !text.includes("Expanded")))] });

        let failure = await capture(sut.explore({ steps: 30, seed: 1 }));

        expect(failure.trace.steps).toEqual([click(button("Expand"))]);
        await expect(sut.replay(failure.trace)).rejects.toThrow("Stays folded");
    }, 30000);

    async function explore(options: Exploration) {
        let result = await sut.explore({ seed: 1, ...options });
        return result.runs[0]!.steps;
    }
});

function serve(request: Request) {
    let pages: Record<string, string> = { "/": reviewPage, "/declared": declaredPage, "/total": totalPage, "/plain": plainPage };
    return new Response('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">' + pages[new URL(request.url).pathname], {
        headers: { "content-type": "text/html" }
    });
}

/** Attaches a shadow root to every element with a template inside, from the outermost in. */
let attachRoots = `
    let attachRoots = scope => {
        for (let template of scope.querySelectorAll("template")) {
            let host = template.parentElement;
            let root = host.attachShadow({ mode: "open" });
            root.append(template.content);
            template.remove();
            attachRoots(root);
        }
    };`;

let reviewPage = `
    <h1>Review</h1> <button>Outside</button> <i data-testid="mark" data-name="before">◆</i>
    <section aria-label="Changes"><div data-testid="diff" id="diff">
        <template>
            <style>.row { white-space: pre }</style>
            <div role="group" aria-label="Lines">
                <div class="row"><b data-testid="gutter">1</b> <span>let price = 5;</span> <i data-testid="mark" data-name="first line">◆</i></div>
                <slot name="note">Unused fallback</slot>
                <div class="row">2 <i data-testid="mark" data-name="last line">◆</i></div>
                <span><template><button onclick="this.after('Expanded')">Expand</button></template></span>
            </div>
            <label>Reply <input onkeydown="if (event.ctrlKey && event.key == 'Enter') say('Sent ' + value)"></label>
            <label>Side <select onchange="say('Side ' + value)"><option>left<option>right</select></label>
        </template>
        <div slot="note" data-testid="note">Needs a test <i data-testid="mark" data-name="note">◆</i> <button>Resolve</button></div>
        <p>Never slotted</p>
    </div></section>
    <i data-testid="mark" data-name="after">◆</i>
    <div><span><template><button data-testid="save"><slot></slot></button></template>Save draft</span>
        <button data-testid="send"><span><template>Send <b><slot></slot></b></template>now</span></button>
        <span data-testid="loose"><template>Loose text</template></span></div>
    <div><template><span id="size">Width</span><input aria-labelledby="size"></template></div>
    <div><template><span id="size">Height</span><input aria-labelledby="size"></template></div>
    <div aria-hidden="true"><template><button>Hidden copy</button></template></div>
    <div><template><label><input type="checkbox" onchange="this.getRootNode().querySelector('#approve').disabled = !checked">Agree</label> <button id="approve" disabled>Approve</button>
        <button onclick="setTimeout(() => this.after('Arrived later'), 300)">Later</button></template></div>
    <div inert id="asleep"><template><button>Inert</button></template></div><button onclick="asleep.inert = false">Wake</button>
    <div><template><style>@keyframes slide { from { transform: translateX(400px) } }</style>
        <button onclick="this.nextElementSibling.hidden = false">Slide</button><button hidden data-testid="moved" style="animation: slide 300ms linear">Moved</button></template></div>
    <button onclick="(kept.shadowRoot ?? kept.attachShadow({ mode: 'open' })).innerHTML = '<p>Attached late</p><button data-testid=attached>Attached button</button>'">Attach</button>
    <button onclick="kept.remove()">Detach</button><button onclick="document.body.append(kept)">Return</button><div id="late"></div>
    <div><template><span id="card" style="touch-action: none">Card</span></template></div>
    <div><template><div id="bin" style="width: 90px; height: 60px; border: 1px solid">Bin</div></template></div>
    <p id="said"></p>
    <script>
        ${attachRoots}
        let say = message => said.textContent = message;
        let kept = late;
        attachRoots(document);
        let dragged;
        onpointerdown = event => dragged = event.composedPath()[0].id;
        onpointerup = event => dragged == "card" && event.composedPath()[0].id == "bin" && say("Dropped Card in Bin");
        onclick = event => {
            let { testid, name } = event.composedPath().find(element => element.dataset?.testid)?.dataset ?? {};
            if (testid)
                say(testid == "mark" ? "Marked " + name : "Clicked " + testid);
        };
        oncontextmenu = event => {
            event.preventDefault();
            say("Menu for " + event.composedPath()[0].textContent);
        };
    </script>`;

let declaredPage = `<div><template shadowrootmode="open"><button onclick="this.after('Clicked')">In the page</button></template></div>`;

let totalPage = `
    <h1>Order</h1>
    <p style="margin: 0; display: inline">2 tickets at <span><template>$<slot></slot></template>5</span></p>
    <div>Total: <span><template>$<b>10</b></template></span> today</div>
    <div><template><slot name="first"></slot><pre>    indented</pre><slot></slot></template> then <span slot="first">Pay first</span></div>
    <div style="text-transform: uppercase"><template><slot></slot></template>Thanks</div>
    <script>${attachRoots} attachRoots(document);</script>`;

let plainPage = `
    <h1>Title</h1><p>First  para <span> spaced </span> end</p><p>Second</p>
    <ul><li>One <b>two</b> three<li><a href="#">four</a></ul>
    <pre>  if (x)\n      y <b>  z</b>\n</pre>
    <table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><b>2</b> x</td></tr><tr><td>3</td><td>4</td></tr></tbody></table>
    <div style="display: flex"><i>a</i><i>b</i></div><section><div><p>deep <em>er</em></p></div> tail</section>
    <div style="white-space: pre-line">one   two\n  three <b>four</b></div>
    <details><summary>More</summary>closed</details><div hidden>no</div><div style="text-transform: capitalize">each word</div>
    <button onclick="this.after(' Saved')"> Save <b>it</b> </button>
    <script>for (let element of document.querySelectorAll("b,em,i,th,li,summary")) element.append(document.createElement("span")), element.lastChild.attachShadow({ mode: "open" });</script>`;
