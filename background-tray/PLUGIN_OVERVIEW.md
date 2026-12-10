## What you get

A richer tray above the composer for every running background agent and
background shell command in the open thread.

- **Subagents at a glance.** Each running subagent shows its resolved model and
  reasoning effort (for example `Opus 5.5 · high`), live context fill (`167k
  17%`, tinted amber at 70%+ and red at 85%+), step progress (`1/3`) or current
  human status, elapsed time, and **Stop**.
- **Visual plan progress on expand.** Click any subagent row for a progress bar
  and numbered step list (`1. … Done`, `2. … In progress`, `3. … Pending`)
  populated from `background_tray_progress` calls by subagents of any
  provider, or from `TaskCreate`/`TaskUpdate` and `TodoWrite`. Without a live
  report it falls back to the numbered plan in the subagent's brief; for Claude
  Code subagents it estimates progress through that plan from the files and
  commands the subagent touches — without raw tool-call noise.
- **Background commands: what and why first.** Each running command shows its
  clean description, elapsed time, a `quiet Nm` amber pill once it stops
  producing output past your threshold (default 5 minutes), and **Stop**.
  Expand a row to see why the agent started it, who started it, silence time,
  and any output; the raw shell command stays tucked behind a **Show shell
  command** toggle.
- **One tray, no duplicate.** Hides BB's built-in background tasks card by
  default (`hideNativeTray` setting) so only Background Tray sits above the
  composer.
- **Bounded height with independent scroll.** Caps the expanded tray at 50% of
  the window height (`maxHeightPercent`, `20–80%`) so the chat stays visible and
  the tray header stays reachable to collapse. Expanded rows keep sticky headers
  while scrolling, and **Collapse all** folds every open detail panel in one
  click.
- **Agent tools and CLI.** `bb background-tray list|stop`,
  `background_tray_list`, `background_tray_stop`, and
  `background_tray_progress` let agents report structured steps and stop
  obsolete or hung background commands cleanly.

## How it works

The server queries BB's `experimental_backgroundTasks` API and correlates each
task with the thread's event stream (`delegation`, `commandExecution`, and
surrounding agent notes) to find the caller, purpose, and output file. A host
worker on the thread's machine reads Claude Code's `agent-*.meta.json` and
`agent-*.jsonl` files (cached by size and mtime) for model, reasoning effort,
live context tokens, plan steps, and human status updates, and tails background
command `.output` files for live output and silence time. Nothing leaves the
machine.

## Requirements

- BB 0.51 or newer (uses `experimental_backgroundTasks` and composer banners).
- Model, effort, live context fill, and estimated step progress read Claude
  Code's local subagent files. Steps reported with `background_tray_progress`
  show for every provider; other providers also show task descriptions, live
  status, and **Stop**.
