# Fallback Editor

A [bb](https://getbb.app) plugin that lets you edit any UTF-8 text file that
falls through to BB's read-only preview — dotfiles like `.env`, `.env.local`,
and `.zshrc`, extensionless files like `Dockerfile` and `Makefile`, and live
host files outside the thread's workspace.

<img src="../screenshots/fallback-editor/editor.png" width="520" alt="Fallback Editor editing a .env file in BB's right panel" />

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

## How it works

BB's built-in **File Editor** (`monaco-editor`) claims ~86 extensions, while
files whose extension is empty (`.env`, `Dockerfile`, `Makefile`, scripts
without an extension) or unclaimed (`.env.local`) fall through to BB's
read-only file preview.

**Fallback Editor** registers `experimental_sourceCodeRenderer`, probes whether
the previewed path is a live writable UTF-8 file (<= 8 MB) matching the
previewed SHA-256, and adds an **Edit** toggle with `Cmd/Ctrl+S` save and CAS
conflict detection. Binary files (video, audio, images, PDFs), git snapshots,
and snippets stay untouched on BB's native `<Original />` renderer.

## Development

```sh
npm run typecheck
npm test
npm run build
```
