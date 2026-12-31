import { afterAll, describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { always, browser, button, click, expectPage, expectState, expectVisible, field, fill, hasValue, reload, rule, text, type Verdict } from "bushwhack";
import { webview } from "bushwhack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let sut = browser({ driver: webview(), url: server.url.href, timeoutMs: 1000 });
let title = field("Title");

afterAll(() => server.stop(true));

describe("expectPage", () => {
    test("waits until a draft is stored that a reload has to keep", async () => {
        await sut.run([
            fill(title, "Daiquiri"), expectPage("the draft to be stored", draftIs, "Daiquiri"),
            reload(), expectState(hasValue(title, "Daiquiri"))
        ]);
    });

    test("explains what was wrong when time runs out", async () => {
        let result = sut.run([fill(title, "Daiquiri"), expectPage("the draft to be stored", draftIs, "Paloma")]);

        await expect(result).rejects.toThrow("Expected the draft to be stored: Found Daiquiri");
    });

    test("reports an error that the check throws", async () => {
        let result = sut.run([expectPage("the draft to be stored", () => server.port == 1)]);

        await expect(result).rejects.toThrow(/Expected the draft to be stored: .*server is not defined/);
    });

    test("gives up on a check that never finishes", async () => {
        let result = sut.run([expectPage("an answer", () => new Promise<boolean>(() => {}))]);

        await expect(result).rejects.toThrow("Expected an answer: The check did not finish");
        await sut.run([click(button("Clear"))]);
    });

    test("does not trust a check that already holds until the page is quiet", async () => {
        await sut.run([click(button("Flash")), expectPage("the flash to be over", () => document.body.dataset.flash == null), click(button("Report")), expectVisible(text("Flashed"))]);
    });

    test("shrinks and replays from the failure's own steps", async () => {
        let noPaloma = browser({ driver: webview(), url: server.url.href, rules: [rule("No Paloma", always(state => !state.text.includes("Stored Paloma")))] });
        let scenario = fc.constantFrom("Daiquiri", "Paloma").map(value => [
            click(button("Clear")), fill(title, value), expectPage("the draft to be stored", draftIs, value), click(button("Show"))
        ]);

        let failure = await capture(noPaloma.run(scenario, { seed: 1 }));
        let replayLine = failure.message.split("\n").at(-1)!;
        let steps = JSON.parse(replayLine.slice("Replay with await ui.replay(".length, -");".length));

        expect(failure.trace.frames.map(frame => frame.label)).toContain("Expect the draft to be stored");
        expect(steps[2]).toEqual({ kind: "expectPage", description: "the draft to be stored", check: draftIs.toString(), argument: "Paloma" });
        await expect(noPaloma.replay(steps)).rejects.toThrow("No Paloma");
    }, 30000);
});

async function draftIs(expected: string): Promise<Verdict> {
    let database = await new Promise<IDBDatabase>((resolve, reject) => {
        let opening = indexedDB.open("app");
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
    });
    let stored = await new Promise<string | undefined>(resolve => {
        let reading = database.transaction("drafts").objectStore("drafts").get("title");
        reading.onsuccess = () => resolve(reading.result);
    });
    database.close();
    return stored == expected || { failure: "Found " + stored };
}

function serve() {
    return new Response(`
        <!doctype html>
        <link rel="icon" href="data:,">
        <label>Title<input autocomplete="off"></label>
        <button onclick="store('')">Clear</button>
        <button onclick="output.textContent = 'Stored ' + stored">Show</button>
        <button onclick="flash()">Flash</button>
        <button onclick="output.textContent = flashed ? 'Flashed' : 'Too early'">Report</button>
        <p></p>
        <script>
            let input = document.querySelector("input");
            let output = document.querySelector("p");
            let stored;
            let flashed = false;
            let database = new Promise(resolve => {
                let opening = indexedDB.open("app", 1);
                opening.onupgradeneeded = () => opening.result.createObjectStore("drafts");
                opening.onsuccess = () => resolve(opening.result);
            });
            database.then(db => {
                let reading = db.transaction("drafts").objectStore("drafts").get("title");
                reading.onsuccess = () => input.value ||= reading.result ?? "";
            });
            input.oninput = () => setTimeout(store, 150, input.value);
            async function store(title) {
                let writing = (await database).transaction("drafts", "readwrite");
                writing.objectStore("drafts").put(title, "title");
                writing.oncomplete = () => stored = title;
            }
            function flash() {
                setTimeout(() => document.body.dataset.flash = "on", 20);
                setTimeout(() => {
                    delete document.body.dataset.flash;
                    flashed = true;
                }, 200);
            }
        </script>`, { headers: { "content-type": "text/html" } });
}
