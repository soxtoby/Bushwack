# Changelog

## Unreleased

### Added

- `beforeLoad` option for `browser` to run a script in every document before the app's own scripts, such as to replace a browser API.
- `seed` option for `browser` to store data, such as in IndexedDB, before the app opens.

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
