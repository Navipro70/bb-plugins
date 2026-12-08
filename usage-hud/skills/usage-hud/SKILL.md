---
name: usage-hud
description: "Check provider quota usage and banked limit resets (Claude Code, Codex, and Antigravity 5h/7d Gemini and Claude/GPT limits), reorder or hide providers in Usage HUD, and configure the composer 5-hour limit pill with `bb usage-hud`."
---

# Usage HUD

Usage HUD adds local Antigravity (`agy`) quota reporting to BB, provides a
filterable and reorderable sidebar usage card with banked limit reset credits,
and shows a live 5-hour quota indicator inside the thread and new-thread
composer tailored to the active provider and model.

## CLI commands

```sh
bb usage-hud status [--refresh] [--json]
bb usage-hud hide <providerId>
bb usage-hud show <providerId>
bb usage-hud order <id1,id2,...|reset>
```

- `status`: Prints current quota windows and available limit resets for all
  visible providers, plus any custom order and hidden provider IDs. Pass
  `--refresh` to force fresh quota reads.
- `hide <providerId>`: Hides a provider (for example `codex`) from the sidebar
  card and composer pill.
- `show <providerId>`: Restores a hidden provider.
- `order <id1,id2,...|reset>`: Sets custom provider display order or resets it
  to the default order.

## Settings

Editable in **Settings → Installed plugins → Usage HUD** or via
`bb plugin config usage-hud set <key> <value>`:

- `hiddenProviders` (string): Comma-separated provider IDs to hide (for
  example `codex`).
- `providerOrder` (string): Comma-separated provider IDs controlling tab and
  section order in Usage HUD.
- `showComposerPill` (boolean, default `true`): Show the 5-hour quota indicator
  beside composer controls.
- `showResetInPill` (boolean, default `true`): Show reset countdown next to
  the percentage in the composer pill.
- `enableAntigravitySource` (boolean, default `true`): Collect Antigravity
  5h/7d quotas via `agy usage --json` and publish them over `provider-usage.v1`.
