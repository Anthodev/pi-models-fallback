# Changelog

All notable changes to this package. A release's notes are its section below, taken from the tagged
commit by `scripts/release-notes.mjs`: write the section, then tag.

## [Unreleased]

### Build

- ci(release): add test and tag-driven release workflows on Avrea runners — `develop` and pull
  request CI (Node 24, `npm ci --ignore-scripts`, `npm run check`, package-content control), and a
  `vX.Y.Z` tag release that validates the version across `package.json`, `package-lock.json` and this
  file, re-runs the checks, packs the npm tarball and publishes it as a GitHub Release asset (no npm
  publication). A `workflow_dispatch` dry run validates and packages a candidate without publishing.

## [0.1.0] - 2026-12-19

First version of `pi-models-fallback`: set an ordered fallback list for a model or a whole provider
with `/fallback`, and Pi switches to the next available target when the current model fails.

### Features

- feat(fallback): add configurable model fallbacks for Pi ([54792a0](https://github.com/Anthodev/pi-models-fallback/commit/54792a0f5718fe3463127f019239e0671fd1ec9c)). Pick a source model or provider and an ordered target list in the `/fallback` menu, preview the result, then save, reorder, remove, enable or disable the rule; an exact-model rule replaces the provider rule. Cross-provider rules ask for consent when saved, and a switch is temporary: the next request starts on the original model again.

Full changelog: [v0.1.0](https://github.com/Anthodev/pi-models-fallback/commits/v0.1.0)
