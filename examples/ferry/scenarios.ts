import * as fc from "fast-check";
import { after, browser, button, click, type Config, disabled, eventually, expectVisible, field, fill, htmlReport, rule, type Rule, role, text, type Trace, visible, when } from "bushwhack";
import { webview } from "bushwhack/bun";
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

export function ferryScenarios(capture?: Config["capture"]) {
    let ferry = (name: string, { query = "", rules = [] }: { query?: string; rules?: readonly Rule[] } = {}) => browser({
        driver: webview(),
        url: server.url.href + query,
        rules: [...sharedRules, ...rules],
        report: report.scenario(name),
        capture
    });

    return {
        familyBooking: () => ferry("Family booking", { rules: bookingRules }).run([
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
        ]),
        passengerGroups: () => ferry("Passenger fares").run(groups(), { runs: 5, seed: 7 }),
        exploreDepartures: () => ferry("Explore departures").explore({
            setup: [click(button("2:00 pm"))],
            inputs: [[passenger, fc.constantFrom("Sam Lee", "Jo Chen")]],
            exclude: [book],
            runs: 2, steps: 10, seed: 42
        }),
        checkChildFares: () => ferry("Child fare overcharge", { query: childFareBug }).run(groups(), { seed: 13 }),
        replayBug: (trace: Trace) => ferry("Replay with bug", { query: childFareBug }).replay(trace),
        replayFix: (trace: Trace) => ferry("Replay after fix").replay(trace)
    };
}
