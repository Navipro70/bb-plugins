# Changelog

## 0.1.2 — 2026-12-10

- Capped expanded tray height at 50% of the window (`maxHeightPercent` setting,
  range `20–80`) with an independent scrollable task list so long agent plans
  and command lists never obstruct the chat or push the tray header off-screen.
- Kept the tray header pinned at the top, added sticky row headers on expanded
  agents and commands so you can collapse a row while scrolled through its
  details, and added a one-click **Collapse all** button in the header whenever
  any rows are expanded.

## 0.1.1 — 2026-12-06

- Replaced raw subagent tool/bash lists with structured numbered plan steps,
  status badges (`Done`, `In progress`, `Pending`), a visual progress bar, and
  concise human progress updates.
- Added the `background_tray_progress` agent tool and automatic fallback
  extraction of numbered task plans from subagent briefs (`Tasks` / `Steps` /
  `Plan` / `Задачи` / `Шаги` / `План`).
- Simplified background command rows to show description and purpose ("why it
  is running", extracted from the surrounding agent explanation) while hiding
  raw shell code behind a collapsible **Show shell command** toggle.

## 0.1.0 — 2026-12-05

- Initial release: composer tray for running background agents (model,
  reasoning effort, live context fill, `TodoWrite`/`TaskCreate` step progress,
  recent tool activity, Stop) and background shell commands (full command with
  Copy, caller attribution, live output tail, silence/stale badge, Stop).
- Optional setting (`hideNativeTray`, on by default) to hide BB's duplicate
  built-in background tasks card above the composer.
- Added `bb background-tray list|stop`, `background_tray_list` /
  `background_tray_stop` agent tools, and optional step-tracking /
  command-hygiene instructions.
