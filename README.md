# <img src="assets/bushwack-b.svg" width="40" height="40" align="top" alt=""> Bushwack

Bushwack finds UI bugs you didn't think to write a test for. You write rules that your app must always follow. Bushwack then uses your app in a real browser and tells you when a rule is broken. Bushwack can follow steps you script, try inputs it generates, or explore the app by itself.

A typical browser test follows one path with one set of data and checks the few things you remembered to assert. Bushwack adds three things:

- **Rules that are checked throughout.** "The total always matches the fares" is checked at every step of every test, not just where you wrote an assertion.
- **Many cases from one test.** Generate names, amounts and sequences of clicks instead of picking a few by hand.
- **Small, repeatable failures.** When a long sequence breaks a rule, Bushwack cuts it down to the steps that matter and gives you a line of code that replays them.

Tests are plain TypeScript. They run in your existing test runner, such as `bun:test` or Vitest.

## An example

This ferry booking page charges $12 per adult and $6 per child. The test states that rule, then tries different groups of passengers:

```ts
import { test } from "bun:test";
import * as fc from "fast-check";
import { always, browser, button, click, rule } from "bushwack";
import { webview } from "bushwack/bun";

let fareIsCorrect = rule("Total matches passenger fares", always(state => {
    let ticket = state.text.match(/(\d+) adults?, (\d+) child[^$]*\$(\d+)/);
    if (!ticket)
        return true; // The page is still loading.

    let [, adults, children, total] = ticket;
    let expected = Number(adults) * 12 + Number(children) * 6;
    return Number(total) == expected || { failure: `Expected $${expected}. The ticket shows $${total}.` };
}));

let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000/?bug=child-fare",
    rules: [fareIsCorrect]
});

let addPassenger = fc.constantFrom(click(button("Add adult")), click(button("Add child")));

test("Fares add up for any group", async () => {
    await ui.run(fc.array(addPassenger, { maxLength: 3 }));
}, 30_000);
```

The page has a bug: children pay the adult fare. Whichever group reveals it, Bushwack reduces the failure to a single click:

```text
Total matches passenger fares — Expected $18. The ticket shows $24.
Seed 404090912
Open page
Click Add child
```

To run it yourself, start the example app with `bun run example`. For a fuller tour, `bun test:example` finds the same bug and writes an HTML report with a screenshot of each step. That command is meant to fail.

## Install

