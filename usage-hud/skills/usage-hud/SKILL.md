---
name: usage-hud
description: "Check provider quota usage (including Antigravity 5h/7d Gemini and Claude/GPT limits), hide or show providers in Usage HUD, and configure the composer 5-hour limit pill with `bb usage-hud`."
---

# Usage HUD

Usage HUD adds local Antigravity (`agy`) quota reporting to BB, provides a
filterable sidebar usage card, and shows a live 5-hour quota ring inside the
thread and new-thread composer tailored to the active provider and model.

## CLI commands

```sh
bb usage-hud status [--refresh] [--json]
bb usage-hud hide <providerId>
bb usage-hud show <providerId>
```

- `status`: Prints current quota windows for all visible providers and lists
  any hidden provider IDs. Pass `--refresh` to force fresh quota reads.
- `hide <providerId>`: Hides a provider (for example `codex`) from the sidebar
  card and composer pill.
- `show <providerId>`: Restores a hidden provider.

## Settings

Editable in **Settings → Installed plugins → Usage HUD** or via
`bb plugin config usage-hud set <key> <value>`:

- `hiddenProviders` (string): Comma-separated provider IDs to hide (for
  example `codex`).
- `showComposerPill` (boolean, default `true`): Show the 5-hour quota ring
  beside composer controls.
- `showResetInPill` (boolean, default `true`): Show reset countdown next to
  the percentage in the composer pill.
- `enableAntigravitySource` (boolean, default `true`): Collect Antigravity
  5h/7d quotas via `agy usage --json` and publish them over `provider-usage.v1`.
