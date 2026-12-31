import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { always, back, browser, button, click, expectVisible, noPageErrors, reload, rule, text } from "bushwhack";
import { webview } from "bushwhack/bun";

let requests: string[] = [];
let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();

beforeEach(() => {
    requests = [];
});
afterAll(() => server.stop(true));

describe("beforeLoad", () => {
    test("runs before the page's own scripts in every document", async () => {
        let sut = browser({ driver, url, beforeLoad: { run: theme => Object.assign(window, { chosenTheme: theme }), argument: "dark" } });

        await sut.run([expectVisible(text("Theme dark")), reload(), expectVisible(text("Theme dark"))]);
    });

    test("does not carry over to a run without it", async () => {
        let themed = browser({ driver, url, beforeLoad: () => Object.assign(window, { chosenTheme: "dark" }) });
        let sut = browser({ driver, url });

        await themed.run([expectVisible(text("Theme dark"))]);
        await sut.run([expectVisible(text("Theme none"))]);
    });

    test("fails the run if it throws", async () => {
        let sut = browser({ driver, url, beforeLoad: () => { throw new Error("No theme"); } });

        await expect(sut.run([])).rejects.toThrow(/beforeLoad script failed: Error: No theme/);
    });

    test("applies to every exploratory walk, in tabs that run at once", async () => {
        let staysDark = rule("Stays dark", always(state => !state.text.includes("Theme none")));
        let sut = browser({ driver, url, rules: [staysDark, noPageErrors], beforeLoad: () => Object.assign(window, { chosenTheme: "dark" }) });

        let result = await sut.explore({ steps: 4, runs: 3, concurrency: 2, reloads: true, seed: 1 });

        expect(result.runs.map(run => run.steps.length)).toEqual([4, 4, 4]);
    }, 15000);
});

describe("seed", () => {
    test("stores data before the app opens, without the server seeing it", async () => {
        let sut = browser({ driver, url, seed: { run: storeDrinks, argument: ["Daiquiri", "Paloma"] } });

        await sut.run([expectVisible(text("Stored Daiquiri, Paloma"))]);

        expect(requests).toEqual(["/"]);
    });

    test("runs once, so a reload keeps what the app has changed since", async () => {
        let sut = browser({ driver, url, seed: { run: storeDrinks, argument: ["Daiquiri"] } });

        await sut.run([expectVisible(text("Stored Daiquiri")), click(button("Clear")), expectVisible(text("Stored nothing")), reload(), expectVisible(text("Stored nothing"))]);
    });

    test("starts every exploratory walk from the same data", async () => {
        let startsSeeded = rule("Starts seeded", always((state, steps) => steps.length > 0 || !state.text.includes("Stored nothing")));
        let sut = browser({ driver, url, rules: [startsSeeded], seed: { run: storeDrinks, argument: ["Daiquiri"] } });

        let result = await sut.explore({ steps: 2, runs: 3, seed: 1 });

        expect(result.runs.every(run => run.steps.some(step => step.kind == "click"))).toBe(true);
    });

    test("leaves nothing for the next run", async () => {
        let seeded = browser({ driver, url, seed: { run: storeDrinks, argument: ["Daiquiri"] } });
        let sut = browser({ driver, url });

        await seeded.run([expectVisible(text("Stored Daiquiri"))]);
        await sut.run([expectVisible(text("Stored nothing"))]);
    });

    test("is not a page to go back to", async () => {
        let sut = browser({ driver, url, seed: { run: storeDrinks, argument: ["Daiquiri"] } });

        await expect(sut.run([back()])).rejects.toThrow("no earlier page");
    });

    test("fails the run if it throws", async () => {
        let sut = browser({ driver, url, seed: async () => { throw new Error("No drinks"); } });

        await expect(sut.run([])).rejects.toThrow(/Could not seed the page: .*No drinks/);
    });

    test("fails the run if it never finishes", async () => {
        let sut = browser({ driver, url, timeoutMs: 200, seed: () => new Promise(() => {}) });

        await expect(sut.run([])).rejects.toThrow(/Could not seed the page: .*did not finish/);
    });
});

async function storeDrinks(drinks: string[]) {
    let database = await new Promise<IDBDatabase>((resolve, reject) => {
        let opening = indexedDB.open("bar", 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore("drinks");
        opening.onsuccess = () => resolve(opening.result);
        opening.onerror = () => reject(opening.error);
    });
    await new Promise<void>(resolve => {
        let writing = database.transaction("drinks", "readwrite");
        writing.objectStore("drinks").put(drinks, "all");
        writing.oncomplete = () => resolve();
    });
    database.close();
}

function serve(request: Request) {
    requests.push(new URL(request.url).pathname);
    return new Response(`
        <!doctype html>
        <link rel="icon" href="data:,">
        <p id="theme"></p><p id="drinks"></p>
        <button>Clear</button>
        <script>
            document.querySelector("#theme").textContent = "Theme " + (window.chosenTheme ?? "none");
            let show = drinks => document.querySelector("#drinks").textContent = "Stored " + (drinks?.join(", ") || "nothing");
            let opening = indexedDB.open("bar", 1);
            opening.onupgradeneeded = () => opening.result.createObjectStore("drinks");
            opening.onsuccess = () => {
                let store = mode => opening.result.transaction("drinks", mode).objectStore("drinks");
                let reading = store("readonly").get("all");
                reading.onsuccess = () => show(reading.result);
                document.querySelector("button").onclick = () => store("readwrite").put([], "all").onsuccess = () => show();
            };
        </script>`, { headers: { "content-type": "text/html" } });
}
