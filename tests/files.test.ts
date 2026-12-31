import { afterAll, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import {
    after, always, browser, button, chooseFile, click, downloaded, eventually, expectDownload, expectVisible, field, file, type FileChoice, link, noPageErrors, type Result, rule, settled, text,
    type Verdict, visible
} from "bushwhack";
import { webview } from "bushwhack/bun";
import { capture } from "./capture.js";

let server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: serve });
let url = server.url.href;
let driver = webview();
let notes = file("notes.txt", "Two limes");
let backupName = /^bar-\d{4}-\d{2}-\d{2}\.json$/;

afterAll(() => server.stop(true));

describe("chooseFile", () => {
    let sut = browser({ driver, url, timeoutMs: 1000 });

    for (let [label, target] of [
        ["a file field", field("Notes")],
        ["a field hidden in its label", field("Photo")],
        ["the label of a hidden field", text("Photo")],
        ["a button that opens a hidden field", button("Attach")],
        ["a button that opens a field outside the page", button("Browse")]
    ] as const) {
        test("gives a file to " + label, async () => {
            await sut.run([chooseFile(target, notes), expectVisible(text("Got notes.txt (text/plain): Two limes"))]);
        });
    }

    test("reads a file from disk", async () => {
        // Every platform agrees on the type of a JSON file, unlike less common types.
        await sut.run([chooseFile(field("Notes"), "tsconfig.json"), expectVisible(text("Got tsconfig.json (application/json): " + (await readFile("tsconfig.json", "utf8")).replace(/\s+/g, " ").trim()))]);
    });

    test("keeps the bytes of binary contents", async () => {
        await sut.run([chooseFile(field("Notes"), file("dot.bin", new Uint8Array([0xc3, 0xa9]))), expectVisible(text("Got dot.bin (application/octet-stream): é"))]);
    });

    test("gives several files at once", async () => {
        await sut.run([chooseFile(button("Attach"), notes, file("more.txt", "Salt")), expectVisible(text("Got notes.txt (text/plain): Two limes, more.txt (text/plain): Salt"))]);
    });

    test("explains that a button opened no file chooser", async () => {
        await expect(sut.run([chooseFile(button("Clear"), notes)])).rejects.toThrow("No file chooser opened");
    });

    test("does not reach a field behind a dialog", async () => {
        await expect(sut.run([click(button("Cover")), expectVisible(text("Covered")), chooseFile(field("Notes"), notes)])).rejects.toThrow("No actionable match");
    });

    test("names a file that does not exist", async () => {
        await expect(sut.run([chooseFile(field("Notes"), "missing.txt")])).rejects.toThrow(/no such file.*missing.txt/);
    });

    test("triggers a rule about choosing that file", async () => {
        let accepted = rule("Accepts notes", after(chooseFile(field("Notes"), notes), eventually(visible(text("Got notes.txt (text/plain): Two limes"))).within(1000)));
        let watched = browser({ driver, url, rules: [accepted] });

        let result = await watched.run([chooseFile(field("Notes"), file("other.txt", "")), chooseFile(field("Notes"), notes)]);

        expect(result.runs[0]!.hits[accepted.name]).toBe(1);
    });

    test("replays from the failure's own steps", async () => {
        let failing = browser({ driver, url, rules: [rule("No limes", always(state => !state.text.includes("limes")))] });

        let failure = await capture(failing.run([chooseFile(field("Notes"), notes), expectVisible(text("Never"))]));

        expect(failure.message).toContain("\nChoose file for Notes\n");
        await expect(failing.replay(JSON.parse(JSON.stringify(failure.trace.steps)))).rejects.toThrow("No limes");
    });
});

