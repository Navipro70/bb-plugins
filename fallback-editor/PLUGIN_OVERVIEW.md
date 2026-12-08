## What you get

A code editor that works the way VS Code does, everywhere BB shows a text file:
the file is always editable, `Cmd/Ctrl+S` saves it, and the project's own
formatter and linter run on save.

- **One editor everywhere.** Panel tabs for code and config files, inline
  previews (such as File Explorer's), and files BB's built-in editor never
  claims — `.env`, `.env.local`, `.zshrc`, `Dockerfile`, `Makefile`,
  extensionless scripts, files outside the workspace. No Edit button.
- **Format on save with the project's tools.** Biome, dprint or Prettier for
  JS/TS/CSS/JSON/Markdown/YAML/HTML; ESLint `--fix` after it; ruff (or black)
  for Python; gofmt, rustfmt, swiftformat, shfmt, stylua, clang-format and
  `terraform fmt`. A tool runs only when the project has it (its config file or
  its binary in `node_modules/.bin` / `.venv`), so nothing changes in repos
  that don't use one. Files no formatter covers follow `.editorconfig`
  (trailing whitespace, final newline). `Shift+Alt+F` formats without saving.
- **Lint problems in the gutter.** What ESLint leaves after `--fix` shows as
  markers with hover messages.
- **Safe with agents.** A clean buffer follows edits made on disk; a dirty one
  gets a "changed on disk" notice instead of a silent overwrite, and every
  save is compare-and-swap.
- Search (`Cmd+F`), multiple cursors, folding, bracket matching and syntax
  highlighting in BB's current code theme, for ~80 languages.

Diffs, git snapshots and binary files stay on BB's own read-only view.
BB's built-in **File Editor** (Monaco) stays available under **Open with**.

## Settings

`bb plugin config fallback-editor`:

- **Format on save** (on) — run the project's formatter before writing.
- **Apply linter fixes on save** (on) — run ESLint / Biome check / ruff check
  autofix and show the problems left.
