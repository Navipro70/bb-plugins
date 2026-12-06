# Usage HUD

Antigravity 5-hour and weekly quotas, per-provider visibility controls in the
sidebar usage card, and a live 5-hour limit pill right inside the thread
composer.

## What you get

- **Local Antigravity quotas without Keychain access.** Collects 5-hour and
  weekly windows for both **Gemini** and **Claude & GPT** model groups via
  `agy usage --json` and publishes them over BB's standard `provider-usage.v1`
  contract so `bb settings usage` and other usage consumers see them too.
- **Filterable sidebar usage card.** Toggle any provider (for example Codex) on
  or off directly from the filter popover in the card header or from plugin
  settings.
- **Live 5-hour limit pill in the composer.** Shows a compact radial quota ring,
  percentage used, and reset countdown next to the composer controls for the
  active thread's provider and model:
  - **Claude Code:** shows the 5-hour Claude window (automatically matching a
    project-specific login when **Project Accounts** is installed).
  - **Antigravity:** switches automatically between **Gemini 5h** and
    **Claude & GPT 5h** based on the selected model.
  - Click the pill for a full breakdown of every window and a quick refresh.

## Install

```sh
cd usage-hud
npm ci
bb plugin install .
```

## CLI

```sh
bb usage-hud status [--refresh] [--json]
bb usage-hud hide codex
bb usage-hud show codex
```

## Releases

See [CHANGELOG.md](CHANGELOG.md).
