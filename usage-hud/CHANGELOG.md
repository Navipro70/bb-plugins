# Changelog

## 0.1.3

- Persist provider limit reset snapshots in plugin KV storage (`resets-cache.v1`)
  so reloads and server restarts keep resets visible immediately instead of
  blanking out.
- Stop invalidating cached resets on every `thread.idle` event, increase reset
  cache TTL to 15 minutes, stagger Claude Code reset fetches after usage window
  fetches, and automatically retry in the background after Anthropic HTTP 429
  rate limits.

## 0.1.2

- Add drag-and-drop handles (and keyboard arrow reordering) to the **Visible
  providers** filter popover and Settings list so you can control provider tab
  and section order, persisted via the `providerOrder` setting and
  `bb usage-hud order <ids|reset>`.
- Display available usage limit reset credits per provider across Claude Code
  (Full, Fable, 5h, and weekly `cedar_ember` grants), Codex (banked monthly
  rate-limit reset credits), and Antigravity (`banked_resets` from
  `agy usage --json`).
- Add one-click **Reset** actions for Claude Code and Codex credits guarded by
  a confirmation alert dialog showing which windows will be cleared, remaining
  count, and expiration date before any credit is consumed.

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
