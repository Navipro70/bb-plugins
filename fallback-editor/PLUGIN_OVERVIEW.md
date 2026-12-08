## What you get

Edit any UTF-8 text file that falls through to BB's read-only preview —
dotfiles like `.env`, `.env.local`, and `.zshrc`, extensionless files like
`Dockerfile` and `Makefile`, shell scripts without an extension, and text files
outside the thread's workspace.

- Files already claimed by BB's built-in **File Editor** (`monaco-editor`) keep
  opening in Monaco untouched.
- Any other live UTF-8 file up to 8 MB gets an **Edit** button in the preview
  bar, `Cmd/Ctrl+S` saving, `Reload`, and compare-and-swap conflict detection
  (`Keep disk version` / `Save my edits` / `Undo`) so agent edits are never
  overwritten silently.
- Binary files (video, audio, images, PDFs), git-ref snapshots, and synthetic
  snippets stay read-only automatically.

## How it works

The plugin registers an `experimental_sourceCodeRenderer`. When BB's read-only
file preview renders text, the plugin checks on the host via `bb.sdk.files`
whether that path exists on disk as UTF-8 and matches the previewed SHA-256.
Only matching live files show the **Edit** control; everything else delegates
straight to BB's native `<Original />` renderer.
