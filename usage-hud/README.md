# Usage HUD

Antigravity 5-hour and weekly quotas, drag-to-reorder provider visibility
controls, banked limit reset tracking and confirmed redemption, and a live
5-hour limit pill right inside the thread composer.

<img src="../screenshots/usage-hud/popover.png" width="320" alt="Usage HUD sidebar popover showing Claude Code and Antigravity quotas" />

<img src="../screenshots/usage-hud/composer-pill.png" width="560" alt="Live 5-hour quota pill inside the BB composer" />

## What you get

- **Local Antigravity quotas without Keychain access.** Collects 5-hour and
  weekly windows for both **Gemini** and **Claude & GPT** model groups via
  `agy usage --json` (including banked resets when present) and publishes them
  over BB's standard `provider-usage.v1` contract so `bb settings usage` and
  other usage consumers see them too.
- **Filterable and reorderable sidebar usage card.** Drag providers by the left
  handle in the **Visible providers** popover (or Settings) to set their tab
  and card order, and toggle any provider on or off in one click.
- **Limit reset credits with confirmation dialog.** Displays available reset
  passes, remaining counts, and expiry dates for **Claude Code** (Full, Fable,
  5h, and weekly grants), **Codex** (banked monthly reset credits), and
  **Antigravity** (read-only banked resets). Eligible Claude Code and Codex
  resets can be redeemed directly from the HUD behind an explicit confirmation
  alert dialog.
- **Live 5-hour limit pill in the composer.** Shows a compact two-row indicator
  with percentage used, micro progress bar, and reset countdown next to the
  composer controls for the active thread's provider and model:
  - **Claude Code:** shows the 5-hour Claude window (automatically matching a
    project-specific login when **Project Accounts** is installed).
  - **Antigravity:** switches automatically between **Gemini 5h** and
    **Claude & GPT 5h** based on the selected model.
  - Click the pill for a 1-to-1 Usage HUD popover with every window, resets,
    and a quick refresh.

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
bb usage-hud order claude-code,acp-antigravity,codex
bb usage-hud order reset
```

## Releases

See [CHANGELOG.md](CHANGELOG.md).
