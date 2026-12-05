## What you get

A richer tray above the composer for every running background agent and
background shell command in the open thread.

- **Subagents at a glance.** Each running subagent shows its resolved model and
  reasoning effort (for example `Opus 5.5 · high`), live context fill (`167k
  17%`, tinted amber at 70%+ and red at 85%+), step progress (`2/4`) or current
  tool call, elapsed time, and **Stop**.
- **Expandable subagent details.** Click any subagent row for its agent name
  and type, model, reasoning effort, context and output/thinking token counts,
  live step checklist (`TodoWrite` / `TaskCreate` / `TaskUpdate`), and recent
  tool calls.
- **Background commands with stale detection.** Each running command shows its
  description, elapsed time, a `quiet Nm` amber pill once it stops producing
  output past your threshold (default 5 minutes), and **Stop**. Expand a row to
  see the full shell command (with **Copy**), who started it (main agent or a
  specific subagent), time since last output, and the latest lines of output.
- **One tray, no duplicate.** Hides BB's built-in background tasks card by
  default (`hideNativeTray` setting) so only Background Tray sits above the
  composer.
- **Agent tools and CLI.** `bb background-tray list|stop` and the
  `background_tray_list` / `background_tray_stop` tools let agents inspect
  quiet or stuck background commands and stop obsolete ones cleanly. An
  optional instruction snippet guides lead agents and subagents to track
  multi-step work with todos.

## How it works

The server queries BB's `experimental_backgroundTasks` API and correlates each
task with the thread's event stream (`delegation` and `commandExecution` items)
to find the full command line, caller, and output file. A host worker on the
thread's machine reads Claude Code's `agent-*.meta.json` and `agent-*.jsonl`
files (cached by size and mtime) for model, reasoning effort, live context
tokens, and steps, and tails background command `.output` files for live output
and silence time. Nothing leaves the machine.

## Requirements

- BB 0.51 or newer (uses `experimental_backgroundTasks` and composer banners).
- Model, effort, live context fill, and `TodoWrite` steps read Claude Code's
  local subagent files; other providers still show task descriptions, live BB
  events, and **Stop**.
