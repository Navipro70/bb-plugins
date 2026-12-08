## What you get

- **Antigravity 5h & 7d quotas.** Reads Gemini and Claude & GPT five-hour and
  weekly windows (plus banked resets when present) through `agy usage --json`
  without accessing macOS Keychain, and publishes them over BB's
  `provider-usage.v1` contract.
- **Drag-to-reorder visibility filter.** Reorder providers by dragging their
  left grip handle in the **Visible providers** popover or in plugin settings,
  and hide providers you do not use in one click.
- **Banked limit resets with confirmation.** Shows remaining reset credits and
  expiration dates for Claude Code (Full, Fable, 5h, and weekly), Codex
  (monthly rate-limit resets), and Antigravity (display-only). Claude Code and
  Codex resets include a **Reset** action guarded by a confirmation alert
  dialog so credits cannot be consumed by accident.
- **Contextual 5-hour limit pill in the composer.** A compact two-row indicator
  and countdown right inside the thread and new-thread composer that adapts to
  your active provider and model (Claude Code 5h, Antigravity Gemini 5h, or
  Antigravity Claude & GPT 5h). Click it to open the full Usage HUD popover.
- **CLI support.** Inspect quotas and resets, reorder providers, or toggle
  hidden providers with `bb usage-hud status`, `bb usage-hud order <ids|reset>`,
  `bb usage-hud hide <id>`, and `bb usage-hud show <id>`.

## Requirements

- BB 0.51 or newer.
- A signed-in `agy` CLI on the primary host for Antigravity quotas. Other
  providers are discovered automatically from any installed `provider-usage.v1`
  plugin.
