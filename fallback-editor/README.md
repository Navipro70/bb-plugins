# Code Editor (`fallback-editor`)

A [bb](https://getbb.app) plugin that makes every text file in BB editable the
VS Code way: no Edit button, `Cmd/Ctrl+S` saves, and the project's own
formatter and linter (Prettier, Biome, ESLint, ruff, gofmt, …) run on save.

<img src="../screenshots/fallback-editor/editor.png" width="600" alt="Code Editor in BB's right panel: a JS file just saved, formatted by prettier and eslint, with an ESLint warning in the gutter" />

## Install

```sh
bb marketplace add git:https://github.com/Navipro70/bb-plugins.git@main
bb plugin install fallback-editor@navipro-plugins
```

Or from a local checkout:

```sh
cd fallback-editor
npm ci
bb plugin install .
```

After installing or updating, reload BB's window (`Cmd+R`) so file tabs pick
up the new opener.

## What it does

- **Panel tabs** (`fileOpener`): code and config files (`.ts`, `.js`, `.json`,
  `.py`, `.sh`, `.go`, `.rs`, `.swift`, `.yaml`, `.toml`, `.env`, …) open in a
  CodeMirror editor. BB picks a community opener over the built-in Monaco
  **File Editor** automatically; Monaco stays under **Open with**. Markdown and
  HTML keep BB's rendered preview.
- **Inline previews** (`experimental_sourceCodeRenderer`): wherever BB shows a
  read-only preview of a live file — File Explorer's preview pane, `.env`,
  `.env.local`, `.zshrc`, `Dockerfile`, `Makefile`, extensionless scripts,
  files outside the workspace — the same editor replaces it when the previewed
  text matches the file on disk (SHA-256). Diffs, git snapshots and binary
  files stay read-only.
- **Save** (`Cmd/Ctrl+S`): format → compare-and-swap write. A clean buffer
  follows edits made on disk (agents, git); a dirty one shows a notice with
  **Load disk version** / **Keep mine and save**. `Shift+Alt+F` formats
  without saving.

## Format and lint on save

The plugin ships a `bb.host` entry that runs on the machine holding the file
and uses the tools the project already has. Nothing runs in a project that
doesn't configure it.

| Files | Tool | Runs when |
|---|---|---|
| JS/TS, JSON, CSS, GraphQL | Biome (`check --write` / `format`) | `biome.json(c)` up the tree |
| JS/TS, JSON, Markdown, TOML, CSS, YAML | dprint | `dprint.json` up the tree |
| JS/TS, JSON, CSS/SCSS/Less, Vue/Svelte/Astro, GraphQL, Markdown, YAML, HTML | Prettier | `node_modules/.bin/prettier` up the tree, or a Prettier config + `prettier` on PATH |
| JS/TS, Vue/Svelte/Astro | ESLint `--fix` (after the formatter) | an ESLint config + `node_modules/.bin/eslint` |
| Python | ruff `check --fix` + `format`, or black | `[tool.ruff]` / `ruff.toml`, or `[tool.black]` |
| Go / Rust | gofmt / rustfmt (crate edition) | on PATH |
| Swift / shell / Lua / C-family | swiftformat / shfmt / stylua / clang-format | their config file + binary |
| Terraform | `terraform fmt` / `tofu fmt` | on PATH |
| anything else | `.editorconfig` trailing whitespace and final newline | an `.editorconfig` applies |

ESLint's remaining problems show in the gutter. A tool that fails (a syntax
error, a broken config) doesn't block the save: the file is written as typed
and the status pill says what failed.

Settings (`bb plugin config fallback-editor`): **Format on save**, **Apply
linter fixes on save** — both on by default.

## Development

```sh
npm run typecheck
npm test
npm run build
```
