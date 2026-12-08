# Changelog

## 0.2.0 — 2026-12-08

- Always-editable CodeMirror editor instead of the Edit/Save toggle:
  `Cmd/Ctrl+S` saves, `Shift+Alt+F` formats, search, multi-cursor, folding,
  and highlighting in BB's code theme for ~80 languages.
- Also a `fileOpener` for code and config files, so panel tabs (`.ts`, `.js`,
  `.py`, `.sh`, …) and inline previews (File Explorer) use the same editor;
  BB's Monaco stays under Open with.
- Format and lint on save with the project's own tools through a new `bb.host`
  entry: Biome, dprint, Prettier, ESLint `--fix` (problems shown in the
  gutter), ruff/black, gofmt, rustfmt, swiftformat, shfmt, stylua,
  clang-format, terraform fmt; `.editorconfig` whitespace rules otherwise.
  Settings: Format on save, Apply linter fixes on save.
- A clean buffer follows edits made on disk; a dirty one gets a conflict
  notice instead of a silent overwrite.
- Display name is now **Code Editor**; the plugin id stays `fallback-editor`.

## 0.1.0 — 2026-12-08

- Initial release: edit any live UTF-8 text file that falls through to BB's
  read-only preview (`.env`, `.env.local`, `Dockerfile`, `Makefile`,
  extensionless scripts, and host files) with `Cmd/Ctrl+S` save and
  compare-and-swap conflict protection.
