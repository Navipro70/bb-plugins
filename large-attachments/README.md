# Large Attachments

Attach files over BB's 35 MB limit: they are saved on the BB machine and the
composer gets a link to the file instead.

BB's composer refuses any file over 35 MB before it uploads it ("… is
47.6MB, over the 35MB attachment limit"). That blocks screen recordings and
videos a model could read natively. This plugin saves such a file on disk and
attaches its absolute path, so the agent reads it from there.

## What you get

- Drag, paste, or pick a file over 35 MB in any composer (a thread, New
  thread, a queued message) and it shows up as an attachment, with a short
  "Saving …" line above the composer while it is copied.
- Smaller files in the same drop or paste upload to BB as before.
- The agent gets a local-file attachment with the absolute path. ACP agents
  (Antigravity and others) receive it as a `file://` resource link.
- `bb large-attachments status [--json]` shows the folder, file count and
  size; `bb large-attachments clean` removes day folders older than 30 days
  now.

## How it works

- `app.tsx` adds an invisible probe to every composer (a composer action that
  renders a hidden `<span>`). It maps each `form[data-promptbox]` to that
  composer's `useComposer()` handle.
- A content script listens on `window` in the capture phase for `drop`,
  `paste` and the file input's `change`, before the composer does. When an
  event carries a file over 36,700,160 bytes inside a known composer, it
  takes the large files out: the small ones go on to BB in a replayed event
  (or a trimmed file list), and the large ones are streamed to the plugin's
  `POST /files` route.
- `server.ts` writes the body to
  `~/.bb/plugin-data/large-attachments/files/<yyyy-mm-dd>/<id>/<name>` and
  answers the path, size and the machine's host id. The composer then gets
  `{ type: "localFile", path, hostId }` through `useComposer().replace`.
- A background schedule removes day folders older than 30 days every 6
  hours.
- BB's `local` plugin routes accept only `application/json` on POST, a header
  that forces a CORS preflight. The upload sends the raw bytes under that
  header; the route streams them to disk and never parses them.

## Requirements

- Threads that run on the BB server's machine. BB rejects a local path for a
  thread on another machine ("… is on another machine; upload the file to use
  it here").
- BB 0.51 and plugin SDK 0.6.216 or newer.

## Development

```sh
npm ci
npm test
npm run typecheck
bb plugin build
bb plugin install . --yes
```

## Releases

See [CHANGELOG.md](./CHANGELOG.md).
