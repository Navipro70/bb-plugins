# Changelog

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
