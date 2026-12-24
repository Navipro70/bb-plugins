## What you get

One list of MCP servers for every agent provider you enabled in bb: Claude
Code, Codex, Antigravity, and also Gemini CLI and Cursor. Each server shows
once, with its state in each provider: connected, needs sign-in, failed,
disabled, or not installed.

- **Add MCP**: paste the install snippet from a server's docs (JSON, a
  `claude mcp add` line, a command or a URL) and it is installed into every
  provider at once. With only a docs link, an agent reads the page and does
  it for you.
- **All MCPs**: one row per server and one column per provider. Install,
  sign in, switch off or remove a server in one provider or in all of them.
- **A tab per provider**: working servers first, then the ones that fail or
  need sign-in, the disabled ones, and the ones it does not have yet, with
  **Install all missing**. For Claude Code it also lists what its plugins and
  claude.ai connectors bring.
- **Sign in** opens the provider's own browser sign-in for a remote server
  (Claude Code and Codex); **Sign in to N** walks through all of them.
- **For agents**: a skill and `bb mcp-sync add / login / disable / remove`,
  so "install this MCP" from any agent lands in every provider, or in one
  project with `--project`.
- **Project servers**: switch to one project's own MCP servers and manage
  them the same way; its New thread page shows how many it has.
- **In the sidebar footer**: an icon that opens the page from anywhere.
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
