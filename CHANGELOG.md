# Changelog

All notable changes to this package. A release's notes are its section below, taken from the tagged
commit by `scripts/release-notes.mjs`: write the section, then tag.

## [0.2.0] - 2027-01-01

### Features

- feat(menu): add inline keyboard navigation to fallback settings ([8d85c73](https://github.com/Anthodev/pi-models-fallback/commit/8d85c7323d7f47449e82c15354a978c835a09a3438eef6638f0dd987755c3661)).

### Performance

- perf(fallback): cache menu layout and avoid repeated image scans ([ffcf90c](https://github.com/Anthodev/pi-models-fallback/commit/ffcf90ccf88a779e47dbb6ac900349a000a82e9f5ef993eee09ebbb068d8a307)).

Full changelog: [v0.1.3...v0.2.0](https://github.com/Anthodev/pi-models-fallback/compare/v0.1.3...v0.2.0)

## [0.1.3] - 2026-12-19

### Documentation

- Remove the maintainer publication instructions from the README.

Full changelog: [v0.1.2...v0.1.3](https://github.com/Anthodev/pi-models-fallback/compare/v0.1.2...v0.1.3)

## [0.1.2] - 2026-12-19

Patch release with no runtime change since `0.1.1`: the release pipeline now publishes to npm
through OIDC trusted publishing before creating the GitHub Release.

### Build

- fix(release): publish to npm before creating the GitHub release ([acc1305](https://github.com/Anthodev/pi-models-fallback/commit/acc1305a9f45d053ffcb3af9a8ad99cc9ce4f345b9cfdbe6c4ddeb7445bfda9a)). The release jobs now run in the order `validate-release`, `build-release`, `publish-npm`, `publish-release`: `publish-npm` publishes the exact validated tarball to npm through OIDC trusted publishing (no npm token is stored or used), and `publish-release` — which now needs `publish-npm` — only then creates the GitHub Release with that tarball and `SHA256SUMS`. If the npm job fails, no GitHub Release is created for the tag; if GitHub Release creation fails after npm succeeded, the published npm version is already immutable and re-running the failed jobs resumes the GitHub job alone. The README documents this ordering and recovery procedure.

Full changelog: [v0.1.1...v0.1.2](https://github.com/Anthodev/pi-models-fallback/compare/v0.1.1...v0.1.2)

## [0.1.1] - 2026-12-19

Patch release with no runtime change since `0.1.0`: the release pipeline now publishes to npm
through OIDC trusted publishing.

### Build

- ci(release): publish packages to npm through OIDC ([b10a0fc](https://github.com/Anthodev/pi-models-fallback/commit/b10a0fc697e01c259cfceb41924f626879d3ebbd7f5ab11d19e634b3d38dbf23)). After the GitHub Release is published, a separate `publish-npm` job publishes the same verified tarball attached to that release (checked against `SHA256SUMS`, name and version) to npm with `npm publish --ignore-scripts --access public --provenance`, through trusted publishing (OIDC): `id-token: write` only on that job, in the protected `npm` environment, and no npm token stored. It runs only on a validated tag push whose GitHub release succeeded — `workflow_dispatch` dry runs never publish — and `package.json` now declares the `repository` trusted publishing and provenance require; the README documents the one-time trusted-publisher setup.

Full changelog: [v0.1.0...v0.1.1](https://github.com/Anthodev/pi-models-fallback/compare/v0.1.0...v0.1.1)

## [0.1.0] - 2026-12-19

First version of `pi-models-fallback`: set an ordered fallback list for a model or a whole provider
with `/fallback`, and Pi switches to the next available target when the current model fails.

### Features

- feat(fallback): add configurable model fallbacks for Pi ([43e93cc](https://github.com/Anthodev/pi-models-fallback/commit/43e93ccdf2aa2526fccacf9f61853e5ff3428cff7662587bdad2223ee2252068)). Pick a source model or provider and an ordered target list in the `/fallback` menu, preview the result, then save, reorder, remove, enable or disable the rule; an exact-model rule replaces the provider rule. Cross-provider rules ask for consent when saved, and a switch is temporary: the next request starts on the original model again.
- feat(fallback): save a target when selected ([9d02e05](https://github.com/Anthodev/pi-models-fallback/commit/9d02e05cf0db9d1970985ab460971daec5d8bf1fac7b36de02c7f2bb11518aed)). Selecting a target in `Add target` saves it at once, with no extra Save step, so targets can be added one after another; before that save, consent is asked — naming the provider — when the target comes from a new provider (declining or Esc adds nothing, and a provider already saved in the rule is not asked again). Reordering, removal and enable/disable toggles stay in draft until `Save rule`; adding a target while draft changes are pending asks to save or discard them first, so the autosave never persists them implicitly, and Esc or `Cancel` discards only the draft, never an addition already saved. The rewritten README documents this menu behaviour and the package workflow (local-folder install, future release-archive download with `SHA256SUMS`, and uninstall).

### Build

- ci(release): add tests and tag-driven GitHub releases ([57d582d](https://github.com/Anthodev/pi-models-fallback/commit/57d582dae975a304c0c533640cff9e7a197f42b16d0134fbf8ae3d041258c4e1)). Test and tag-driven release workflows on Avrea runners — `develop` and pull request CI (Node 24, `npm ci --ignore-scripts`, `npm run check`, package-content control), and a `vX.Y.Z` tag release that validates the version across `package.json`, `package-lock.json` and this file, re-runs the checks, packs the npm tarball and publishes it as a GitHub Release asset (no npm publication). A `workflow_dispatch` dry run validates and packages a candidate without publishing.
- Add an MIT `LICENSE` (Copyright 2026 Anthodev), declare SPDX `MIT` in `package.json` and the lockfile root, include `LICENSE` in the CI pack check and the release tarball verification, and link it from the README.

Full changelog: [v0.1.0](https://github.com/Anthodev/pi-models-fallback/commits/v0.1.0)