describe("expectDownload", () => {
    // On a busy machine, Chrome can take seconds to finish a file after receiving all of it, so these need the full time.
    let sut = browser({ driver, url });

    test("waits for a file the page makes, and checks what is in it", async () => {
        let hasDrinks = async (backup: File, count: number): Promise<Verdict> => {
            let { drinks } = JSON.parse(await backup.text());
            return drinks.length == count || { failure: "Found " + drinks.length };
        };

        await sut.run([click(button("Export")), expectDownload(backupName, hasDrinks, 1)]);
        await expect(sut.run([click(button("Export")), expectDownload(backupName, hasDrinks, 2)])).rejects.toThrow(/Expected download .*: Found 1/);
    });

    test("accepts a file from the server", async () => {
        await sut.run([click(link("Report")), expectDownload("report.csv", async report => await report.text() == "a,b"), expectVisible(button("Export"))]);
    });

    test("needs another download each time", async () => {
        let exports = [click(button("Export")), expectDownload(backupName)];

        await sut.run([...exports, ...exports]);
        await expect(sut.run([...exports, expectDownload(backupName)])).rejects.toThrow("Expected download");
    });

    test("names what was downloaded instead", async () => {
        await expect(sut.run([click(link("Report")), expectDownload("backup.json")])).rejects.toThrow("Expected download backup.json, but got report.csv");
    });

    test("lets the file be chosen again", async () => {
        await sut.run([
            click(button("Export")), expectDownload(backupName), click(button("Clear")), expectVisible(text("No drinks")),
            chooseFile(field("Restore"), downloaded(backupName)), expectVisible(text("Drinks: Daiquiri"))
        ]);
    });

    test("does not see the downloads of an earlier run", async () => {
        await sut.run([click(link("Report")), expectDownload("report.csv")]);

        await expect(sut.run([chooseFile(field("Notes"), downloaded("report.csv"))])).rejects.toThrow("Nothing named report.csv has been downloaded");
    });
});

describe("exploration", () => {
    test("leaves files alone unless it is given some", async () => {
        let result = await browser({ driver, url }).explore({ steps: 25, seed: 1, exclude: [button("Cover")] });

        expect(result.runs[0]!.steps.filter(step => step.kind == "choose" || step.kind == "click" && step.target.options?.name == "Save as text")).toEqual([]);
    });

    test("chooses files in every place that asks for one", async () => {
        let sut = browser({ driver, url, rules: [noPageErrors] });

        let result = await sut.explore({ steps: 40, seed: 1, files: [notes, "bunfig.toml"], exclude: [field("Restore"), button("Cover")] });

        let chosen = result.runs[0]!.steps.flatMap(step => step.kind == "choose" ? [step] : []);
        expect(new Set(chosen.map(step => step.target.options?.name ?? step.target.value))).toEqual(new Set(["Notes", "Photo", "Attach", "Browse"]));
        expect(new Set(chosen.map(step => JSON.stringify(step.files)))).toEqual(new Set([JSON.stringify([notes]), '[{"path":"bunfig.toml"}]']));
    }, 15000);

    test("gives each field the kinds of file it accepts", async () => {
        let result = await browser({ driver, url: url + "kinds" }).explore({ steps: 80, seed: 1, files: [file("limes.PNG", "image"), file("bar.zip", "zip"), file("bar.json", "{}")] });

        expect(filesGiven(result)).toEqual({ Picture: ["limes.PNG"], Backup: ["bar.json", "bar.zip"], Scan: ["limes.PNG"], Anything: ["bar.json", "bar.zip", "limes.PNG"] });
    }, 15000);

    test("gives a target exactly its own files, and shares the rest", async () => {
        let files = [
            { files: [file("limes.png", "image")] },
            { target: field("Picture"), files: [notes] },
            { target: button("Scan"), files: [file("scan.pdf", "")] }
        ];

        let result = await browser({ driver, url: url + "kinds" }).explore({ steps: 30, seed: 1, files });

        expect(filesGiven(result)).toEqual({ Picture: ["notes.txt"], Scan: ["scan.pdf"], Anything: ["limes.png"] });
    }, 15000);

    test("rejects a mixture of files and targets", async () => {
        let files = [notes, { target: field("Picture"), files: [notes] }] as FileChoice[];

        await expect(browser({ driver, url }).explore({ files })).rejects.toThrow("not a mixture");
    });

    test("finds, reduces and replays a file that breaks the page", async () => {
        let sut = browser({ driver, url, rules: [noPageErrors] });

        let failure = await capture(sut.explore({ steps: 40, seed: 2, files: [notes], exclude: [button("Cover")] }));

        expect(failure.trace.steps).toEqual([chooseFile(field("Restore"), notes)]);
        await expect(sut.replay(failure.trace)).rejects.toThrow("No uncaught page errors");
    }, 30000);

    test("checks every download with a rule, and restores what it exported", async () => {
        let seen = new Set<string>();
        let exportsAreComplete = rule("Exports are complete", settled(async (_, page) => {
            for (let download of page.downloads) {
                seen.add(download.name);
                if (backupName.test(download.name) && !Array.isArray(JSON.parse(await readFile(download.path, "utf8")).drinks))
                    return { failure: download.name + " has no drinks" };
            }
            return true;
        }));
        let sut = browser({ driver, url, rules: [exportsAreComplete, noPageErrors] });

        let result = await sut.explore({ steps: 30, seed: 3, files: [downloaded(backupName)], downloads: true, exclude: [button("Cover")] });

        expect(seen).toContain("drinks.txt");
        expect(result.runs[0]!.steps.some(step => step.kind == "choose" && step.target.value == "Restore")).toBe(true);
    }, 15000);
});

