# Changelog

All notable changes to this package. A release's notes are its section below, taken from the tagged
commit by `scripts/release-notes.mjs`: write the section, then tag.

## [0.1.0] - 2026-12-19

First version of `pi-models-fallback`: set an ordered fallback list for a model or a whole provider
with `/fallback`, and Pi switches to the next available target when the current model fails.

### Features

- feat(fallback): add configurable model fallbacks for Pi ([54792a0](https://github.com/Anthodev/pi-models-fallback/commit/54792a0f5718fe3463127f019239e0671fd1ec9c)). Pick a source model or provider and an ordered target list in the `/fallback` menu, preview the result, then save, reorder, remove, enable or disable the rule; an exact-model rule replaces the provider rule. Cross-provider rules ask for consent when saved, and a switch is temporary: the next request starts on the original model again.
- feat(fallback): save a target when selected ([c53c626](https://github.com/Anthodev/pi-models-fallback/commit/c53c626df86b573ff0400bacd4170e2886cbf48c)). Selecting a target in `Add target` saves it at once, with no extra Save step, so targets can be added one after another; before that save, consent is asked — naming the provider — when the target comes from a new provider (declining or Esc adds nothing, and a provider already saved in the rule is not asked again). Reordering, removal and enable/disable toggles stay in draft until `Save rule`; adding a target while draft changes are pending asks to save or discard them first, so the autosave never persists them implicitly, and Esc or `Cancel` discards only the draft, never an addition already saved. The rewritten README documents this menu behaviour and the package workflow (local-folder install, future release-archive download with `SHA256SUMS`, and uninstall).

### Build

- ci(release): add tests and tag-driven GitHub releases ([37586a4](https://github.com/Anthodev/pi-models-fallback/commit/37586a48ee1cda0a039825921fc13eac70f46988)). Test and tag-driven release workflows on Avrea runners — `develop` and pull request CI (Node 24, `npm ci --ignore-scripts`, `npm run check`, package-content control), and a `vX.Y.Z` tag release that validates the version across `package.json`, `package-lock.json` and this file, re-runs the checks, packs the npm tarball and publishes it as a GitHub Release asset (no npm publication). A `workflow_dispatch` dry run validates and packages a candidate without publishing.
- Add an MIT `LICENSE` (Copyright 2026 Anthodev), declare SPDX `MIT` in `package.json` and the lockfile root, include `LICENSE` in the CI pack check and the release tarball verification, and link it from the README.

Full changelog: [v0.1.0](https://github.com/Anthodev/pi-models-fallback/commits/v0.1.0)
