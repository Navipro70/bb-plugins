# Image Convert

Attach HEIC, AVIF, TIFF and BMP images in BB: they are converted to JPEG or
PNG before upload, so the timeline shows them and the agent can read them.

BB refuses HEIC photos ("HEIC images are not supported. Convert the image to
JPEG or PNG before attaching it.") and keeps AVIF, TIFF and BMP as they are,
which neither its renderer nor the providers read in full. This plugin is a
stopgap until BB converts them itself
([get-bb/bb#1670](https://github.com/get-bb/bb/issues/1670),
[get-bb/bb#8349](https://github.com/get-bb/bb/pull/8349)).

## What you get

- Drag, paste, or pick an iPhone photo, and the composer gets `IMG_0001.jpg`
  instead of an error. An image with an alpha channel becomes a PNG.
- It covers every upload the BB app makes through its attachment route, in
  the thread composer and the New thread composer alike.
- `bb image-convert status [--json]` shows, per format, whether this plugin or
  BB itself converts it.

## Steps aside once BB converts on its own

For each format, the first upload in a window goes to BB unchanged. If BB
answers with a JPEG, PNG, GIF or WebP, BB already converts that format: the
plugin never touches it again, records it, logs a warning, and
`bb image-convert status` reports it. When every format shows **bb converts
it itself**, remove the plugin with `bb plugin remove image-convert`.

If BB rejects the upload or stores the original format, the plugin converts
the file and uploads the converted copy; later uploads of that format are
converted first. The copy BB stored as-is is unowned and BB reclaims it.

## How it works

- `app.ts` registers a content script that wraps `window.fetch`. It matches
  only `POST /api/v1/projects/<id>/attachments` with a single `file` field of
  a HEIC/HEIF, AVIF, TIFF or BMP type (or such an extension with an empty or
  `application/octet-stream` type). Every other request passes through.
- It posts the file as base64 JSON to the plugin's `/convert` HTTP route.
  `server.ts` runs macOS `sips` (`-s format jpeg` at quality 90, or `png`
  when `sips -g hasAlpha` says yes) in a temporary directory and returns the
  bytes with the new name.
- If conversion fails, the original upload's answer is kept, or a 400 that
  names the reason replaces BB's generic rejection.

## Requirements

- The BB server runs on macOS (it needs `/usr/bin/sips`). Clients can be any
  BB app or browser connected to it.
- BB 0.50 and plugin SDK 0.6.157 or newer.

## Development

```sh
npm ci
npm test
npm run typecheck
bb plugin build
bb plugin install . --yes
```
