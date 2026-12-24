# Bushwack

Test properties of a real browser UI across scripted examples, generated inputs and exploratory walks. One async API works in Bun and Node test runners.

## Try it locally

Use Bun 1.5 and Chrome or Chromium. Run `bun install` once. The Bun, Vitest and ferry suites run directly from TypeScript. The driver bundles the browser instrumentation in memory once per process.

| Command | Purpose |
| --- | --- |
| `bun check` | Typecheck the library, tests and examples |
| `bun run test` | Run browser tests under Bun and inspect `.output/profile.html` and `.output/failure.html` |
| `bun run test:node` | Run Vitest under Node with a Bun worker |
| `bun run test:example` | Run the ferry tests |
| `bun run test:package` | Build and install a tarball in a temporary project, check its types and drive Chrome from Bun and Node |

To use a local build in another project, run `bun pm pack` here and install the resulting tarball as a dev dependency there. Install `fast-check@5` alongside it to author generators. The package is ESM. Node runners launch a Bun subprocess via PATH.

## Ferry booking example

Run `bun run example` and open [Portside](http://127.0.0.1:3000). Pick a departure, add passengers and book a simulated trip. The local server stores nothing.

Run `bun run test:example` from the repository root. The [tests](examples/ferry/booking.test.ts) start their own server on a free port. Open the reports in `.output/ferry/` to inspect each step.

| Report | What to look for |
| --- | --- |
| `booking.html` | A family booking, progress checks during submission, confirmation and reset |
| `groups.html` | Five generated passenger groups and their expected fares |
| `explore.html` | Two walks that start with a chosen departure and change the ticket without submitting |
| `overcharge.html` | Shrinking a fare error to a single click on **Add child** |
| `replay-bug.html` and `replay-fixed.html` | The same click fails on the buggy version and passes on the normal one |

The two red reports are intentional. [Enable the bug](http://127.0.0.1:3000/?bug=child-fare) and add one child. The total jumps from $12 to $24 instead of $18. The test passes only if Bushwack detects the overcharge and verifies the replay.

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

Use the runner's own `test` function. Adjust its timeout to cover browser startup, all cases and shrinking. Every attempt opens a WebView, clears cookies and origin storage and calls the optional `reset()` hook before navigation. The Chrome driver requests same-origin network restrictions through CDP. Use isolated test environments even with exclusions enabled.

## What gets checked

- Use `button`, `link`, `dialog`, `field` (label), `text`, `testId`, `role("tab", { name: "Profile", selected: true })` and `within(scope, target)`. DOM Testing Library resolves selectors afresh. Actions require a unique visible target.
- Use `click`, `fill`, `press(target, "Enter")`, `select(target, value)` and `expectState(condition)`. Select changes the DOM value and dispatches input and change events.
- Conditions include `visible`, `hidden`, `enabled` and `disabled`. Properties also accept synchronous predicates such as `always(state => state.url.startsWith(origin))`. State exposes URL, body text and observation time in milliseconds.
- `always(p)` and `never(p)` check every sampled state. `when(p, q)` requires q in each sample where p holds. `after(action, requirement)` starts an independent check for every matching action. Matching uses the resolved element and, for input actions, the exact value.
- `next(p)` checks the next observation (3 second deadline). `eventually(p).within(ms)` requires a matching observation by the deadline. `until(p, end).within(ms)` requires p at every observation before end and requires end by the deadline. Outstanding checks continue after the last action.
- Observation starts on the first read after navigation. DOM mutations and animation frames capture changes to text, URL and watched conditions. Each action also produces a post-action sample. States that appear and disappear between samples can be missed. A step normally advances after 40 ms without observed changes or pending fetch/XHR. Set `timeoutMs` to change the 4 second settling limit.
- Diagnostics are opt-in. `noFailedRequests` catches HTTP 400+ responses and non-canceled transport failures. Replace it with `requestsExcept(event => event.status == 401)` to allow expected responses. Both have the same name. `noConsoleErrors` checks console.error and `noPageErrors` checks uncaught exceptions.

## Explore and replay

`await ui.explore()` tries up to 20 actions. It prefers untried controls for each URL and set of available controls. It skips ambiguous targets, disabled controls, file inputs, downloads and external links. Setup actions run before discovery and survive shrinking. Custom input generators apply to editable fields. Use a seed to repeat random choices. Page timing can still change the available actions.

Set `report: ".output/profile.html"` on the browser config to save screenshots, steps, diagnostics and every attempt, including shrink attempts. Use a distinct path per test. Each call replaces its report. On failure, the last failing steps are saved alongside it as `profile.html.json`. Reports and traces include raw inputs. Keep them private.

```ts
import { readFile } from "node:fs/promises";

let steps = JSON.parse(await readFile(".output/profile.html.json", "utf8"));
await ui.replay(steps);
```

Successful calls return `{ seed, runs }`. Inspect each trace's `untriggered` list for rules that never fired. A thrown `Failure` includes `result` and `trace`. Use `regression(error.trace)` for a pasteable scripted example. Generated cases shrink through fast-check. Exploration removes concrete steps in reverse order while preserving the failure. Neither guarantees a globally minimal example.

## Other browsers

Implement the [Driver and Session interfaces](src/driver.ts). Each session owns navigation, condition sampling, locator matching, input, diagnostics and screenshots. The runner handles properties, generation, replay and reports. The included driver targets Chrome through Bun WebView. It operates on the main document only.
