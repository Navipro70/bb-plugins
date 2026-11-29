# Changelog

## 0.1.0 (2026-11-29)

- First release: HEIC/HEIF, AVIF, TIFF and BMP attachments are converted to
  JPEG, or PNG when the image has an alpha channel, with macOS `sips` before
  BB uploads them.
- For each format, the plugin steps aside once BB converts it itself, and
  `bb image-convert status` reports which formats it still handles.
