---
name: background-tray
description: Inspect active background commands and subagents in the current BB thread, track multi-step subagent progress, and stop stale or obsolete background commands cleanly.
---

# Background Tray

Use `background_tray_list` (or `bb background-tray list`) to inspect active
background agents and background shell commands in the current thread:

- For **subagents**: shows model, reasoning effort, live context fill, step
  progress (`TodoWrite` / `TaskCreate`), and latest tool call.
- For **background commands**: shows the full command line, who started it,
  runtime, silence duration since last output, a `[POSSIBLY STUCK]` marker when
  quiet past the configured threshold, and the latest output lines.

## Subagent step tracking

When delegating a multi-step task to a subagent:

1. Include a concise numbered step list (3–6 steps) in the brief.
2. Ask the subagent to mirror those steps in `TodoWrite` (or `TaskCreate` /
   `TaskUpdate`), keeping the current step `in_progress` and finished steps
   `completed`.

## Cleaning up hung or obsolete background commands

Before ending a turn when background commands are running, or when a command
looks hung:

1. Call `background_tray_list` (or run `bb background-tray list`).
2. Check each command's full shell line, silence time, and last output lines.
3. Stop finished, hung, or no-longer-needed commands cleanly with
   `background_tray_stop` (or `bb background-tray stop <itemId>`).
4. Leave running any dev server or preview server the user asked to keep open.
