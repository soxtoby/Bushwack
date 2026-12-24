import { afterAll, expect, test } from "bun:test";
import * as fc from "fast-check";
import { after, always, browser, button, click, disabled, eventually, expectVisible, Failure, field, fill, noConsoleErrors, noFailedRequests, noPageErrors, property, type Property, role, text, visible, when } from "bushwack";
import { webview } from "bushwack/bun";
import { serveFerry } from "./server.js";

let server = serveFerry();
afterAll(() => server.stop(true));

let book = button("Book ferry");
let passenger = field("Lead passenger");
let progress = visible(role("progressbar", { name: "Booking" }));
let confirmed = text("Booking confirmed");

let correctFare = property("Total matches passenger fares", always(state => {
    let party = state.text.match(/(\d+) adults?, (\d+) child/);
    let total = state.text.match(/Total\s+\$(\d+)/);
    return !!party && !!total && Number(total[1]) == Number(party[1]) * 12 + Number(party[2]) * 6;
}));

let sharedProperties = [noConsoleErrors, noFailedRequests, noPageErrors, correctFare];
let bookingProperties = [
    property("Booking shows progress", after(click(book), eventually(progress).within(500))),
    property("Booking is disabled while in progress", when(progress, disabled(book))),
    property("Booking is confirmed within two seconds", after(click(book), eventually(visible(confirmed)).within(2000)))
];

test("Book a family trip and start a fresh booking", async () => {
    let ui = ferry("booking", { properties: bookingProperties });

    let result = await ui.run([
        click(button("11:30 am")),
        click(button("Add adult")),
        click(button("Add child")),
        expectVisible(text("$30")),
        fill(passenger, "Sam Lee"),
        click(book),
        expectVisible(confirmed),
        expectVisible(text("11:30 am · 2 adults, 1 child")),
        click(button("Book another trip")),
        expectVisible(text("9:00 am · 1 adult, 0 children")),
        expectVisible(text("$12"))
    ]);

    expect(result.runs[0]!.untriggered).toEqual([]);
}, 15000);

test("Calculate the fare for generated passenger groups", async () => {
    let ui = ferry("groups");

    await ui.run(groups(), { runs: 5, seed: 7 });
}, 30000);

test("Explore departure and passenger changes before booking", async () => {
    let ui = ferry("explore");

    let result = await ui.explore({
        setup: [click(button("2:00 pm"))],
        inputs: [[passenger, fc.constantFrom("Sam Lee", "Jo Chen")]],
        exclude: [book],
        runs: 2, steps: 10, seed: 42
    });

    for (let trace of result.runs)
        expect(trace.steps.length).toBeGreaterThan(1);
}, 30000);

test("Shrink a child overcharge and replay it against both versions", async () => {
    let bug = { query: "?bug=child-fare" };
    let broken = ferry("overcharge", bug);
    let failure = await broken.run(groups(), { seed: 7 }).catch((error: unknown) => error);
    if (!(failure instanceof Failure))
        throw new Error("The child fare bug went undetected");

    expect(failure.message).toContain(correctFare.name);
    expect(failure.result.runs[0]!.steps.length).toBeGreaterThan(failure.trace.steps.length);
    expect(failure.trace.steps).toEqual([click(button("Add child"))]);
    await expect(ferry("replay-bug", bug).replay(failure.trace)).rejects.toThrow(correctFare.name);
    await ferry("replay-fixed").replay(failure.trace);
}, 30000);

function groups() {
    return fc.record({
        adults: fc.integer({ min: 1, max: 4 }),
        children: fc.integer({ min: 0, max: 4 })
    }).map(({ adults, children }) => [
        ...Array.from({ length: adults - 1 }, () => click(button("Add adult"))),
        ...Array.from({ length: children }, () => click(button("Add child"))),
        expectVisible(text("$" + (12 * adults + 6 * children)))
    ]);
}

function ferry(report: string, { query = "", properties = [] }: { query?: string; properties?: readonly Property[] } = {}) {
    return browser({
        driver: webview(),
        url: server.url.href + query,
        properties: [...sharedProperties, ...properties],
        report: ".output/ferry/" + report + ".html"
    });
}
