# MCP Sync

One shared MCP library for the agent providers enabled in bb: see where each
server is installed and working, and install it anywhere in one click.

Each provider keeps its own MCP config, so the same server lives two or
three times, configured a little differently each time, and a sign-in that
works in one provider is missing in another. MCP Sync shows every server
once, across the providers you enabled in Settings → Providers.

## What you get

- An **MCP Sync** page in the sidebar.
- **All MCPs**: one row per server and one column per provider, with its
  state there: Connected, Sign in, Failed, Disabled, or an **Install** button.
  Row actions install the server into every provider that lacks it, or remove
  it from every provider and the library. Open a row for the shared
  definition (command or URL with secrets masked, env and header names) and
  per-provider actions: remove, **Use library version** to overwrite a copy
  that differs, or **Make this the library version**.
- **A tab per provider**: Working, then Installed, not working (sign-in
  needed, failed, disabled), then In the library, not installed, with
  **Install all missing**. Servers switched off in every provider are left out
  of that bulk install. The Claude Code tab also lists what its plugins,
  claude.ai connectors and project scope bring; they are read-only here.
- **Sign in** runs `claude mcp login` or `codex mcp login`, which opens the
  browser; **Sign in to N** goes through every server that needs it, one after
  the other. Antigravity has no sign-in command: sign in from its MCP panel.
- **Quiet threads**: bb's "MCP server … needs you to sign in again" rows
  are hidden from thread timelines, since the MCP Sync page already shows
  which servers need a sign-in. Turn this off with the **Hide sign-in
  warnings in threads** setting
  (`bb plugin config mcp-sync set hideSignInWarnings false`).
- `bb mcp-sync list [--json]` and
  `bb mcp-sync install <name> [--harness <id>]` for agents and scripts.

## Supported providers

| bb provider | MCP config | Writes through |
| --- | --- | --- |
| Claude Code (`claude-code`) | `~/.claude.json` (`$CLAUDE_CONFIG_DIR`) | `claude mcp add-json -s user`, `claude mcp remove -s user` |
| Codex (`codex`) | `~/.codex/config.toml` (`$CODEX_HOME`) | a `[mcp_servers.<name>]` table appended to the file, `codex mcp remove` |
| Antigravity (any provider id with `antigravity`) | `~/.gemini/config/mcp_config.json` | `agy mcp add`, `agy mcp remove` (agy also updates the IDE's copy) |
| Gemini CLI (`*gemini*`) | `~/.gemini/settings.json` | in-place JSON edit |
| Cursor (`*cursor*`) | `~/.cursor/mcp.json` | in-place JSON edit |

The list of providers comes from bb (`providers.list()`): enabled providers
available on the server machine, in your saved order. Other enabled providers
are named under the page as not synced yet.

## The library

The library is `library.json` in the plugin's host data directory (mode
0600, since definitions carry credentials). It holds one definition per
server name:

- A server seen in any provider is added, taken from the first provider in
  your provider order that has it. That provider becomes its origin, and the
  entry follows the origin's config while the origin has the server.
- Removing a server from one provider keeps it in the library, so it shows as
  not installed there. **Remove from all** removes it from every provider and
  the library.
- Definitions are stored in Claude Code's shape: a variable passed through from
  the environment is `${NAME}`. Codex `env_vars`, `bearer_token_env_var` and
  `env_http_headers` map to and from that shape. For JSON configs that do not
  expand `${NAME}` (Antigravity, Gemini CLI, Cursor), a reference is resolved
  from the host's environment when it is set.

Credentials in `env` and headers are copied with a server. OAuth tokens are
not: each provider registers its own OAuth client, so a token from one
provider does not work in another. Use **Sign in** instead.

## Connection status

- Claude Code: `claude mcp list` (about 20 seconds; it starts every server).
- Codex: `codex mcp list --json` for OAuth state, and an MCP `initialize`
  handshake for the rest, run with the environment Codex gives stdio servers.
- Antigravity, Gemini CLI, Cursor: an MCP `initialize` handshake.

Checks run in the background after each scan and change; the page updates
as they finish. Identical servers are probed once per check.

## Privacy

Only names, transports, masked command lines or URLs, and env and header
names reach the page. Values stay on the host and are passed only to the
server and the provider CLIs. Parser errors are never shown, since their
snippets can hold secrets.

## Requirements

- The provider CLIs on the BB host: `claude`, `codex`, `agy`.
- BB 0.51 and plugin SDK 0.6.216 or newer.

## Credits

Based on [MCP Manager](https://github.com/sankalpaacharya/bb-mcp-manager)'s
config reader, handshake probe and sign-in runner.

## Development

```sh
npm ci
npm test
npm run typecheck
bb plugin build
bb plugin install . --yes
```

## Releases

See [CHANGELOG.md](./CHANGELOG.md).