Bushwack runs on Windows, macOS and Linux. You need [Bun](https://bun.sh) 1.5 or later, and Chrome, Chromium, Edge or Brave. Tests can run under Node, but `bun` must be on your `PATH` because it drives the browser.

Install Bushwack along with [fast-check](https://fast-check.dev), which generates the inputs:

```sh
bun add --dev bushwack fast-check@5
```

Bushwack is an ES module.

### Choose or configure the browser

Bushwack finds an installed browser by itself. To use a different one, set the `BUN_CHROME_PATH` environment variable to its path.

To launch it with extra command-line options, pass them to `webview`. For example, Chrome needs `--no-sandbox` to run as root, which is common in Docker:

```ts
webview({ args: ["--no-sandbox"] })
```

Only turn the sandbox off for pages you trust.

### Test a phone layout

Pages are 1280 pixels wide and 900 high. Pass `screen` to use another size:

```ts
webview({ screen: { width: 390, height: 844, touch: true } })
```

With `touch`, clicks become taps and pages are laid out as they would be in a mobile browser. The same scenario can run on both kinds of screen.

## Script a scenario

Start with a path you already know. Pass `run` a list of steps:

```ts
import { browser, button, click, expectVisible, field, fill, noConsoleErrors, noFailedRequests, noPageErrors, text } from "bushwack";
import { webview } from "bushwack/bun";

let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000",
    rules: [noConsoleErrors, noFailedRequests, noPageErrors]
});

test("Book a ferry", async () => {
    await ui.run([
        fill(field("Lead passenger"), "Sam Lee"),
        click(button("Book ferry")),
        expectVisible(text("Booking confirmed"))
    ]);
}, 15_000);
```

You don't need to add waits. Actions wait for their target to be ready and to stop moving, and expectations wait for their condition to hold. Each run starts with a fresh page and no cookies or stored data.

The three built-in rules are a good default. Without them, console errors, failed requests and uncaught exceptions are ignored.

### Find elements

Find elements the way a user would, by their role, label or text:

| Locator | Finds |
| --- | --- |
| `button("Save")`, `link("Help")`, `dialog("Settings")` | A role with an accessible name |
| `role("tab", { name: "Profile", selected: true })` | Any role, optionally with a state |
| `field("Email")` | A form field by its label |
| `text("Saved")` | An element by its text |
| `testId("total")` | An element by its `data-testid` |
| `within(dialog("Settings"), button("Save"))` | A match inside another element |
| `nth(testId("card"), 2)` | One of several visible matches, counting from 0 |

An action needs exactly one visible match. Use `within` when there are several, or `nth` if nothing else tells them apart.

Open shadow roots are treated as part of the page. Everything here finds what is inside them, `within` can start on one side and match on the other, and `nth` counts in the order things are shown. The same goes for conditions, exploration and the `text` that rules see. Closed shadow roots can't be seen into.

### Act and expect

| Step | Does |
| --- | --- |
| `click(target)` | Clicks |
| `doubleClick(target)` | Clicks twice, for controls that respond to a double-click |
| `rightClick(target)` | Clicks with the right mouse button, such as to open a context menu. Fails on a touch screen |
| `hover(target)` | Moves the mouse over the target and [leaves it there](#hover-to-show-more). Fails on a touch screen |
| `fill(target, value)` | Replaces a field's value |
| `press(target, "Enter")` | Presses a key |
| `holding("Control", click(target))` | [Holds keys down](#hold-keys-down) during a click of any kind, a key press or a drag |
| `select(target, value)` | Chooses an option by its value |
| `drag(target, otherTarget)` | Drags to the middle of another element |
| `drag(target, { x: 0, y: 80 })` | Drags by a distance in pixels, stopping at the edge of the screen |
| `chooseFile(target, "photo.png")` | Chooses files in a file field, or in the file chooser that a button opens |
| `reload()` | Reloads the page |
| `back()` | Goes back, as the browser's Back button does |
| `open("/settings")` | Opens another address in your app |
| `offline()`, `online()` | Disconnects the browser from the network, or connects it again |
| `respond("POST /api/orders", { status: 503 })` | [Fakes the reply](#go-offline-or-fake-replies) to matching requests |
| `expectVisible(target)` | Waits for the target to be visible |
| `expectState(condition)` | Waits for any condition to hold |
| `expectPage(description, check, argument)` | Waits for a function that runs in the page to return `true` |
| `expectDownload(name, check, argument)` | Waits for the page to download a file |

`reload`, `back` and `open` keep cookies and stored data, so you can check what survives. These and the network steps wait for the page to finish changing and for its requests to end first. Expectations after a new page opens are only met by that page.

The conditions are `visible`, `hidden`, `enabled`, `disabled`, `editable`, `readOnly` and `hasValue(target, value)`. You can use the same conditions in rules.

### Hover to show more

An action never uses something a user can't see. If a button only shows while the mouse is over its row, hover over the row first:

```ts
await ui.run([
    hover(testId("limes")),
    click(within(testId("limes"), button("Remove")))
]);
```

The mouse stays there until a later step moves it, as clicks, drags and other hovers do. Take care if you find the row by a name that comes from its contents, such as `role("row", { name: "Limes" })`. Once the button shows, the name becomes "Limes Remove".

### Hold keys down

Wrap a click, a key press or a drag in `holding` to select several things, use a shortcut or copy instead of move:

```ts
await ui.run([
    click(text("Limes")),
    holding("Shift", click(text("Mint"))),
    holding("Control", press(field("Note"), "Enter")),
    holding(["Control", "Shift"], press(field("Note"), "z")),
    holding("Control", drag(text("Limes"), testId("basket")))
]);
```

The keys to hold are `"Control"`, `"Alt"`, `"Shift"` and `"Meta"`. `press` takes a character or the name of a key, such as `"Escape"`, `"ArrowDown"`, `"F10"` or `"ContextMenu"`.

To a rule, an action with keys held down is a different one. `after(click(row), ...)` ignores a Ctrl-click, just as it ignores double-clicks and right-clicks.

### Wait for something the page doesn't show

An app can show a change before it has stored it. Use `expectPage` to wait for something only the page's own code can see, such as before a reload that the change has to survive:

```ts
let cartHolds = (count: number) => JSON.parse(localStorage.cart ?? "[]").length == count;

await ui.run([
    click(button("Add to cart")),
    expectPage("the cart to be stored", cartHolds, 1),
    reload(),
    expectVisible(text("1 item"))
]);
```

The check runs in the browser, so it can't use variables from your test. Pass what it needs as the last argument, which has to be something JSON can hold. It can be async, and can return `{ failure: "..." }` to explain what is wrong. When a scenario fails, the replay line includes the source code of its checks, so it works without your test.

### Choose and download files

`chooseFile` takes paths, or files you make in the test. The target can be the file field, its label, or a button that opens a file chooser:

```ts
await ui.run([
    chooseFile(button("Add photo"), "tests/photos/daiquiri.png"),
    chooseFile(field("Notes"), file("notes.txt", "Two limes")),
    expectVisible(text("notes.txt"))
]);
```

`expectDownload` waits for a file by its name or a regular expression. Use `downloaded` to choose that file later in the run, such as to restore a backup:

```ts
let backup = /^backup-.*\.json$/;

await ui.run([
    click(button("Export")),
    expectDownload(backup, async file => JSON.parse(await file.text()).recipes.length > 0),
    click(button("Delete everything")),
    chooseFile(field("Restore"), downloaded(backup)),
    expectVisible(text("Recipes restored"))
]);
```

The check works like the one for `expectPage`: it runs in the browser and can't use variables from your test. To check downloads with your own code or a library, write a [`settled` rule](#check-behind-the-ui) that reads `page.downloads`.

### Go offline or fake replies

Use `offline` to see how your app copes without a connection, and `respond` to give it replies that are hard to get from a real server:

```ts
await ui.run([
    respond("POST /api/orders", { status: 503 }),
    click(button("Order")),
    expectVisible(text("Try again later")),
    respond("POST /api/orders"),
    click(button("Order")),
    expectVisible(text("Ordered"))
]);
```

A reply can have a `status`, `headers` and either `json` or a text `body`, or be `{ failed: true }` for a request that gets no reply at all. It lasts until the end of the run or another `respond` step for the same request. Leave the reply out to let requests through again.

The method is optional, and `*` matches any characters. An address that starts with `/` is on your app's own origin. An address without a query matches any query.

These steps are plain data, so they work in a replay line. To base a reply on the request, use the `respond` option instead. It gets a standard `Request`, and returns a `Response` or nothing to let the request through:

```ts
let orders: string[] = [];

let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000",
    reset: () => { orders = []; },
    async respond(request) {
        if (request.method == "POST" && request.url.endsWith("/api/orders")) {
            orders.push((await request.json()).drink);
            return Response.json({ position: orders.length });
        }
    }
});
```

The function runs in your test, so it can use your variables and keep state. Clear that state in `reset` so every run starts the same. It applies to everything `ui` does, including exploring and replaying, and a `respond` step takes priority over it.

Fakes also cover requests from service workers, and to origins that aren't in `allowedOrigins`. `noFailedRequests` ignores failures caused by `offline` and `respond` steps, but not ones returned by the `respond` option.

## Write rules

A rule has a name and something that must be true. Add it to `rules` and it applies to everything that `ui` runs:

```ts
let progress = visible(role("progressbar", { name: "Booking" }));
let book = button("Book ferry");

let rules = [
    rule("Booking shows progress", after(click(book), eventually(progress).within(500))),
    rule("Can't book twice", when(progress, disabled(book)))
];
```

| Form | Meaning |
| --- | --- |
| `always(p)` | `p` holds at every moment observed |
| `never(p)` | `p` never holds |
| `when(p, q)` | `q` holds whenever `p` does |
| `when(p, requirement)` | Each time `p` becomes true, the requirement must be met |
| `after(action, requirement)` | Each time the action happens, the requirement must be met |
| `settled(check)` | The check passes once the page has finished updating |

A requirement describes what happens next:

| Requirement | Meaning |
| --- | --- |
| `eventually(p).within(ms)` | `p` holds at some point before the deadline |
| `until(p, end).within(ms)` | `p` holds until `end` does, which must be before the deadline |
| `next(p)` | `p` holds the next time the page is observed |

`p` and `q` can be a condition, or a function of the page's current `url` and `text`. In `always`, return `{ failure: "..." }` instead of `false` to explain what went wrong. The function's second argument lists the steps so far, which helps when the right answer depends on generated input.

Good rules to start with:

- Totals, counts and summaries agree with each other.
- Submit buttons are disabled while a request is in progress.
- Private content never appears while signed out.
- Every save leads to a success or an error message.

### Check behind the UI

Use `settled` for checks that need to call your server or look inside the page. The check can be async:

```ts
let sessionIsValid = rule("The session stays valid", settled(async (state, page) => {
    let status = await page.read(async path => (await fetch(path)).status, "/api/session");
    return status == 200 || { failure: `The session returned ${status}.` };
}));
```

The function passed to `page.read` runs in the browser, so it can't use variables from your test. Pass what it needs as the second argument. Make one `page.read` call at a time.

`page.downloads` lists the files that the page has downloaded so far in the run, each with a `name` and the `path` of its contents. This rule applies to every backup, however exploration comes to make it:

```ts
let backupsAreComplete = rule("Backups are complete", settled(async (state, page) => {
    let backups = page.downloads.filter(download => download.name.startsWith("backup-"));
    let contents = await Promise.all(backups.map(backup => Bun.file(backup.path).json()));
    return contents.every(backup => Array.isArray(backup.recipes));
}));
```

### Allow expected errors

`noFailedRequests` fails on any network error or response of 400 and above. If your scenario causes some on purpose, use `requestsExcept` instead and say which:

```ts
requestsExcept((event, state) => event.status == 401 && state.text.includes("Incorrect password"))
```

## Generate inputs

Put a fast-check generator anywhere in the list, and `run` tries many versions of the scenario. This one submits the form with either the Enter key or the button:

```ts
let passenger = field("Lead passenger");

test("Book with the keyboard or mouse", async () => {
    await ui.run([
        fill(passenger, "Sam Lee"),
        fc.constantFrom(press(passenger, "Enter"), click(button("Book ferry"))),
        expectVisible(text("Booking confirmed"))
    ], { runs: 4 });
}, 30_000);
```

A generator can also produce a group of steps, with more generators inside it. When several steps share a generated value, generate the whole list:

```ts
let passengerName = fc.string({ minLength: 1, maxLength: 50 }).filter(value => value.trim() != "");

test("Book under any name", async () => {
    await ui.run(passengerName.map(value => [
        fill(field("Lead passenger"), value),
        click(button("Book ferry")),
        expectVisible(text("Booking confirmed"))
    ]), { runs: 20 });
}, 60_000);
```

The default is 10 runs. If nothing is generated, the scenario runs once. [fast-check's documentation](https://fast-check.dev/docs/core-blocks/arbitraries/) covers the generators it offers.

## Explore without a script

`explore` finds the controls on the page and uses them, preferring ones it hasn't tried. Your rules decide what counts as a bug, so you don't have to predict where it will go:

```ts
test("Explore booking", async () => {
    await ui.explore({
        setup: [click(button("2:00 pm"))],
        inputs: [[field("Lead passenger"), fc.constantFrom("Sam Lee", "Jo Chen")]],
        exclude: [button("Book ferry")],
        steps: 12,
        runs: 3
    });
}, 60_000);
```

| Option | Purpose |
| --- | --- |
| `setup` | Steps that reach the starting point, such as signing in. They can include generators |
| `inputs` | Generators for fields that need realistic values |
| `exclude` | Controls to leave alone |
| `steps` | The most actions to take in each run (20 by default) |
| `reloads` | Set to `true` to also reload the page now and then, for about one step in ten |
| `files` | [Files to choose from](#explore-with-files) wherever the page asks for one. Without this, file fields are left alone |
| `downloads` | Set to `true` to also use links that download a file |
| `drags` | Set to `true` to also [drag things](#explore-by-dragging), or say what can be dragged where |
| `doubleClicks`, `rightClicks` | Set to `true` to also [double-click or right-click things](#explore-with-other-clicks), or say which |
| `network` | Network steps to turn on and off now and then, such as `[offline(), respond("POST /api/orders", { status: 503 })]`, for about one step in ten |
| `runs` | How many separate walks to take (1 by default) |
| `concurrency` | How many runs to execute at once (1 by default; only when runs don't share mutable server state) |
| `seed` | Repeats the same random choices |

A run ends early if the page shows no controls it can use for 4 seconds. Change that with `timeoutMs`. The report says so, and that entry of the returned `runs` has `endedEarly` set to `true`. To make sure a test explores as far as you meant it to:

```ts
let { runs } = await ui.explore({ steps: 12 });
expect(runs.some(run => run.endedEarly)).toBe(false);
```

With `offline()` in `network`, a link or reload that needs the server fails the run, as it would for a user. If your app isn't meant to load offline, leave out `reloads` and exclude links that open another page.

Some controls only show while the mouse is over the row or card they're in. When Bushwack finds a usable control that is hidden, it hovers over what surrounds it, and if something shows, uses that next. A hover that reveals nothing stays in the recorded steps, because it can still affect the app, but doesn't count towards `steps`. After a few of those, places that look the same are left alone. Nothing is hovered over on a touch screen.

Some apps only add a control to the page once the mouse is over a row. Nothing shows that it will appear, and trying every row would slow exploration down, so it isn't found this way. Hover over the row in `setup`, and the walk starts with what that adds:

```ts
await ui.explore({ setup: [hover(testId("limes"))] });
```

Exploration skips external links. It will press anything else, including delete buttons, so only point it at an app and data you can afford to lose.

### Explore with files

List the files to use, such as `files: ["tests/photo.png", "tests/menu.pdf"]`, and each field is given the ones that its `accept` attribute allows.

To choose for yourself what a field gets, use a list of objects instead, and give one a `target`:

```ts
await ui.explore({
    files: [
        { files: ["tests/photo.png", "tests/menu.pdf"] },
        { target: field("Restore backup"), files: [downloaded("backup.json"), file("broken.json", "{")] }
    ]
});
```

Files without a `target` go to any other field that accepts them. Here, a field with `accept="image/*"` only gets the photo, and one with no `accept` gets the photo or the menu. **Restore backup** only gets its own two files, whatever its `accept` says, so you can also try files it should reject. A field that nothing suits is left alone.

The `target` can also be a button that opens a file chooser. Bushwack clicks such a button once, as if the user had canceled, to learn what it asks for. A `downloaded` file is used once the page has downloaded it.

### Explore by dragging

There is no standard way for a page to say what can be dragged. With `drags: true`, Bushwack goes by the signs that most pages give:

| What it drags | Where to |
| --- | --- |
| Elements with `draggable="true"` (not on touch screens) | Places that accept a drop, and similar elements |
| Sliders and splitters, by their role or `input` type | Anywhere along their track |
| Elements with `cursor: grab`, `touch-action: none` or an `aria-roledescription` such as "sortable" | Similar elements, or anywhere nearby |

A handle that only shows while the mouse is over its row is found too. Bushwack hovers over the row first, then drags the handle.

To find the places that accept a drop, it sends a `dragover` event to elements and sees which ones respond. Your app's handlers run, but errors they throw are ignored.

If that misses something or tries things that make no sense, say what can go where:

```ts
await ui.explore({
    drags: [
        { from: testId("card"), to: [testId("column"), testId("trash")] },
        { from: role("separator"), to: [{ x: -100, y: 0 }, { x: 100, y: 0 }] },
        { from: testId("crop-corner") }
    ]
});
```

Unlike the target of a step, `from` and `to` can match any number of elements. Bushwack picks one of each. Leave `to` out for something that can go anywhere nearby. A single path doesn't need the list. Use `exclude` to leave something where it is.

### Explore with other clicks

Exploration only clicks once unless you ask for more. With `doubleClicks: true` or `rightClicks: true`, it also double-clicks or right-clicks the controls it finds and the items of lists, trees and tables. If that opens a menu, it goes on to use it, like any other part of the page.

Nothing on a page says what responds to these, so it is faster to say where to look:

```ts
await ui.explore({
    doubleClicks: role("treeitem"),
    rightClicks: [role("row"), testId("toolbar")]
});
```

These can match any number of elements. Nothing is right-clicked on a touch screen, because Chrome doesn't open context menus for simulated touches.

## When a test fails

The error names the broken rule, lists the steps and ends with a line you can paste into a test:

```ts
await ui.replay([{"kind":"click","target":{"by":"role","value":"button","options":{"name":"Add child"}}}]);
```

Fix the bug, run the replay to confirm, and keep it as a regression test if you like.

Bushwack removes steps while the same failure still happens, so what you see is usually much shorter than what it first ran. It isn't always the shortest possible version.

### Get a report

An HTML report shows each step with its screenshot, and the checks and errors at that point. Share one report across the tests in a file:

```ts
import { afterAll } from "bun:test";
import { browser, htmlReport } from "bushwack";
import { webview } from "bushwack/bun";

let report = htmlReport(".output/booking.html", "Booking");
afterAll(() => report.save());

function booking(scenario: string) {
    return browser({
        driver: webview(),
        url: "http://127.0.0.1:3000",
        report: report.scenario(scenario)
    });
}
```

By default, passing tests take no screenshots, so reports cost little in CI. When a test fails, Bushwack replays the failing steps once to take them. Upload the file as a build artifact to look at failures later.

Set `capture: "always"` to see every step of passing tests too, or `"never"` for no screenshots. Give each report its own path.

Failure messages and reports contain the values that were typed, including passwords. Keep them private.

## Test an app with a server

Every run should start from the same data. Use `reset` to restore it. It receives the steps about to run, so you can create the records they need. Use `resolve` for values that only exist while the test runs, such as a one-time code:

```ts
let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000/sign-in",
    reset: steps => server.restore(steps),
    resolve: action => action.kind == "fill" && action.value == "current code"
        ? { ...action, value: server.currentCode() }
        : action
});
```

The scenario fills in `"current code"` and the browser gets the real one. Replays get a new code each time. When exploring, `reset` receives only the `setup` steps.

Don't run tests that share server data at the same time.

### Prepare the page

Use `seed` to store what the app should find when it opens, and `beforeLoad` to change the browser it runs in:

```ts
let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000",
    seed: { run: cart => localStorage.cart = JSON.stringify(cart), argument: ["Tea", "Milk"] },
    beforeLoad: () => { navigator.share = async () => {}; }
});
```

| Option | Runs | Waits if async |
| --- | --- | --- |
| `seed` | Once in each run, on a blank page that shares your app's cookies and storage | Yes, so it can fill IndexedDB |
| `beforeLoad` | In every document before your app's own scripts, including after a reload and in frames | No |

Both run in the browser, so they can't use variables from your test. Pass a function, or `{ run, argument }` to give it a value that JSON can hold. The run fails if either throws.

### Allow other origins

A page under test can only fetch from its own origin, so tests don't depend on other services or send them test data. If your app needs fonts, an API or a sign-in page from somewhere else, list the origins:

```ts
let ui = browser({
    driver: webview(),
    url: "http://127.0.0.1:3000",
    allowedOrigins: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"]
});
```

An `open` step can also go to these origins. Bushwack clears what they store in the browser before each run, just as it does for your app. With `noFailedRequests` in your rules, a blocked request fails the test and the message names its URL.

Links, embedded pages and WebSockets to other origins aren't blocked. Use `exclude` to keep exploration away from controls that open them.

## Keep tests fast and reliable

**Expect something the action changes.** An expectation that becomes true after an action finishes immediately. One that was already true can't show that anything happened, so Bushwack has to wait for the page to go quiet. The report marks those steps **Waited**.

```ts
// The Email field was visible all along, so this waits.
[click(button("Use a different email")), expectVisible(field("Email"))]

// The field unlocks because of the click, so this doesn't.
[click(button("Use a different email")), expectState(editable(field("Email")))]
```

**Put an expectation between screens.** If two screens both have a Continue button, expect something on the second screen before clicking again. Otherwise the second click could land on the first screen.

**Allow enough time.** Set your runner's timeout to cover every run, plus the extra attempts made after a failure. On a new CI machine, Chrome can take over 10 seconds to start for the first time. To keep that out of your first test, run `google-chrome --headless --dump-dom about:blank` as an earlier step. Actions wait up to 4 seconds for something they can use, and expectations wait up to 4 seconds to be met. Change both with `timeoutMs`.

**Check that your rules apply.** A `when` or `after` rule passes if its trigger never happens. `run` and `explore` return `{ seed, runs }`, and each run's `untriggered` lists the rules that never applied.

## Good to know

- Bushwack drives the browser with [Bun's WebView](https://bun.sh/docs/runtime/webview), which is still experimental. If a new Bun version causes trouble, go back to the previous one and [report it](https://github.com/soxtoby/Bushwack/issues).
- Text that appears and disappears very quickly can be missed.
- Something that never stops moving can't be clicked, hovered over or dragged, and exploration leaves it alone. Use `press(target, "Enter")`, which works wherever the target is, or stop the animation in a `beforeLoad` script. Changing size or turning on the spot is fine.
- A seed repeats the generated choices, but page timing can still change what exploration finds. Use the replay line to repeat a failure.
- Tests running at the same time each get their own Chrome. Limit how many run at once if your machine struggles.

## Work on Bushwack

Run `bun install` once.

| Command | Purpose |
| --- | --- |
| `bun run verify` | Run every check below, as CI does |
| `bun check` | Typecheck the library, tests and examples |
| `bun run test` | Run all the tests under Bun |
| `bun test tests/runner.test.ts` | Run only the tests that don't need a browser |
| `bun run test:node` | Test under Node with Vitest |
| `bun run test:package` | Test the packed library from a temporary project |
| `bun test:example:verify` | Test the [ferry example](examples/ferry/scenarios.ts) |

Releases are described in [AGENTS.md](AGENTS.md#releasing).

## License

[MIT](LICENSE). The published package also includes code from other projects, whose licenses are in `dist/third-party-licenses.txt`.
