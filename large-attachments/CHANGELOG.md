# Changelog

## 0.1.0 (2026-12-08)

- First release: files over BB's 35 MB attachment limit, dropped, pasted or
  picked in a composer, are saved on the BB machine and attached as a local
  file path instead of being rejected.
- `bb large-attachments status` and `clean`; day folders older than 30 days
  are removed every 6 hours.
