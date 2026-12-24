# MCP Sync

One shared MCP library for the agent providers enabled in bb: see where each
server is installed and working, and install it anywhere in one click.

<img src="../screenshots/mcp-sync/all-mcps.png" width="760" alt="MCP Sync showing servers across Claude Code, Codex, and Antigravity" />

Each provider keeps its own MCP config, so the same server lives two or
three times, configured a little differently each time, and a sign-in that
works in one provider is missing in another. MCP Sync shows every server
once, across the providers you enabled in Settings → Providers.

## What you get

- An **MCP Sync** page, opened from its icon in the sidebar footer or from the
  sidebar navigation.
- **Add MCP**: paste what a server's docs say to install (a JSON config
  block, a Codex `[mcp_servers.x]` table, a `claude mcp add …` or
  `codex mcp add …` line, a command such as `npx -y pkg`, or the server URL),
  pick providers, and it is installed into all of them at once. With only a
  docs link, **Ask an agent** opens a new thread that reads the page and
  installs the server the same way.
- **All MCPs**: one row per server and one column per provider, with its
  state there: Connected, Sign in, Failed, Disabled, or an **Install** button.
  Row actions sign in everywhere it is needed, turn the server off or on in
  every provider, install it where it is missing, or remove it from every
  provider and the shared list. Open a row for per-provider actions: install,
  sign in, disable or enable, remove. A copy marked **own setup** starts the
  server differently from the shared setup: **Use shared setup** replaces it,
  **Share this setup** makes it the one new installs use.
- **A tab per provider**: Working, then Installed, not working (sign-in
  needed or failed), Disabled, and Not installed here, with **Install all
  missing**. Servers switched off in every provider are left out of that bulk
  install. The Claude Code tab also lists what its plugins, claude.ai
  connectors and project scope bring; they are read-only here.
- **Sign in** runs `claude mcp login` or `codex mcp login`, which opens the
  browser; **Sign in to N** goes through every server that needs it, one after
  the other. Antigravity has no sign-in command: Sign in opens its CLI (`agy`)
  in Terminal, where `/mcp` → the server → Sign in finishes it. The status
  then comes from Antigravity's saved sign-in, not from a bare handshake.
- **Disable** keeps a server installed but switched off: `deniedMcpServers`
  in Claude Code's `settings.json`, `enabled = false` in Codex,
  `agy mcp disable` in Antigravity, `mcp.excluded` in Gemini CLI. Cursor
  keeps this in its own app, so it has no toggle here.
- **Quiet threads**: bb's "MCP server … needs you to sign in again" rows
  are hidden from thread timelines, since the MCP Sync page already shows
  which servers need a sign-in. Turn this off with the **Hide sign-in
  warnings in threads** setting
  (`bb plugin config mcp-sync set hideSignInWarnings false`).
- **Project servers**: the chips at the top switch from the global list to a
  project's own servers, with the same page (add, sign in, disable, remove)
  for servers only that project's agents load. The New thread page of a
  project shows how many it has and opens that view. **Add MCP** there can
  also copy a server in from the global list, and **Share via the repo**
  puts Claude Code's copy in the repo's `.mcp.json` instead of this machine
  only. A `.mcp.json` server Claude Code has not approved shows **Not
  approved**; **Enable** approves it in `.claude/settings.local.json`.
- An agent skill and a `bb mcp-sync` command, so an agent asked to install an
  MCP installs it into every provider:

  | Command | Does |
  | --- | --- |
  | `bb mcp-sync list [--json]` | each server's state per provider |
  | `bb mcp-sync add [name] --config '<snippet>'` | add from an install snippet (`--config-stdin` for keys) |
  | `bb mcp-sync login <name>` | browser sign-in in each provider that needs it |
  | `bb mcp-sync install <name>` | install a known server where it is missing |
  | `bb mcp-sync disable <name>` / `enable <name>` | switch it off or on |
  | `bb mcp-sync remove <name>` | remove it everywhere and from the shared list |
  | `bb mcp-sync projects` | bb projects and how many servers each keeps |

  Every command takes `--harness claude,codex,…` to limit providers and
  `--project <name|id|folder|.>` to work on one project's servers.

## Supported providers

| bb provider | MCP config | Writes through |
| --- | --- | --- |
| Claude Code (`claude-code`) | `~/.claude.json` (`$CLAUDE_CONFIG_DIR`) | `claude mcp add-json -s user`, `claude mcp remove -s user` |
| Codex (`codex`) | `~/.codex/config.toml` (`$CODEX_HOME`) | a `[mcp_servers.<name>]` table appended to the file, `codex mcp remove` |
| Antigravity (any provider id with `antigravity`) | `~/.gemini/config/mcp_config.json` | `agy mcp add`, `agy mcp remove` (agy also updates the IDE's copy) |
| Gemini CLI (`*gemini*`) | `~/.gemini/settings.json` | in-place JSON edit |
| Cursor (`*cursor*`) | `~/.cursor/mcp.json` | in-place JSON edit |

Project servers live in the project's folder: Claude Code in
`~/.claude.json` under the folder (`claude mcp add-json -s local`) or the
repo's `.mcp.json` (`-s project`), approvals and refusals in
`.claude/settings.local.json`; Codex in `.codex/config.toml` (read only in a
trusted project); Gemini CLI in `.gemini/settings.json`; Cursor in
`.cursor/mcp.json`; Antigravity in a project plugin,
`.agents/plugins/project/mcp_config.json` (kept out of git through
`.git/info/exclude`; its tools show as `project_<name>`, and a switched-off
server waits in `mcp-sync-disabled.json` beside it, since Antigravity ignores
`disabled` there). Removing the last
server deletes a file MCP Sync left empty.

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
  not installed there. **Remove all** removes it from every provider and the
  library.
- Some Codex setups launch a server through a Python wrapper that reads Claude
  Code's own entry. Such a copy counts as the same server, and a real
  definition always wins over it in the library.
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

Only names, transports and states reach the page; command lines, env and
headers stay on the host. Values stay on the host and are passed only to the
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
