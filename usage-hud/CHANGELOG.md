# Changelog

## 0.1.1

- Replace the wide ring pill in the composer with a compact two-row indicator
  (window + percentage, micro bar, and reset countdown).
- Reuse the Usage HUD card 1-to-1 in the composer click popover and shorten
  `Claude & GPT` row labels to `Claude/GPT` so they fit without truncation.
- Cache usage snapshots across server KV and client localStorage with
  stale-while-revalidate updates: existing limits stay visible immediately on
  open and only the refresh button spins while refreshing.

## 0.1.0

- Collect Antigravity 5-hour and weekly quotas for Gemini and Claude & GPT
  models via `agy usage --json` and publish them over `provider-usage.v1`.
- Add a sidebar footer usage card with a one-click provider visibility filter
  and a matching Settings section.
- Add a live contextual 5-hour quota ring pill inside thread and new-thread
  composers with a full-breakdown popover.
- Add `bb usage-hud status|hide|show` CLI commands and bundled agent skill.
