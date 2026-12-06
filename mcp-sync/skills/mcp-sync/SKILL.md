---
name: mcp-sync
description: Install, add, connect, sign in to, disable or remove an MCP server for every agent provider in bb at once (Claude Code, Codex, Antigravity, Gemini CLI, Cursor) with `bb mcp-sync`. Use whenever the user asks to install or set up an MCP server, gives a link to an MCP server's docs or repo, pastes an MCP config or `claude mcp add` / `codex mcp add` line, or asks why an MCP is missing, disabled or not signed in.
---

# MCP Sync

The MCP Sync plugin keeps one shared list of MCP servers for the providers
enabled in bb and installs each one into all of them. The user sees it on the
**MCP Sync** page in the sidebar.

## Installing a server

Install through `bb mcp-sync add`, never with `claude mcp add`, `codex mcp add`,
`agy mcp add` or by editing a provider's config file: those reach one provider
only.

1. If the user gave a docs link, read the page (README, install section) and
   pick the snippet for Claude Code, Cursor, Claude Desktop or plain JSON. Any
   of these works as `--config`: a JSON block (`{"mcpServers": {...}}` or one
   server object), a Codex `[mcp_servers.x]` table, a `claude mcp add …` or
   `codex mcp add …` line, a command such as `npx -y @scope/pkg`, or the
   server URL of a remote server.
2. Prefer the remote (HTTP) server when the docs offer one: it signs in with
   OAuth and needs no local install.
3. If the server needs an API key, ask the user for it. Pass a snippet that
   contains a key through stdin so it stays out of process arguments:
   `printf '%s' '<snippet>' | bb mcp-sync add <name> --config-stdin`
   (one line of JSON).
4. Run `bb mcp-sync add <name> --config '<snippet>'`. Without `--harness` it
   installs into every enabled provider; `--harness codex,claude` limits it.
   It prints each provider's result and status, and names the servers that
   need a sign-in.
5. For a server that needs a sign-in, run `bb mcp-sync login <name>`. It opens
   the browser for each provider in turn and waits up to 5 minutes per
   provider; tell the user to finish the sign-in there. Antigravity has no
   sign-in command: the user signs in from its Agent panel → MCP Servers.
6. Tell the user the server is ready in which providers. New threads pick it
   up; a running thread needs a restart.

## Other commands

- `bb mcp-sync list` shows each server's state per provider (`connected`,
  `auth` = needs sign-in, `failed`, `disabled`, `checking`, `—` = not
  installed). `--json` prints the full snapshot.
- `bb mcp-sync install <name>` installs a known server where it is missing.
- `bb mcp-sync disable <name>` / `enable <name>` turn a server off or on
  without removing it (Claude Code: `deniedMcpServers` in its settings;
  Codex: `enabled = false`; Antigravity: `agy mcp disable`). Cursor has no
  file setting for this.
- `bb mcp-sync remove <name>` removes it from every provider and the shared
  list; with `--harness` only from those providers.

All commands take `--harness <ids>` (comma-separated) to limit providers.

## Notes

- OAuth sign-ins are per provider and cannot be copied; API keys in env and
  headers are copied with the server.
- Never print a server's env or header values back to the user.
- The plugin hides bb's "MCP server … needs you to sign in again" timeline rows
  (setting `hideSignInWarnings`). Raise a sign-in only when the task needs that
  server's tools and they are unavailable: name the server and offer
  `bb mcp-sync login <name>`.
