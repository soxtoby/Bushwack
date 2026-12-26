import * as fc from "fast-check";
import { after, browser, button, click, disabled, eventually, expectVisible, field, fill, htmlReport, rule, type Rule, role, text, type Trace, visible, when } from "bushwack";
import { webview } from "bushwack/bun";
import { childFareBug, groups, sharedRules } from "./fares.js";
import { serveFerry } from "./server.js";

export let server = serveFerry();
export let report = htmlReport(".output/ferry.html", "Ferry booking");

let book = button("Book ferry");
let passenger = field("Lead passenger");
let progress = visible(role("progressbar", { name: "Booking" }));
let confirmed = text("Booking confirmed");

let bookingRules = [
    rule("Booking shows progress", after(click(book), eventually(progress).within(500))),
    rule("Booking is disabled while in progress", when(progress, disabled(book))),
    rule("Booking is confirmed within two seconds", after(click(book), eventually(visible(confirmed)).within(2000)))
];

export function familyBooking() {
    let ui = ferry("Family booking", { rules: bookingRules });

    return ui.run([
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
}

export function passengerGroups() {
    let ui = ferry("Passenger fares");

    return ui.run(groups(), { runs: 5, seed: 7 });
}

export function exploreDepartures() {
    let ui = ferry("Explore departures");

    return ui.explore({
        setup: [click(button("2:00 pm"))],
        inputs: [[passenger, fc.constantFrom("Sam Lee", "Jo Chen")]],
        exclude: [book],
        runs: 2, steps: 10, seed: 42
    });
}

export function checkChildFares() {
    return ferry("Child fare overcharge", { query: childFareBug }).run(groups(), { seed: 13 });
}

export function replayBug(trace: Trace) {
    return ferry("Replay with bug", { query: childFareBug }).replay(trace);
}

export function replayFix(trace: Trace) {
    return ferry("Replay after fix").replay(trace);
}

function ferry(name: string, { query = "", rules = [] }: { query?: string; rules?: readonly Rule[] } = {}) {
    return browser({
        driver: webview(),
        url: server.url.href + query,
        rules: [...sharedRules, ...rules],
        report: report.scenario(name),
        capture: "always"
    });
}
