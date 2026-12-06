## What you get

- **Antigravity 5h & 7d quotas.** Reads Gemini and Claude & GPT five-hour and
  weekly windows through `agy usage --json` without accessing macOS Keychain,
  and publishes them over BB's `provider-usage.v1` contract.
- **Per-provider visibility filter.** Hide providers you do not use (such as
  Codex) in one click from the filter menu in the sidebar usage card or in
  plugin settings.
- **Contextual 5-hour limit pill in the composer.** A compact quota ring and
  countdown right inside the thread and new-thread composer that adapts to your
  active provider and model (Claude Code 5h, Antigravity Gemini 5h, or
  Antigravity Claude & GPT 5h). Click it to inspect all windows or refresh.
- **CLI support.** Inspect quotas or toggle hidden providers from the terminal
  with `bb usage-hud status`, `bb usage-hud hide <id>`, and
  `bb usage-hud show <id>`.

## Requirements

- BB 0.51 or newer.
- A signed-in `agy` CLI on the primary host for Antigravity quotas. Other
  providers are discovered automatically from any installed `provider-usage.v1`
  plugin.
