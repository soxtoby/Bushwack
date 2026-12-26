# Bushwack

Test properties of a real browser UI across scripted examples, generated inputs and exploratory walks. One async API works in Bun and Node test runners.

## Try it locally

Use Bun 1.5 and Chrome or Chromium. Run `bun install` once. The Bun, Vitest and ferry suites run directly from TypeScript. The driver bundles the browser instrumentation in memory once per process.

On Windows, Bushwack disables `AutofillAiWalletPrivatePasses` and `AutofillAmbientAutofill` in test Chrome to avoid [a Chromium startup check that can lock Windows accounts](https://issues.chromium.org/issues/541310282). Bun takes launch flags from the first Chrome WebView in each process. Start Bushwack in a fresh process if another tool already created a WebView.

| Command | Purpose |
| --- | --- |
| `bun check` | Typecheck the library, tests and examples |
| `bun test tests/runner.test.ts` | Run the runner tests against a fake driver, without a browser |
| `bun run test` | Run all tests under Bun, including the browser tests, and inspect `.output/profile.html`, `.output/failure.html` and `.output/browser.html` |
| `bun run test:node` | Run Vitest under Node with a Bun worker |
| `bun test:example` | Find a deliberate child fare bug and print a link to the screenshot report. Exits with code 1 |
| `bun test:example:verify` | Run all four ferry tests, including replay against the fixed app |
| `bun run test:package` | Build and install a tarball in a temporary project, check its types and drive Chrome from Bun and Node |

To use a local build in another project, run `bun pm pack` here and install the resulting tarball as a dev dependency there. Install `fast-check@5` alongside it to author generators. The package is ESM. Node runners launch a Bun subprocess via PATH.

## Ferry booking example

Run `bun test:example`. **The failure is intentional.** The [demo](examples/ferry/demo.ts) starts its own server and [generates passenger groups](examples/ferry/fares.ts) until a ticket costs more than the advertised fares.

Open the terminal's **ferry report** link (`.output/ferry.html`). The report opens on **Reduced failure**. Compare **Open page** with **Click Add child** using the left and right arrow keys. The total jumps from $12 to $24. A child costs $6, so the ticket should cost $18.

Choose **Original failure** to see the larger booking. **Trial** buttons show the other attempts Bushwack made while reducing the failure. Select **Replay after fix** in the sidebar to check the corrected fare. The same file contains the family booking, five generated passenger groups, two exploratory walks and both replays.

Run `bun test:example:verify` for the [passing test suite](examples/ferry/booking.test.ts). It writes the same report. The two failed scenarios are intentional. The tests verify that Bushwack catches the bug and reproduces it on replay.

To try it by hand, run `bun run example` and open [Portside](http://127.0.0.1:3000) or [enable the bug](http://127.0.0.1:3000/?bug=child-fare). The local server stores nothing.

## Write a test

Use a disposable application and synthetic data. Exploration can submit forms and delete records. Supply a reset hook for server state. Run cases sharing a fixture sequentially.

Give a `Formula` a name with `property(name, formula)`. The resulting `Property` keeps that name in failures, traces and reports. Built-in checks already have names. Combine groups with array spread. `browser()` accepts `readonly Property[]` and rejects blank or duplicate names before opening a browser.

```ts
import { test } from "bun:test";
import * as fc from "fast-check";
import {
    after, browser, button, click, eventually, expectVisible, field, fill,
    noConsoleErrors, noFailedRequests, noPageErrors, property, role, text, visible
} from "bushwack";
import { webview } from "bushwack/bun";

let save = button("Save");
let diagnostics = [noConsoleErrors, noPageErrors, noFailedRequests];
let showsProgress = property("Saving shows progress",
    after(click(save), eventually(visible(role("progressbar"))).within(500))
);
let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000/profile",
    properties: [...diagnostics, showsProgress]
});

test("Save a profile", async () => {
    await ui.run([
        fill(field("First name"), "Ada"),
        click(save),
        expectVisible(text("Saved"))
    ]);
});

test("Try generated names", async () => {
    await ui.run(fc.string({ minLength: 1, maxLength: 30 }).map(value => [
        fill(field("First name"), value),
        click(save)
    ]), { runs: 10 });
}, 30000);

test("Explore editing", async () => {
    await ui.explore({
        setup: [click(button("Edit"))],
        inputs: [[field("Email"), fc.emailAddress()]],
        exclude: [button("Delete account")],
        steps: 12, runs: 3, seed: 42
    });
}, 60000);
```

`reset(steps)` receives the scenario about to run, so a fixture can prepare data the steps mention. An exploratory walk passes only its setup steps, because the rest are chosen as it goes. Do not rely on `reset` to prepare values that exploration generates. Set `resolve(action)` to swap in a value that only exists at run time, such as a one-time code. The browser receives the resolved action. Traces, reports and `after` rules keep the scripted one, so a replay resolves a fresh value.

```ts
let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000/sign-in",
    reset: steps => server.restore(steps),
    resolve: action => action.kind == "fill" && action.value == "current code" ? { ...action, value: server.currentCode() } : action
});
```

Use the runner's own `test` function. Adjust its timeout to cover browser startup, all cases, shrinking and, with a report, one replay of the failing steps. A test that times out during the replay loses its failure message. Every attempt calls the optional `reset()` hook and opens the page afresh, with cookies, origin storage, session storage, `window.name` and tab history cleared. Runs that follow each other share a browser tab, because opening a new one is slow. The tab moves to a blank page as soon as a run ends, and is replaced if it does not leave within a second. An idle tab closes after half a second. Overlapping sessions use separate Chrome processes to isolate cookies and storage. Limit test concurrency to fit the available memory and CPU. The Chrome driver requests same-origin network restrictions through CDP. Use isolated test environments even with exclusions enabled.

## What gets checked

- Use `button`, `link`, `dialog`, `field` (label), `text`, `testId`, `role("tab", { name: "Profile", selected: true })` and `within(scope, target)`. DOM Testing Library resolves selectors afresh. Actions require a unique visible target.
- Use `click`, `fill`, `press(target, "Enter")`, `select(target, value)` and `expectState(condition)`. Select changes the DOM value and dispatches input and change events.
- Conditions include `visible`, `hidden`, `enabled` and `disabled`. For inputs and textareas, `readOnly(target)` and `editable(target)` check whether `fill` would be accepted. `hasValue(target, value)` compares the current value of an input, textarea or select and needs a single visible match. In a property, the value can be a function called at each check, such as `hasValue(field("Email"), () => server.submittedEmail())`. Steps need a string so they can be replayed. Field values are only read for targets named in `hasValue`.
- Properties also accept synchronous predicates such as `always(state => state.url.startsWith(origin))`. State exposes URL, body text and observation time in milliseconds. A predicate's second argument lists the steps started so far, for checks that depend on generated input.
- `always(p)` and `never(p)` check every sampled state. `when(p, q)` requires q in each sample where p holds. `when(p, requirement)` starts `next`, `eventually` or `until` each time p becomes true, such as `when(state => state.url.endsWith("/profile"), eventually(visible(text("Personal details"))).within(500))`. `after(action, requirement)` starts an independent check for every matching action. Matching uses the resolved element and, for input actions, the exact value.
- An `always` callback can return `{ failure: "Expected $18. The ticket shows $24." }` instead of `false` to explain the mismatch. The report highlights the failed step and check. The trace stores the check name and explanation in `violation.property` and `violation.detail`.
- `settled(check)` runs at each expectation, before each exploratory action and at the end of a run, whenever the page has changed since it last passed. A check that fails while the page is still changing runs again, and fails the run only once the page is quiet. The check can be async and receives the current state, a `page` and the steps so far. `page.read(callback, argument)` runs a standalone function in the page and returns its JSON result, such as `page.read(async path => (await fetch(path)).status, "/api/session")`. The function cannot capture local variables. Make one read at a time, not several in `Promise.all`. Return `false` or `{ failure }` to fail. A thrown error fails the property with its message. Settled checks cannot see states that come and go between those points, so add an expectation where one should run. Requests a check makes are real: they reach the server and count toward request rules and settling.
- `next(p)` checks the next observation (3 second deadline). `eventually(p).within(ms)` requires a matching observation by the deadline. `until(p, end).within(ms)` requires p at every observation before end and requires end by the deadline. Outstanding checks continue after the last action.
- Observation starts on the first read after navigation. DOM mutations and animation frames capture changes to text, URL and watched conditions. Each action also produces a post-action sample. States that appear and disappear between samples can be missed.
- Diagnostics are opt-in. They are judged at the same points as `settled` checks, so one can be reported a few steps after the action that caused it. The report lists it under the step that was in progress when it arrived. If a step fails first, a diagnostic still waiting is reported in place of that failure. `noFailedRequests` catches HTTP 400+ responses and non-canceled transport failures. Replace it with `requestsExcept(event => event.status == 401)` to allow expected responses. The callback's second argument is the current state, for errors the screen should explain: `requestsExcept((event, state) => event.status == 400 && state.text.includes("That code is incorrect"))`. Both have the same name. `noConsoleErrors` checks console.error and `noPageErrors` checks uncaught exceptions.

## Keep runs fast

Bushwack does not pause between steps. Each step finishes as soon as there is evidence that it is done.

- An action waits up to 3 seconds for a target that is visible, enabled, editable (for `fill`), not covered and not being moved by a CSS or Web Animations animation. It then acts and moves on. Endless animations are ignored.
- An expectation finishes the moment it holds, if it was false at some point since the last action. That proves the action's result arrived. Expectations after it, up to the next action, also finish at once.
- An expectation that already held proves nothing. Bushwack waits for 40 ms without changes or pending fetch/XHR instead. The same applies to a `hidden` target that was never shown. The report marks these steps **Waited**, and `waitedForQuiet` is set on their frames in the trace.
- A run ends with one quiet wait to catch late errors. An exploratory walk waits for one unchanged frame and pending requests before each action.

So expect something the action changes:

```ts
// The locked Email field was already visible, so this has to wait for quiet.
[click(button("Use a different email")), expectVisible(email)]

// This only becomes true once the switch has happened.
[click(button("Use a different email")), expectState(editable(email))]
```

Add an expectation between two actions if the second could also find its target on the previous screen. Set `timeoutMs` to change the 4 second limit on expectations and settling.

## Explore and replay

`await ui.explore()` tries up to 20 actions. It prefers untried controls for each URL and set of available controls. It skips ambiguous targets, disabled controls, file inputs, downloads and external links. It locates each control by its label, then its role and name, then its accessible name. Setup actions run before discovery and survive shrinking. Custom input generators apply to editable fields. Use a seed to repeat random choices. Page timing can still change the available actions.

## Reports

Share an `htmlReport` across tests and save it once in the test runner's teardown hook. Each call records a named scenario, including all attempts, checks and diagnostics. The first failed scenario opens automatically. Use **Replay steps** to copy the selected attempt or download its steps as JSON.

Screenshots follow the `capture` setting. It only applies when `report` is set.

| `capture` | Screenshots |
| --- | --- |
| `"failure"` (default) | None while a scenario passes. A failing attempt records the screen where it stopped. Bushwack then replays the final failing steps once and records every step |
| `"always"` | Every step of every attempt, including attempts made while reducing a failure |
| `"never"` | None, and no replay |

Before each picture, Bushwack waits up to 250 ms for changes, requests and animations to finish. A request that takes longer is pictured while it loads. The screen where an attempt failed is captured immediately. Runs without screenshots never wait for this.

The default keeps passing runs fast. In CI, upload the report file as a build artifact for failed builds. The report opens on **Replay with screenshots**. If the replay passes or fails differently, the report opens on the original failure instead and says the replay did not reproduce it. Such a failure may depend on timing.

```ts
import { afterAll } from "bun:test";
import { browser, htmlReport } from "bushwack";
import { webview } from "bushwack/bun";

let report = htmlReport(".output/account.html", "Account");
afterAll(() => report.save());

function account(name: string) {
    return browser({
        driver: webview(),
        url: "http://127.0.0.1:3000/profile",
        report: report.scenario(name)
    });
}
```

Use one collector per process and a distinct path for each collector. See the [ferry scenarios](examples/ferry/scenarios.ts) for a complete example. Reports and traces include raw inputs. Keep them private.

For a single run, set `report: ".output/profile.html"` on the browser config. Each call replaces the report. On failure, the last failing steps are also saved as `profile.html.json`.

```ts
import { readFile } from "node:fs/promises";

let steps = JSON.parse(await readFile(".output/profile.html.json", "utf8"));
await ui.replay(steps);
```

Successful calls return `{ seed, runs }`. Inspect each trace's `untriggered` list for rules that never fired. A thrown `Failure` includes `result` and `trace`. Its message ends with a one-line `await ui.replay([...]);` call holding the exact failing steps, so a failure can be reproduced from the test log alone. The message includes raw input values. Keep logs private. Use `regression(error.trace)` for a pasteable scripted example. Generated cases shrink through fast-check. Exploration removes concrete steps in reverse order while preserving the failure. Neither guarantees a globally minimal example.
