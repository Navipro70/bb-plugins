## What you get

One list of MCP servers for every agent provider you enabled in bb: Claude
Code, Codex, Antigravity, and also Gemini CLI and Cursor. Each server shows
once, with its state in each provider: connected, needs sign-in, failed,
disabled, or not installed.

- **All MCPs**: one row per server and one column per provider. Install a
  server into a provider with one click, or into every provider that lacks
  it. A mark shows where a provider's copy differs from the shared version.
- **A tab per provider**: working servers first, then installed ones that
  fail or need sign-in, then library servers it does not have yet, with
  **Install all missing**. For Claude Code it also lists what its plugins and
  claude.ai connectors bring.
- **Sign in** opens the provider's own browser sign-in for a remote server
  (Claude Code and Codex); **Sign in to N** walks through all of them.
- **Quiet threads**: hides bb's "MCP server … needs you to sign in again"
  rows in thread timelines (a setting turns this off).

## How the library works

The library fills itself from each provider's user-level MCP config and
keeps every server it has seen, so a server removed from one provider can be
installed again. API keys in `env` and headers travel with a server; OAuth
sign-ins belong to each provider. Only the providers enabled in Settings →
Providers appear.

## Requirements

The provider CLIs (`claude`, `codex`, `agy`) on the BB host. The library
stays on that machine.
