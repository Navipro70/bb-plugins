# Changelog

## 0.1.7 (2026-12-24)

- An MCP Sync icon in the sidebar footer opens the page.

## 0.1.6 (2026-12-09)

- Antigravity sign-in: Sign in opens Antigravity's CLI (`agy`) in Terminal,
  in the project's folder for a project server, with the steps to sign in
  from `/mcp`. Before, it only showed a hint about a panel the CLI doesn't
  have.
- Antigravity status: a remote server that answers 401 counts as connected
  when Antigravity has a saved sign-in for it, instead of always "Sign in".

## 0.1.5 (2026-12-09)

- Antigravity in the project view: a project's servers go into a project
  plugin, `.agents/plugins/project/`, which Antigravity loads from the
  workspace (its tools show as `project_<name>`). The folder is kept out of
  git through `.git/info/exclude`. Disable moves a server to a side file,
  since Antigravity ignores `disabled` on plugin servers.

## 0.1.4 (2026-12-09)

- **Project servers**: chips at the top of the page switch to a project's own
  MCP servers, with the same matrix, provider tabs, add, sign-in, disable and
  remove. A project's New thread page links to it with a server count.
- Add a server to one project from a snippet, copy one in from the global
  list, or share Claude Code's copy through the repo's `.mcp.json`.
- `.mcp.json` servers Claude Code has not approved show **Not approved**;
  **Enable** approves them in `.claude/settings.local.json`.
- `--project <name|id|folder|.>` on every CLI command and a new
  `bb mcp-sync projects`; the skill tells agents when a server belongs to one
  project.

## 0.1.3 (2026-12-06)

- **Add MCP** on the page and `bb mcp-sync add`: paste a server's install
  snippet (JSON, Codex TOML, `claude mcp add` / `codex mcp add`, a command or
  a URL) and it is installed into every provider at once. A docs link can be
  handed to an agent from the page.
- Disable and enable a server per provider or everywhere (Claude Code
  `deniedMcpServers`, Codex `enabled = false`, `agy mcp disable`, Gemini CLI
  `mcp.excluded`), plus a Disabled section in each provider tab.
- **Sign in everywhere** for a server that needs a sign-in in several
  providers, and `bb mcp-sync login <name>`.
- New CLI commands `login`, `disable`, `enable`, `remove`; the skill now tells
  agents to install MCPs through MCP Sync.
- Row details no longer show command lines and env names. "Differs from
  library" is now **own setup**, with **Use shared setup** and **Share this
  setup**.
- A Codex wrapper that launches Claude Code's own entry no longer counts as a
  different setup, and never replaces a real definition in the library.

## 0.1.2 (2026-12-05)

- Hides bb's "MCP server … needs you to sign in again" rows in thread
  timelines. The new **Hide sign-in warnings in threads** setting (on by
  default) brings them back.

## 0.1.1 (2026-12-05)

- Listed on the BB marketplace: category Agents & providers, a screenshot
  of the All MCPs page.

## 0.1.0 (2026-12-05)

- First release: one MCP library across the providers enabled in bb (Claude
  Code, Codex, Antigravity, Gemini CLI, Cursor), with status per provider,
  one-click install into a provider or everywhere, Install all missing,
  removal everywhere, browser sign-in for Claude Code and Codex, and
  `bb mcp-sync list` / `install`.
