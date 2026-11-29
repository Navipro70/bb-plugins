---
name: image-convert
description: Check which image formats the Image Convert plugin still converts for BB attachments (HEIC, AVIF, TIFF, BMP) with `bb image-convert status`. Use when a user asks why a HEIC or other photo attachment fails or arrives as JPEG, or whether the plugin can be removed.
---

# Image Convert

The Image Convert plugin converts HEIC/HEIF, AVIF, TIFF and BMP attachments
to JPEG (PNG when the image has an alpha channel) in the BB app before they
upload. It uses macOS `sips` on the BB server.

## Commands

| Command | Effect |
| --- | --- |
| `bb image-convert status` | Per format: `converted by Image Convert`, or `bb converts it itself` with the date the plugin saw that. |
| `bb image-convert status --json` | The same as `{ sips, families: [{ family, label, handledBy, nativeSince }] }`. |

## Notes

- Only uploads from the BB app go through the plugin. `bb thread --image`
  and `bb project attachment upload` reach BB unchanged; convert those files
  yourself first, for example `sips -s format jpeg in.heic --out out.jpg`.
- When every format reports `bb converts it itself`, tell the user they can
  run `bb plugin remove image-convert`.
- `bb plugin logs image-convert` lists each conversion and failure.
