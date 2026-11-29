## What you get

Attach iPhone photos and other images BB cannot use yet. HEIC/HEIF, AVIF,
TIFF and BMP files you drag, paste or pick in the composer are converted to
JPEG (PNG when the image has an alpha channel) before they upload, so the
timeline shows them and the agent can read them.

## Steps aside on its own

For each format, the first upload goes to BB unchanged. Once BB converts a
format itself, the plugin leaves it alone for good, and
`bb image-convert status` tells you when you can remove the plugin.

## Requirements

The BB server must run on a Mac: conversion uses macOS `sips`. Nothing leaves
the machine.
