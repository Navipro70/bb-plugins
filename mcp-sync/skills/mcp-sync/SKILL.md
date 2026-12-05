---
name: mcp-sync
description: See and sync MCP servers across the agent providers enabled in bb (Claude Code, Codex, Antigravity, Gemini CLI, Cursor) with the MCP Sync plugin.
---

# MCP Sync

MCP Sync keeps one shared MCP library for the providers enabled in bb
(Settings → Providers) and shows where each server is installed and working.
The user manages it on the **MCP Sync** page in the sidebar.

- `bb mcp-sync list` prints every library server with its state per provider
  (`connected`, `auth`, `failed`, `disabled`, `unknown`, `—` for not
  installed). `--json` returns the full snapshot.
- `bb mcp-sync install <name>` installs a library server into every enabled
  provider that lacks it; `--harness <claude|codex|antigravity|gemini|cursor>`
  targets one.

The library lives on the host in the plugin's data directory and fills itself
from each provider's user-level MCP config. Env values and headers (API keys)
are copied with a server; OAuth sign-ins are not, so ask the user to press
**Sign in** on the page (or run `claude mcp login <name>` /
`codex mcp login <name>`). Never print a server's env or header values.

The plugin hides bb's "MCP server … needs you to sign in again" timeline rows
(setting `hideSignInWarnings`, on by default). So raise a sign-in only when
the task needs that server's tools and they are unavailable: name the server
and say how to sign in.