/** Lists the names of the files that each field was given. */
function filesGiven({ runs }: Result) {
    let given: Record<string, string[]> = {};
    for (let step of runs[0]!.steps) {
        if (step.kind == "choose") {
            let names = step.files.flatMap(source => "name" in source ? [source.name] : []);
            let target = step.target.options?.name ?? step.target.value;
            given[target] = Array.from(new Set([...given[target] ?? [], ...names])).sort();
        }
    }
    return given;
}

function serve(request: Request) {
    if (new URL(request.url).pathname == "/kinds")
        return new Response(`
            <!doctype html>
            <link rel="icon" href="data:,">
            <label>Picture<input type="file" accept="image/*"></label>
            <label>Backup<input type="file" accept=".zip, application/json"></label>
            <label>Anything<input type="file"></label>
            <label>Sound<input type="file" accept="audio/*"></label>
            <button onclick="scan()">Scan</button>
            <script>
                function scan() {
                    let input = document.createElement("input");
                    input.type = "file";
                    input.accept = "image/png";
                    input.click();
                }
            </script>`, { headers: { "content-type": "text/html" } });

    if (new URL(request.url).pathname == "/report")
        return new Response("a,b", { headers: { "content-disposition": "attachment; filename=report.csv" } });

    return new Response(`
        <!doctype html>
        <meta charset="utf-8">
        <link rel="icon" href="data:,">
        <label>Notes<input type="file" onchange="show(this)"></label>
        <label>Photo<input type="file" hidden onchange="show(this)"></label>
        <label>Restore<input type="file" style="opacity: 0" onchange="restore(this)"></label>
        <button onclick="attachment.click()">Attach</button><div hidden><input id="attachment" type="file" multiple onchange="show(this)"></div>
        <button onclick="browse()">Browse</button>
        <button onclick="save()">Export</button>
        <button onclick="drinks = []; list()">Clear</button>
        <button onclick="cover.showModal()">Cover</button>
        <a href="/report">Report</a>
        <a href="data:," id="text" download="drinks.txt">Save as text</a>
        <p id="drinks"></p><p id="got"></p>
        <dialog id="cover" style="width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; border: 0">Covered</dialog>
        <script>
            let drinks = ["Daiquiri"];
            let list = () => document.querySelector("#drinks").textContent = drinks.length ? "Drinks: " + drinks.join(", ") : "No drinks";
            list();
            document.querySelector("#text").href = window.URL.createObjectURL(new Blob(["Daiquiri"]));
            async function show(input) {
                let shown = await Promise.all(Array.from(input.files, async file => file.name + " (" + file.type + "): " + (await file.text()).replace(/\\s+/g, " ").trim()));
                document.querySelector("#got").textContent = "Got " + shown.join(", ");
            }
            function browse() {
                let input = document.createElement("input");
                input.type = "file";
                input.onchange = () => show(input);
                input.click();
            }
            function save() {
                let link = document.createElement("a");
                link.download = "bar-" + new Date().toISOString().slice(0, 10) + ".json";
                link.href = window.URL.createObjectURL(new Blob([JSON.stringify({ drinks })]));
                link.click();
            }
            async function restore(input) {
                drinks = JSON.parse(await input.files[0].text()).drinks;
                list();
            }
        </script>`, { headers: { "content-type": "text/html" } });
}
