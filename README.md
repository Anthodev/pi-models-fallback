<h1 align="center">pi-models-fallback</h1>

<p align="center">
  <strong>Choose which model Pi tries next.</strong><br>
  An ordered fallback list for one model or a whole provider, set with <code>/fallback</code>.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#development">Development</a> ·
  <a href="#release">Release</a> ·
  <a href="#license">License</a>
</p>

<p align="center">
  <img alt="Pi target: 1.10.0" src="https://img.shields.io/badge/Pi-1.10.0-555">
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-417E38">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6">
</p>

> [!IMPORTANT]
> Local package under development for Pi 1.10.0 and Node.js 24. No GitHub
> release or npm package has been published yet, so there is nothing to
> install from a remote today. Without a matching enabled rule, Pi behaves
> as usual.

## About

`pi-models-fallback` adds one command, `/fallback`, to Pi. You pick a source
— one physical model, or every model of a provider — and an ordered list of
targets. When the current model fails in a way listed under
[When Pi switches models](#when-pi-switches-models), Pi tries your targets
in order, once, for that request.

```text
openai/gpt-4.1 fails (429, after Pi's own retries)
  └─▶ openai/gpt-4.1-mini ── fails ──▶ openrouter/anthropic/claude-sonnet-4.6
```

**One explicit list per request: no invented substitutes, and no following a target's own rule.**

## Highlights

- **Exact rule before provider rule.** An enabled rule for `provider/model`
  replaces the `provider/*` rule; the lists never merge, whatever their order
  in the file.
- **Physical models only.** Pi's virtual models can route each request to a
  different provider, so they are excluded as sources and as targets.
- **Your explicit choice wins.** Picking a model by hand during a switch
  cancels the fallback chain and the automatic restore for that request; a
  thinking level you change yourself is not undone when the original model
  is restored.
- **Temporary by default.** The next request, queued prompts included,
  starts on the original model again, unless you explicitly choose another.
- **Consent before cross-provider sharing.** The menu asks, naming the
  provider, before it saves a target from another provider — not on every
  switch.

## Install

Pass the **absolute path to the package root** (the directory containing
`package.json`). Pi loads it in place, so keep that directory where it is.

```sh
pi install /absolute/path/to/pi-models-fallback
```

Start Pi, or run `/reload` in an open session. To try the package for a
single invocation **instead of** installing it:

```sh
pi -e /absolute/path/to/pi-models-fallback
```

Future releases will be downloadable as archives (see
[From a release archive](#from-a-release-archive)); until then, the local
folder above is the only working install. Nothing is published to npm.

### From a release archive

When a release exists, download `pi-models-fallback-X.Y.Z.tgz` and
`SHA256SUMS` from the [GitHub Releases](https://github.com/Anthodev/pi-models-fallback/releases)
page, replacing `X.Y.Z` with the release version, then verify and unpack
before installing the extracted `package/` directory:

```sh
curl -fsSLO https://github.com/Anthodev/pi-models-fallback/releases/download/vX.Y.Z/pi-models-fallback-X.Y.Z.tgz
curl -fsSLO https://github.com/Anthodev/pi-models-fallback/releases/download/vX.Y.Z/SHA256SUMS
sha256sum -c SHA256SUMS
tar -xzf pi-models-fallback-X.Y.Z.tgz
pi install /absolute/path/to/package
```

**Uninstall:** `pi remove /absolute/path/to/pi-models-fallback`, then
restart Pi or run `/reload`.

## Usage

Run `/fallback` in an interactive Pi session. The menu opens on
`Model fallbacks` with a preview, `Current: <model> → <targets>` (or
`no fallback`), and offers:

- `Current model · provider/model` — a rule for the model in use;
- `Current provider · provider/*` — a rule for its whole provider;
- `On · <source>` / `Off · <source>` — each saved rule, to edit it;
- `Another source…` — pick a provider, then a model or
  `All models · provider/*`;
- `Close`.

The rule editor shows `<source> · On|Off` and the same preview. From there:
`Add target` (models from Pi's registry, available to your account) saves
the target as soon as you select it and tells you it is saved. Keep adding
targets the same way, with no extra Save step. A target from another
provider asks for consent before that save, naming the provider; declining
or pressing Esc at that prompt leaves the target out. A target from the
source provider, or from a provider already saved in the rule, needs no
prompt. `Save rule` appears only when changes are still in draft — a
reorder, a toggle, or a removal — and `Enable rule` / `Disable rule` and
each numbered target (offers `Move up`, `Move down`, `Remove target`,
`Back`) make those draft changes. Selecting a new target while draft
changes are pending asks you to save or discard them first, so adding a
target never saves them by accident. `Delete rule` removes a saved rule
after confirmation, and `Cancel` closes the editor. Once a target is
saved, Esc or `Cancel` does not undo it: remove it and save, or delete the
rule. Closing the editor discards only unsaved draft changes.

## Configuration

Rules persist across projects in Pi's agent directory
(`~/.pi/agent/models-fallback.json` by default), even when saved during a
`pi -e` trial. The file holds rules only — keep credentials out of it. You
can also edit it by hand; it is validated on every use, and an invalid or
unreadable file disables fallback with a warning.

```json
{
  "version": 1,
  "rules": [
    {
      "source": "openai/*",
      "targets": ["openai/gpt-4o-mini"],
      "enabled": true
    },
    {
      "source": "openai/gpt-4.1",
      "targets": ["openai/gpt-4.1-mini", "openrouter/anthropic/claude-sonnet-4.6"],
      "enabled": true
    }
  ]
}
```

| Starting model | Targets in order |
| --- | --- |
| `openai/gpt-4.1` | `openai/gpt-4.1-mini` → `openrouter/anthropic/claude-sonnet-4.6` |
| `openai/gpt-4o` | `openai/gpt-4o-mini` |
| `openai/gpt-4o-mini` | None: the only target is the starting model itself. |

Only sources may use the `provider/*` wildcard. The first slash separates
provider and model ID, so `anthropic/claude-sonnet-4.6` is the full model ID
under `openrouter`. On resolution the starting model and duplicates are
dropped from the list.

## When Pi switches models

- **Pi retries first.** Fallback runs only once native retries are
  exhausted (or disabled), and only on a rate limit or exhausted quota
  (429), service unavailability (503), or a network timeout — each with no
  output produced.
- **No fallback** after partial output, cancellation, authentication
  errors (401/403), context overflow, or unrecognized failures. Pi can also
  decline the continuation.
- **One list per request.** The starting model and duplicates are dropped
  from the resolved list, and a target's own rule is not followed: no
  chaining.

In interactive sessions, Pi shows why it switches, and why it skips a
target it cannot use — not found, no auth configured, context window too
small, image input unsupported, or virtual — and notifies you when the
list runs out.

## Privacy

A fallback can send conversation history, code and tool results to another
provider. The menu therefore asks for consent **before it saves** a target
from another provider, naming that provider, not on each switch.
Editing the JSON by hand bypasses that prompt. Rules are stored locally in
the file above; the extension sends nothing itself — in a switch, Pi sends
the request to the target as it would for any model choice.

## Limitations

- Physical models only, as sources and targets; rules simply do not apply
  while a virtual model is the current one.
- Non-interactive sessions: Pi's notifications are not shown in print or
  JSON mode. In Pi 1.10.0, if a continuation is blocked — for example by a
  conflicting extension that vetoes it after Pi has applied the edit that
  hides the failed response — the extension warns on **stderr**, yet
  `pi -p` can still exit with status `0` and no answer. In scripts, check
  for an actual response, not just the exit status.

## Development

From the package root, with Node.js 24:

```sh
npm ci
npm test
npm run typecheck
node --test scripts/release-notes.test.mjs scripts/check-release-ci.test.mjs
npm pack --dry-run
```

`npm run check` runs the type check and the tests together. The
release-script tests and the `npm pack` content check are not part of it;
CI runs them explicitly (see [Release](#release)). Development pins the Pi
packages to 1.10.0 in `package.json`.

## Release

Releases are maintainer tags on `develop`, gated by the checks in CI. The
version in `package.json`, `package-lock.json` and the `CHANGELOG.md`
section must all agree, and the release workflow also requires a successful
`develop` CI run on the exact tagged commit before it publishes.

1. Write the dated `## [X.Y.Z]` section in `CHANGELOG.md` and bump the
   version in `package.json` and `package-lock.json`.
2. Push to `develop` and wait for CI to pass on that commit.
3. Tag that exact commit `vX.Y.Z` and push the tag. The workflow re-runs
   the type check and tests, packs the tarball, and creates a GitHub
   Release titled `vX.Y.Z` whose notes are the tagged `CHANGELOG.md`
   section, with `pi-models-fallback-X.Y.Z.tgz` and `SHA256SUMS` attached.
   Nothing is published to npm.

A `workflow_dispatch` run with a full candidate SHA (on a workflow ref
pointing at that commit) is a dry run: it validates and packages the
candidate as an Actions artifact and never publishes, even from a tag.
Once a release exists, users install it as described in
[From a release archive](#from-a-release-archive).

## License

This project is licensed under the [MIT License](LICENSE).
