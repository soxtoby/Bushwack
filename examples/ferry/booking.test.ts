import { afterAll, expect, test } from "bun:test";
import * as fc from "fast-check";
import { after, browser, button, click, disabled, eventually, expectVisible, Failure, field, fill, property, type Property, role, text, visible, when } from "bushwack";
import { webview } from "bushwack/bun";
import { checkChildFares, childFareBug, correctFare, groups, sharedProperties } from "./fares.js";
import { serveFerry } from "./server.js";

let server = serveFerry();
afterAll(() => server.stop(true));

let book = button("Book ferry");
let passenger = field("Lead passenger");
let progress = visible(role("progressbar", { name: "Booking" }));
let confirmed = text("Booking confirmed");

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
    let failure = await checkChildFares(server.url).catch((error: unknown) => error);
    if (!(failure instanceof Failure))
        throw new Error("The child fare bug went undetected");

    expect(failure.message).toContain(correctFare.name);
    expect(failure.trace.violation).toEqual({
        property: correctFare.name,
        detail: "Expected $18 for 1 adult and 1 child. The ticket shows $24."
    });
    expect(failure.result.runs[0]!.steps.length).toBeGreaterThan(failure.trace.steps.length);
    expect(failure.trace.steps).toEqual([click(button("Add child"))]);
    await expect(ferry("replay-bug", { query: childFareBug }).replay(failure.trace)).rejects.toThrow(correctFare.name);
    await ferry("replay-fixed").replay(failure.trace);
}, 30000);

function ferry(report: string, { query = "", properties = [] }: { query?: string; properties?: readonly Property[] } = {}) {
    return browser({
        driver: webview(),
        url: server.url.href + query,
        properties: [...sharedProperties, ...properties],
        report: ".output/ferry/" + report + ".html"
    });
}
