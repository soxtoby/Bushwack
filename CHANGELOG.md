# Changelog

## Unreleased

### Added

- `concurrency` option for `run` and `explore` to execute independent runs in parallel.

### Fixed

- `explore` no longer ends a walk early when the page briefly has no usable controls, such as while it loads or a dialog fades in. It now waits up to `timeoutMs` for one to appear.
- Reuse warm browser tabs reliably between runs instead of recreating the tab when leaving a page races with navigation.

## v0.1.0

First release.
