# Background Tray

A [bb](https://getbb.app) plugin that puts live subagent metadata (model,
reasoning effort, context fill, numbered plan steps with a visual progress bar,
and human status updates) and readable background shell commands (description,
purpose, origin, quiet/stuck detection, and Stop — with raw shell code tucked
away) right above the thread composer.

<img src="../screenshots/background-tray/settings.png" width="680" alt="Background Tray configuration in BB Settings" />

## Features

- **Subagent rows**: resolved model + reasoning effort (`Opus 5.5 · high`),
  live context tokens and fill percentage, step counter (`1/3`) from
  `background_tray_progress` (any provider) or `TaskCreate` / `TodoWrite`,
  current human status, elapsed time, and inline **Stop**.
- **Expandable subagent plan**: visual progress bar (`33%`), numbered step list
  with green `Done`, amber `In progress`, and `Pending` badges. Without a live
  report, steps come from the task brief, and for Claude Code subagents their
  progress is estimated from the files and commands the subagent touches
  (**Estimated from activity**). Plus a concise human progress note and a
  compact model/reasoning/context footer.
- **Background command rows**: clean description without raw shell noise, amber
  `quiet Nm` badge when silent past the configured threshold, elapsed time, and
  inline **Stop**.
- **Expandable command details**: why the command is running (from the agent's
  surrounding explanation), origin (main agent or parent subagent), silence
  duration, output tail when present, and a collapsed **Show shell command**
  toggle with **Copy**.
- **No duplicate native card**: hides BB's built-in background tasks card above
  the composer by default (toggleable in plugin settings).
- **Bounded height & independent scroll**: caps the expanded tray at 50% of the
  window height (configurable `20–80%`) with its own scroll area, a pinned tray
  header, sticky headers on expanded rows, and a **Collapse all** button.
- **Agent tools and CLI**: `background_tray_progress`, `background_tray_list`,
  `background_tray_stop`, and `bb background-tray list|stop`.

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
  agents and subagents to track multi-step plans and clean up obsolete
  background commands.
- `maxHeightPercent` (default `50`, range `20–80`): cap the expanded tray height
  as a percentage of the window height; overflowing tasks scroll inside the
  tray.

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
