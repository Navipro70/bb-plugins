# Navipro Plugins

[bb](https://getbb.app) plugins by [Navipro70](https://github.com/Navipro70),
plus the marketplace catalog that serves them.

## Use this repository as a marketplace

```sh
bb marketplace add git:https://github.com/Navipro70/bb-plugins.git@main
bb plugin install serve-sim@navipro-plugins
bb plugin install project-rail@navipro-plugins
bb plugin install project-accounts@navipro-plugins
bb plugin install file-explorer@navipro-plugins
bb plugin install image-convert@navipro-plugins
bb plugin install mcp-sync@navipro-plugins
bb plugin install background-tray@navipro-plugins
bb plugin install usage-hud@navipro-plugins
bb plugin install fallback-editor@navipro-plugins
bb plugin install large-attachments@navipro-plugins
```

`bb marketplace refresh navipro-plugins` re-reads the catalog; it never
installs or updates a plugin on its own. The catalog tracks `main`, so
`bb plugin update <id>` follows this repository's latest commit.

## Plugins

### [Simulator (serve-sim)](./serve-sim)

A live, interactive iOS Simulator in the thread's side panel, streamed by
[serve-sim](https://github.com/EvanBacon/serve-sim). **Annotate** in its
toolbar freezes the screen in place: click an element of your Expo or React
Native app, write a note, and the agent gets it as a composer pill with the
element's `testID`, frame, and a marked screenshot. Needs a Mac with Xcode,
Node.js, and idb for Annotate.

<img src="./screenshots/serve-sim/panel.png" width="440" alt="Simulator (serve-sim) panel in BB" />

### [Project Rail](./project-rail)

An icon per project in the sidebar's left rail. Click one to focus the thread
list on that project, Cmd/Ctrl-click to start a thread there; drag to reorder,
right-click to hide an icon or give the project a home page.

<img src="./screenshots/project-rail/rail.png" width="340" alt="Project Rail icons in the BB sidebar" />

### [Project Accounts](./project-accounts)

Give some projects their own Claude or Codex login while the Account Pooler
serves the rest, and see which account serves each thread, with its usage
windows, in the thread header. Needs the Account Pooler.

### [File Explorer](./file-explorer)

A Cursor / VS Code style tree of the thread's workspace in the side panel:
Seti file icons, git colors and letters, ignored files dimmed, and a file
preview beside the tree. Open it from **Files** in the panel's Actions list.

<img src="./screenshots/file-explorer/tree.png" width="440" alt="File Explorer tree with Seti icons and git colors" />

### [Thread Ports](./thread-ports)

Every dev server a thread started, named after that thread: a **Ports** panel
in the sidebar footer and a segment above the composer, with Open, Copy, Stop,
a LAN address for phones, and a jump to the thread. Knows the exact thread
from the `BB_THREAD_ID` each agent process inherits.

<img src="./screenshots/thread-ports/panel.png" width="320" alt="Thread Ports panel in the BB sidebar footer" />

### [Image Convert](./image-convert)

Attach iPhone photos in BB: HEIC/HEIF, AVIF, TIFF and BMP attachments are
converted to JPEG or PNG with macOS `sips` before upload. It steps aside for
each format once BB converts it itself, and `bb image-convert status` says
when to remove it. (Headless converter — no side-panel UI.)

### [Large Attachments](./large-attachments)

Attach files over BB's 35 MB limit, such as long screen recordings: they are
saved on the BB machine and the composer gets a link to the file, so the
agent reads it from disk instead of hitting "over the 35MB attachment limit".

### [MCP Sync](./mcp-sync)

One MCP library for the providers enabled in bb (Claude Code, Codex,
Antigravity, Gemini CLI, Cursor): each server once, with its state per
provider, one-click install into a provider or everywhere, Install all
missing, and browser sign-in. API keys in env and headers travel with a
server.

<img src="./screenshots/mcp-sync/all-mcps.png" width="760" alt="MCP Sync showing servers across Claude Code, Codex, and Antigravity" />

### [Background Tray](./background-tray)

Live model, reasoning effort, context fill, step progress, and recent activity
for every running subagent right above the composer, plus expandable background
commands with full command line, caller, live output tail, quiet/stuck
detection, and **Stop**. Also exposes `bb background-tray` and agent tools so
agents can inspect and cleanly stop obsolete background commands.

<img src="./screenshots/background-tray/settings.png" width="680" alt="Background Tray configuration in BB Settings" />

### [Usage HUD](./usage-hud)

Local Antigravity 5-hour and weekly quotas (Gemini and Claude & GPT via
`agy usage --json`, no Keychain access), a filterable sidebar usage card where
you can hide providers you do not use (such as Codex), and a live 5-hour quota
ring inside the thread and new-thread composer tailored to the active provider
and model.

<img src="./screenshots/usage-hud/popover.png" width="320" alt="Usage HUD sidebar popover showing Claude Code and Antigravity quotas" />

<img src="./screenshots/usage-hud/composer-pill.png" width="560" alt="Live 5-hour quota pill inside the BB composer" />

### [Code Editor](./fallback-editor) (`fallback-editor`)

Edit every text file in BB the VS Code way — no Edit button, `Cmd/Ctrl+S`
saves — in panel tabs, inline previews, and dotfiles like `.env`. On save it
runs the project's own formatter and linter (Prettier, Biome, ESLint `--fix`,
ruff, gofmt, rustfmt, …) and shows lint problems in the gutter.

<img src="./screenshots/fallback-editor/editor.png" width="560" alt="Code Editor: a JS file saved with prettier and eslint, an ESLint warning in the gutter" />

## Layout

- `marketplace.json` is the v2 marketplace document bb reads.
- `<plugin-id>/` holds one plugin, with its own `package.json`, docs, and
  `CHANGELOG.md`.
- `screenshots/<plugin-id>/` holds the catalog screenshots.

## Releases

Each plugin has its own version, in `<plugin-id>/package.json`, its own
history, in `<plugin-id>/CHANGELOG.md`, and its own release tags,
`<plugin-id>/v<version>`, so tags never collide between plugins.

1. In every pull request that changes what a plugin ships (its code, styles,
   manifest, or runtime dependencies), raise that plugin's patch version by
   one with `npm version patch --no-git-tag-version` in its directory. A pull
   request that changes two plugins raises both. Tests, docs, and dev tooling
   alone don't need a new version.
2. In the same pull request, add the new version at the top of the plugin's
   `CHANGELOG.md`, with the date and what changed for the people who use it.
3. When the pull request merges, the
   [Release tags](./.github/workflows/release-tags.yml) workflow tags the new
   commit on `main` as `<plugin-id>/v<version>`.

Never move or delete a pushed tag: BB records the commit behind each tag and
reports a moved tag as a failed security check. Fix a bad release with the
next version.
