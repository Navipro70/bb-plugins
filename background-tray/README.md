# Background Tray

A [bb](https://getbb.app) plugin that puts live subagent metadata (model,
reasoning effort, context fill, steps, and recent activity) and inspectable
background shell commands (full command, origin, live output tail, stale
detection, and Stop) right above the thread composer.

## Features

- **Subagent rows**: resolved model + reasoning effort (`Opus 5.5 · high`),
  live context tokens and fill percentage, step counter (`2/4`) from
  `TodoWrite` / `TaskCreate`, latest tool call fallback, elapsed time, and
  inline **Stop**.
- **Expandable subagent drawer**: agent name/type, exact model ID, reasoning
  effort, context/output/thinking tokens, full step checklist with progress
  bar, and recent tool calls.
- **Background command rows**: description, full shell command preview, amber
  `quiet Nm` badge when silent past the configured threshold, elapsed time, and
  inline **Stop**.
- **Expandable command drawer**: full shell command with **Copy**, origin (main
  agent or parent subagent), silence duration, output size, and ANSI-stripped
  output tail.
- **No duplicate native card**: hides BB's built-in background tasks card above
  the composer by default (toggleable in plugin settings).
- **Agent tools and CLI**: `background_tray_list`, `background_tray_stop`, and
  `bb background-tray list|stop` let agents inspect active background commands
  and cleanly stop obsolete or hung ones.

## Install

```sh
bb marketplace add git:https://github.com/Navipro70/bb-plugins.git@main
bb plugin install background-tray@navipro-plugins
```

Or install directly from a local checkout:

```sh
cd background-tray
npm ci
bb plugin install .
```

## Settings

Configure in **Settings -> Installed plugins -> Background Tray** or with
`bb plugin config background-tray`:

- `hideNativeTray` (default `true`): hide BB's built-in background tasks card
  above the composer while Background Tray is enabled.
- `staleMinutes` (default `5`, range `1–120`): mark a silent background command
  as possibly stuck after this many minutes without new output.
- `stepInstructions` (default `true`): inject short instructions guiding lead
  agents and subagents to track multi-step tasks with todos and clean up
  obsolete background commands.

## CLI

```sh
bb background-tray list [--thread <id>] [--json]
bb background-tray stop <itemId> [--thread <id>] [--json]
```

## Development

```sh
npm ci
npm run typecheck
npm test
npm run build
```

## Releases

See [CHANGELOG.md](./CHANGELOG.md).
