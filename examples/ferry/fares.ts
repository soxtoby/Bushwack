import * as fc from "fast-check";
import { always, browser, button, click, expectVisible, noConsoleErrors, noFailedRequests, noPageErrors, property, text } from "bushwack";
import { webview } from "bushwack/bun";

export let report = ".output/ferry/overcharge.html";
export let childFareBug = "?bug=child-fare";

export let correctFare = property("Total matches passenger fares", always(state => {
    let party = state.text.match(/(\d+) adults?, (\d+) child(?:ren)?/);
    let total = state.text.match(/Total\s+\$(\d+)/);
    if (!party || !total)
        return { failure: "The ticket is missing its passenger counts or total." };

    let expected = Number(party[1]) * 12 + Number(party[2]) * 6;
    let actual = Number(total[1]);
    return actual == expected || { failure: `Expected $${expected} for ${party[0].replace(", ", " and ")}. The ticket shows $${actual}.` };
}));

export let sharedProperties = [noConsoleErrors, noFailedRequests, noPageErrors, correctFare];

export function groups() {
    return fc.record({
        adults: fc.integer({ min: 1, max: 4 }),
        children: fc.integer({ min: 0, max: 4 })
    }).map(({ adults, children }) => [
        ...Array.from({ length: adults - 1 }, () => click(button("Add adult"))),
        ...Array.from({ length: children }, () => click(button("Add child"))),
        expectVisible(text("$" + (12 * adults + 6 * children)))
    ]);
}

export function checkChildFares(url: URL) {
    let ui = browser({
        driver: webview(),
        url: url.href + childFareBug,
        properties: sharedProperties,
        report
    });

    return ui.run(groups(), { seed: 13 });
}
