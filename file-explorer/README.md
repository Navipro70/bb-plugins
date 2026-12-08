# File Explorer

A Cursor / VS Code style file tree for the thread's workspace, in bb's side
panel.

<img src="../screenshots/file-explorer/tree.png" width="440" alt="File Explorer tree with Seti icons and git colors" />

- **Files** in the side panel's Actions list (the `+` tab) opens the tree of
  the thread's workspace: folders first, natural name order, `.gitignore`d
  entries dimmed, and `.git` and `.DS_Store` hidden, as VS Code does. The
  header shows the folder and its current branch.
- **Files** is on the New thread screen too, before the thread exists: it
  follows the composer's project and environment. A reused environment shows
  its folder; a project checkout, a new worktree or another new environment
  shows the project's folder on the selected machine (a new worktree starts
  from it, which the tree notes).
- Seti file icons, the same set Cursor and VS Code ship by default.
- Git colors and letters: modified (`M`), added (`A`), untracked (`U`),
  deleted, renamed and conflicted files, with a dot on folders that contain
  changes. The status refreshes every few seconds while the window is
  visible, and the open folders reload when files appear or disappear.
- Click a file to preview it next to the tree, with bb's own file preview
  (syntax highlighting, Markdown, Raw, Open in editor). Drag the divider to
  resize the tree. In a narrow panel, and on double-click, the file opens as
  a regular bb file tab instead.
- Keyboard: arrows move and open or close folders, Enter opens.
- The expanded folders, the previewed file and the tree width are remembered
  per environment.

## Limits

The tree reads folders with Node's `fs` and `git` on the bb server's own
machine, so it covers project checkouts and worktrees on this computer. A
thread whose environment lives on another machine shows an error instead, and
the New thread screen shows nothing while the selected machine is one still
to be created.
A folder lists at most 5000 entries.

## Development

```sh
npm ci
bb plugin install .
bb plugin dev
npm run typecheck
npm test
```

`npm run update-seti` refreshes the vendored icon font and map in `lib/` from
VS Code's `theme-seti` extension.

## Credits

The file icons are [Seti UI](https://github.com/jesseweed/seti-ui) by Jesse
Weed, as packaged in VS Code's `theme-seti` extension, under the MIT license.
See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## Releases

See [CHANGELOG.md](./CHANGELOG.md).
