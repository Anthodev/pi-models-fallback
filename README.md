<h1 align="center">pi-models-fallback</h1>

<p align="center">
  <strong>Choose which model Pi tries next.</strong><br>
  Set an ordered fallback list for a model or a whole provider with <code>/fallback</code>.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#when-pi-switches-models">When Pi switches models</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <img alt="Pi target: 1.10.0" src="https://img.shields.io/badge/Pi-1.10.0-555">
  <img alt="Node.js 24" src="https://img.shields.io/badge/Node.js-24-417E38">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6">
</p>

> [!IMPORTANT]
> This local TypeScript package is under development for Pi 1.10.0 and Node.js 24.
> Without a matching enabled rule, Pi behaves as usual.

## Install

Pass the **absolute path to the package root** (the directory containing `package.json`). Pi loads it in place, so keep the directory there.

```sh
pi install /absolute/path/to/pi-models-fallback
```

Start Pi or run `/reload` in an open session. To try the package for one invocation **instead of installing it**, run:

```sh
pi -e /absolute/path/to/pi-models-fallback
```

To remove the package, run `pi remove /absolute/path/to/pi-models-fallback`, then restart Pi or run `/reload`.

## Configuration

1. Run `/fallback` in interactive Pi. Choose a source model or provider.
2. Add specific models from Pi’s registry. Reorder or remove targets, enable or disable the rule, and preview the resulting list.
3. Save the rule or cancel to discard your changes.

**Privacy:** A fallback can send conversation history, code and tool results to another provider. The menu asks for consent **when you save** a cross-provider rule, not on each switch. Editing the JSON directly bypasses that prompt.

Rules persist across projects in Pi’s agent directory (`~/.pi/agent/models-fallback.json` by default), even when saved during a `pi -e` trial. The file stores rules only. Keep credentials out of it.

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

**An enabled exact rule replaces the provider rule.** The lists never merge, regardless of file order.

| Starting model | Targets in order |
| --- | --- |
| `openai/gpt-4.1` | `openai/gpt-4.1-mini` → `openrouter/anthropic/claude-sonnet-4.6` |
| `openai/gpt-4o` | `openai/gpt-4o-mini` |
| `openai/gpt-4o-mini` | None: the only target is the starting model. |

Only sources can use `provider/*`. The first slash separates provider and model ID: `anthropic/claude-sonnet-4.6` is the full ID under `openrouter`. Choose models available to your account.

Rules apply to physical models. Pi’s virtual models can route each request to a different provider, so they are excluded as both sources and targets.

## When Pi switches models

- **Pi retries first.** Once native retries finish, or if they are disabled, fallback can run on a rate limit or exhausted quota (429), service unavailability (503), or a timeout without output.
- **No fallback** after partial output, cancellation, authentication errors, context overflow or unrecognized failures. Pi can also decline a continuation.
- **One list per request.** The extension excludes the starting model and duplicates. It never follows a target’s own rule.
- **No unlisted substitutes.** Pi shows why it switches models or skips unavailable or incompatible targets. It notifies you when the list runs out.
- **Temporary switch.** The next request, including a queued prompt, starts on the original model unless you explicitly choose another one.

### Limits in non-interactive sessions

Pi’s interactive notifications are not shown in print or JSON mode. Pi 1.10.0 applies the context edit that hides the failed response before it checks for cancellation or a veto from another extension. If a continuation is blocked at that point, the extension warns on stderr, but `pi -p` can exit with status `0` and no answer. Check for an actual response in scripts, not just the exit status.

## Development

From the package root with Node.js 24:

```sh
npm ci
npm test
npm run typecheck
```

`npm run check` runs the type check and tests together.

## Acknowledgements

[OMP 17.4.2](https://github.com/can1357/oh-my-pi/blob/v17.4.2/packages/coding-agent/src/session/retry-fallback-chains.ts#L282-L315) inspired the exact-before-wildcard rule order.
