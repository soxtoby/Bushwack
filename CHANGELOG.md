# Changelog

## Unreleased

### Added

- Custom drivers can have an `obstacle` method that says why the last action could not be performed, which is added to the error.

### Changed

- An action on something that never stops moving, such as in an endless animation, now fails and says why instead of possibly missing it. Exploration leaves it alone.

### Fixed

- Clicks, hovers, drags and file buttons no longer miss a target that is moving or about to move. They wait until it has stayed in the same place for a frame, which adds about 30 ms to each.
- A tap straight after a touch `drag` is no longer ignored. The drag now holds still before it lifts, so Chrome doesn't treat it as a fling.

## v0.1.2

### Added

- `beforeLoad` option for `browser` to run a script in every document before the app's own scripts, such as to replace a browser API.
- `seed` option for `browser` to store data, such as in IndexedDB, before the app opens.
- `chooseFile(target, ...files)` step that chooses files in a file field or in the file chooser that a button opens. `file(name, contents)` makes one without a file on disk, and `downloaded(name)` uses one the page downloaded. `Action` now includes actions without a `value`, so check an action's `kind` before reading it.
- `expectDownload(name, check, argument)` step that waits for the page to download a file and can check its contents.
- `page.downloads` in `settled` rules lists the files downloaded so far.
- `files` option for `explore` to choose files that each field accepts, or the ones you give for it, and `downloads` to use download links.
- `offline()` and `online()` steps that disconnect and reconnect the network, including for service workers.
- `respond(request, reply)` step that answers matching requests with a fixed reply, and `respond` option for `browser` that answers them with a function.
- `network` option for `explore` to turn any of those steps on and off now and then.
- `drag(target, to)` step that drags to another element or by a distance, with the mouse or by touch.
- `drags` option for `explore` to also drag things. It works out what can go where, or follows the paths you give it.
- `nth(target, index)` locator that picks one of several matches.
- `rightClick(target)` step that clicks with the right mouse button, such as to open a context menu.
- `doubleClick(target)` step that clicks twice, so the page gets a `dblclick` after the two clicks.
- `hover(target)` step that moves the mouse over something, to use what only shows while it is there.
- `holding(keys, action)` holds down keys such as `"Control"` during a click, key press or drag, for multiple selection, shortcuts and copying.
- `press` takes the function keys, `"Insert"` and `"ContextMenu"`.
- `rightClicks` and `doubleClicks` options for `explore` to also right-click and double-click things, either those you give it or the ones it finds.

### Changed

- Locators, conditions, actions, exploration and the `text` that rules see now include open shadow roots, along with what their slots show. A locator that also matches something in one can become ambiguous.
- `explore` hovers to find controls, and drag handles if `drags` is on, that only show while the mouse is over what surrounds them, except on touch screens. On pages that have any, a seed can now lead to a different walk.

### Fixed

- A link to a page that cannot be loaded now fails the run and says so, instead of leaving it on Chrome's error page.
- Actions in a scenario wait as long as `timeoutMs` for their target, instead of always 3 seconds. By default that is now 4 seconds.

## v0.1.1

### Added

- `concurrency` option for `run` and `explore` to execute independent runs in parallel.
- `reload()`, `back()` and `open(address)` steps. `Step` now includes steps without a `target`, so check a step's `kind` before reading it.
- `reloads` option for `explore` to also reload the page now and then.
- `expectPage(description, check, argument)` step that waits for a function running in the page, such as one that looks in IndexedDB.
- `endedEarly` on each of the `runs` that `explore` returns, and a note in the report, for a walk that ran out of controls to use.
- `screen` option for `webview` to set the page size and use touch, for testing phone layouts.

### Changed

- Pages are now 1280 by 900 pixels everywhere. They used to lose some of that to Chrome's window, such as 1254 by 800 on Windows.

### Fixed

- A page that navigates while a request is running no longer counts as loading forever.
- Leaving a page that asks for confirmation no longer hangs the run.
- `explore` no longer ends a walk early when the page briefly has no usable controls, such as while it loads or a dialog fades in. It now waits up to `timeoutMs` for one to appear.
- `explore` no longer fails with "No actionable match" when it picks a control that a dialog covers. It tries the others, and ends the walk early if none can be used.
- Actions wait for the page's scripts to run, so a click on a page that is still loading is no longer lost.
- Reuse warm browser tabs reliably between runs instead of recreating the tab when leaving a page races with navigation.

## v0.1.0

First release.
