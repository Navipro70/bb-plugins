---
name: background-tray
description: Inspect active background commands and subagents in the current BB thread, report numbered subagent plan steps, and stop stale or obsolete background commands cleanly.
---

# Background Tray

Use `background_tray_list` (or `bb background-tray list`) to inspect active
background agents and background shell commands in the current thread:

- For **subagents**: shows model, reasoning effort, live context fill, numbered
  step progress, and current task status.
- For **background commands**: shows what the command does and why it was
  started, who launched it, runtime, silence duration since last output, a
  `[POSSIBLY STUCK]` marker when quiet past the threshold, and latest output.

## Subagent step tracking

When delegating a multi-step task to a subagent:

1. Include a concise numbered step list (3–6 steps under a `Steps` heading) in
   the brief.
2. Ask the subagent to report those steps with `background_tray_progress`:
   once at the start, then after each step, keeping the current step
   `in_progress` and finished steps `completed`. The tool may be deferred; in
   Claude Code the subagent loads it with ToolSearch
   `select:mcp__bb-bridge__background_tray_progress`. Do not ask for
   `TodoWrite`: subagents here do not have it.

Inside a subagent, report your own steps the same way. When several subagents
run at once, pass `task` (your task's short description) so the tray can tell
them apart.

When a subagent never reports, the tray estimates progress through the brief's
steps from the files and commands the subagent touches (Claude Code only) and
labels it **Estimated from activity**.

## Background command descriptions & cleanup

When starting a background command, give it a clear description explaining what
it does and why it is running. Before ending a turn when background commands
are running, or when a command looks hung:

1. Call `background_tray_list` (or run `bb background-tray list`).
2. Check each command's purpose, silence time, and last output.
3. Stop finished, hung, or no-longer-needed commands cleanly with
   `background_tray_stop` (or `bb background-tray stop <itemId>`).
4. Leave running any dev server or preview server the user asked to keep open.
