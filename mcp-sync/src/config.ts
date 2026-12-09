// Reads and writes each harness's user-level MCP configuration on the host.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rmdir,
  unlink,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  type ParseError,
} from "jsonc-parser/lib/esm/main.js";
import { PROJECT_HARNESSES as PROJECT_LIST } from "./contract";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import {
  fromClaude,
  fromCodex,
  fromJsonFamily,
  isDisabled,
  record,
  toClaude,
  toCodex,
  toJsonFamily,
  validName,
  type Harness,
  type McpDef,
} from "./defs";

const MAX_BYTES = 4 * 1024 * 1024;

export const HARNESS_LABELS: Record<Harness, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  gemini: "Gemini CLI",
  cursor: "Cursor",
};

export function configPath(
  harness: Harness,
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  switch (harness) {
    case "claude":
      return join(env.CLAUDE_CONFIG_DIR || home, ".claude.json");
    case "codex":
      return join(env.CODEX_HOME || join(home, ".codex"), "config.toml");
    case "antigravity":
      return join(home, ".gemini/config/mcp_config.json");
    case "gemini":
      return join(home, ".gemini/settings.json");
    case "cursor":
      return join(home, ".cursor/mcp.json");
  }
}

/** Claude Code's user settings, where `deniedMcpServers` switches servers off. */
export function claudeSettingsPath(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): string {
  return join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
}

/** Names Claude Code is told not to load (`deniedMcpServers` by name). */
export function deniedNames(settings: unknown): Set<string> {
  const list = record(settings)?.deniedMcpServers;
  const names = new Set<string>();
  if (Array.isArray(list))
    for (const item of list) {
      const name = record(item)?.serverName;
      if (typeof name === "string") names.add(name);
    }
  return names;
}

async function readJsonFile(path: string): Promise<{ content: string; value: unknown }> {
  const content = (await readBounded(path)) ?? "";
  return { content, value: content.trim() ? parseJsonFile(content) : {} };
}

export interface ConfigEntry {
  name: string;
  def: McpDef | null;
  disabled: boolean;
  /** Kept in a file inside the repository (Claude Code's `.mcp.json`). */
  shared?: boolean;
  /** A `.mcp.json` server Claude Code has not been told to load yet. */
  pending?: boolean;
}

export interface ConfigRead {
  harness: Harness;
  path: string;
  status: "loaded" | "missing" | "error";
  issue: string | null;
  entries: ConfigEntry[];
}

async function readBounded(path: string): Promise<string | null> {
  let handle;
  try {
    // O_NONBLOCK avoids hanging on a FIFO supplied as a configuration file.
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Not a regular file.");
    if (info.size > MAX_BYTES) throw new Error("File is larger than 4 MiB.");
    return (await handle.readFile()).toString("utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

function parseJsonFile(content: string): unknown {
  const errors: ParseError[] = [];
  const value = parseJsonc(content, errors, { allowTrailingComma: true });
  // Never surface parser errors: their snippets can contain credentials.
  if (errors.length) throw new Error("Could not parse this configuration.");
  return value;
}

export function entriesOf(harness: Harness, parsed: unknown): ConfigEntry[] {
  const root = record(parsed);
  if (!root) throw new Error("Could not parse this configuration.");
  const servers = record(
    harness === "codex" ? root.mcp_servers : root.mcpServers,
  );
  if (!servers) return [];
  return Object.entries(servers)
    .filter(([name]) => validName(name))
    .map(([name, raw]) => ({
      name,
      def:
        harness === "claude"
          ? fromClaude(raw)
          : harness === "codex"
            ? fromCodex(raw)
            : fromJsonFamily(raw, harness),
      disabled: isDisabled(raw),
    }));
}

export async function readConfig(
  harness: Harness,
  env: NodeJS.ProcessEnv = process.env,
  project?: string,
): Promise<ConfigRead> {
  if (project) return readProjectConfig(harness, project, env);
  const path = configPath(harness, env);
  try {
    const content = await readBounded(path);
    if (content === null)
      return { harness, path, status: "missing", issue: null, entries: [] };
    const parsed =
      harness === "codex" ? parseToml(content) : parseJsonFile(content);
    let entries = entriesOf(harness, parsed);
    if (harness === "claude" || harness === "gemini") {
      const off =
        harness === "claude"
          ? await readJsonFile(claudeSettingsPath(env))
              .then((s) => deniedNames(s.value))
              .catch(() => new Set<string>())
          : excludedNames(parsed);
      entries = entries.map((e) =>
        off.has(e.name) ? { ...e, disabled: true } : e,
      );
    }
    return { harness, path, status: "loaded", issue: null, entries };
  } catch (error) {
    return {
      harness,
      path,
      status: "error",
      issue:
        (error as NodeJS.ErrnoException).code === "EACCES"
          ? "Permission denied."
          : "Could not read or parse this configuration.",
      entries: [],
    };
  }
}

// ---------------------------------------------------------------- projects

export const PROJECT_HARNESSES: readonly Harness[] = PROJECT_LIST;

/** The file inside a project that holds its servers. */
export function projectConfigPath(harness: Harness, project: string): string | null {
  switch (harness) {
    case "claude":
      return join(project, ".mcp.json");
    case "codex":
      return join(project, ".codex", "config.toml");
    case "gemini":
      return join(project, ".gemini", "settings.json");
    case "cursor":
      return join(project, ".cursor", "mcp.json");
    case "antigravity":
      // Antigravity loads plugins from the workspace's .agents/plugins; their
      // servers show up as `project_<name>`.
      return join(project, ".agents", "plugins", AGY_PLUGIN, "mcp_config.json");
  }
}

/** Switched-off Antigravity project servers, beside the plugin's config. */
export const agyParkedPath = (path: string) =>
  join(dirname(path), "mcp-sync-disabled.json");

/** The project plugin MCP Sync keeps Antigravity's project servers in. */
export const AGY_PLUGIN = "project";

/** Creates the project plugin's manifest and keeps it out of git. */
async function ensureAgyPlugin(project: string) {
  const dir = join(project, ".agents", "plugins", AGY_PLUGIN);
  await mkdir(dir, { recursive: true });
  const manifest = join(dir, "plugin.json");
  if ((await readBounded(manifest)) === null)
    await writeFile(
      manifest,
      `${JSON.stringify(
        {
          name: AGY_PLUGIN,
          description: "MCP servers for this project, managed by MCP Sync.",
        },
        null,
        2,
      )}\n`,
    );
  await excludeFromGit(project, `/.agents/plugins/${AGY_PLUGIN}/`);
}

/** Adds a line to the repo's .git/info/exclude (shared by its worktrees). */
async function excludeFromGit(project: string, line: string) {
  const out = await run("git", ["rev-parse", "--git-common-dir"], { cwd: project });
  if (out.code !== 0) return;
  const common = out.stdout.trim();
  const path = join(isAbsolute(common) ? common : join(project, common), "info", "exclude");
  const content = (await readBounded(path).catch(() => null)) ?? "";
  if (content.split("\n").some((l) => l.trim() === line)) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${content.replace(/\s*$/, "")}${content.trim() ? "\n" : ""}${line}\n`);
}

/** Rejects a project path that is not an existing absolute folder. */
export async function checkProject(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error("A project path must be absolute.");
  const info = await stat(path).catch(() => null);
  if (!info?.isDirectory())
    throw new Error("The project's folder is missing on this machine.");
  return path;
}

const names = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/** The key of the project's block in `~/.claude.json` `projects`, if any. */
export async function claudeProjectKey(
  projects: Record<string, unknown> | null,
  project: string,
): Promise<string | null> {
  if (!projects) return null;
  if (record(projects[project])) return project;
  const real = await realpath(project).catch(() => project);
  if (record(projects[real])) return real;
  return null;
}

async function claudeProjectBlock(project: string, env: NodeJS.ProcessEnv) {
  const content = await readBounded(configPath("claude", env));
  const root = content ? record(parseJsonFile(content)) : null;
  const projects = record(root?.projects);
  const key = await claudeProjectKey(projects, project);
  return { key, block: key ? record(projects![key]) : null };
}

async function codexTrusted(project: string, env: NodeJS.ProcessEnv) {
  try {
    const content = await readBounded(configPath("codex", env));
    const projects = record(record(content ? parseToml(content) : null)?.projects);
    const real = await realpath(project).catch(() => project);
    const entry = record(projects?.[project]) ?? record(projects?.[real]);
    return entry?.trust_level === "trusted";
  } catch {
    return false;
  }
}

export async function readProjectConfig(
  harness: Harness,
  project: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigRead> {
  const path = projectConfigPath(harness, project)!;
  try {
    if (harness === "claude") {
      const { block } = await claudeProjectBlock(project, env);
      const shared = await readBounded(path);
      const denied = await readJsonFile(claudeSettingsPath(env))
        .then((s) => deniedNames(s.value))
        .catch(() => new Set<string>());
      const offLocal = new Set(names(block?.disabledMcpServers));
      const approval = await claudeApproval(project, block, env);
      const local = entriesOf("claude", { mcpServers: block?.mcpServers ?? {} }).map(
        (e) => ({ ...e, disabled: e.disabled || denied.has(e.name) || offLocal.has(e.name) }),
      );
      const fromRepo = shared
        ? entriesOf("claude", parseJsonFile(shared))
            .filter((e) => !local.some((l) => l.name === e.name))
            .map((e) => {
              const off = approval.off.has(e.name);
              const pending = !off && !approval.all && !approval.on.has(e.name);
              return {
                ...e,
                shared: true,
                pending,
                disabled: e.disabled || denied.has(e.name) || off || pending,
              };
            })
        : [];
      const entries = [...local, ...fromRepo];
      return {
        harness,
        path,
        status: block || shared !== null ? "loaded" : "missing",
        issue:
          fromRepo.length && block?.hasTrustDialogAccepted !== true
            ? "Claude Code loads the repo's .mcp.json only after you trust this folder: open Claude Code in it once."
            : null,
        entries,
      };
    }
    const content = await readBounded(path);
    const parkedContent =
      harness === "antigravity" ? await readBounded(agyParkedPath(path)) : null;
    if (content === null && parkedContent === null)
      return { harness, path, status: "missing", issue: null, entries: [] };
    const parsed =
      content === null
        ? {}
        : harness === "codex"
          ? parseToml(content)
          : parseJsonFile(content);
    let entries = entriesOf(harness, parsed);
    if (parkedContent?.trim())
      entries = [
        ...entries,
        ...entriesOf(harness, parseJsonFile(parkedContent))
          .filter((p) => !entries.some((e) => e.name === p.name))
          .map((e) => ({ ...e, disabled: true })),
      ];
    if (harness === "gemini") {
      const off = excludedNames(parsed);
      entries = entries.map((e) => (off.has(e.name) ? { ...e, disabled: true } : e));
    }
    const issue =
      harness === "codex" && entries.length && !(await codexTrusted(project, env))
        ? "Codex reads this file only once you trust the project."
        : null;
    return { harness, path, status: "loaded", issue, entries };
  } catch (error) {
    return {
      harness,
      path,
      status: "error",
      issue:
        (error as NodeJS.ErrnoException).code === "EACCES"
          ? "Permission denied."
          : "Could not read or parse this configuration.",
      entries: [],
    };
  }
}

/** Claude Code's settings files that approve or refuse `.mcp.json` servers. */
const claudeProjectSettings = (project: string) =>
  join(project, ".claude", "settings.local.json");

async function claudeApproval(
  project: string,
  block: Record<string, unknown> | null,
  env: NodeJS.ProcessEnv,
) {
  const files = await Promise.all(
    [
      claudeSettingsPath(env),
      join(project, ".claude", "settings.json"),
      claudeProjectSettings(project),
    ].map((path) =>
      readJsonFile(path)
        .then((f) => record(f.value))
        .catch(() => null),
    ),
  );
  const on = new Set(names(block?.enabledMcpjsonServers));
  const off = new Set(names(block?.disabledMcpjsonServers));
  let all = false;
  for (const file of files) {
    for (const n of names(file?.enabledMcpjsonServers)) on.add(n);
    for (const n of names(file?.disabledMcpjsonServers)) off.add(n);
    if (file?.enableAllProjectMcpServers === true) all = true;
  }
  return { on, off, all };
}

/**
 * Approves (`on`), refuses (`off`) or forgets (`null`) a `.mcp.json` server
 * in the project's `.claude/settings.local.json`, where Claude Code reads it.
 */
async function setClaudeApproval(
  project: string,
  name: string,
  state: "on" | "off" | null,
  env: NodeJS.ProcessEnv,
) {
  const path = claudeProjectSettings(project);
  const { content, value } = await readJsonFile(path);
  let next = content;
  for (const [list, want] of [
    ["enabledMcpjsonServers", state === "on"],
    ["disabledMcpjsonServers", state === "off"],
  ] as const) {
    const current = names(record(value)?.[list]);
    if (current.includes(name) === want) continue;
    const updated = want ? [...current, name] : current.filter((n) => n !== name);
    next = setJsonPath(next, [list], updated.length ? updated : undefined);
  }
  if (next !== content) {
    await mkdir(dirname(path), { recursive: true });
    await atomicWrite(path, next);
  }
  // An older refusal in ~/.claude.json would still win.
  if (state === "on")
    await setClaudeProjectList(project, "disabledMcpjsonServers", name, false, env);
}

/** Adds or removes a name in one of Claude's per-project lists. */
async function setClaudeProjectList(
  project: string,
  list: "disabledMcpServers" | "disabledMcpjsonServers" | "enabledMcpjsonServers",
  name: string,
  present: boolean,
  env: NodeJS.ProcessEnv,
) {
  const path = configPath("claude", env);
  // Read right before writing: Claude Code rewrites this file often.
  const content = (await readBounded(path)) ?? "";
  const root = content.trim() ? record(parseJsonFile(content)) : null;
  const projects = record(root?.projects);
  const key = (await claudeProjectKey(projects, project)) ?? project;
  const current = names(record(projects?.[key])?.[list]);
  const has = current.includes(name);
  if (has === present) return;
  const next = present ? [...current, name] : current.filter((n) => n !== name);
  await atomicWrite(path, setJsonPath(content, ["projects", key, list], next));
}

/** Removes `[mcp_servers.<name>]` and its sub-tables, keeping the rest as is. */
export function removeCodexServer(content: string, name: string): string {
  const lines = content.split("\n");
  const isHeader = (line: string) => /^\s*\[\[?[^\]]+\]\]?\s*(#.*)?$/.test(line);
  const owns = (line: string) => {
    if (!isHeader(line) || line.trim().startsWith("[[")) return false;
    try {
      return !!record(
        record(record(parseToml(line.replace(/#.*$/, "")))?.mcp_servers)?.[name],
      );
    } catch {
      return false;
    }
  };
  const keep: string[] = [];
  let dropping = false;
  let found = false;
  for (const line of lines) {
    if (isHeader(line)) {
      dropping = owns(line);
      found ||= dropping;
    }
    if (!dropping) keep.push(line);
  }
  if (!found) throw new Error(`Could not find ${name} in the project's Codex config.`);
  const next = `${keep.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "")}\n`;
  if (record(record(record(parseToml(next))?.mcp_servers)?.[name]))
    throw new Error(`Could not remove ${name} from the project's Codex config.`);
  return next.trim() ? next : "";
}

// ---------------------------------------------------------------- CLI helper

export function run(
  command: string,
  args: string[],
  options: {
    input?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    cwd?: string;
  } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd: options.cwd ?? homedir(),
        timeout: options.timeoutMs ?? 60_000,
        maxBuffer: 8 * 1024 * 1024,
        signal: options.signal,
        env: { ...process.env, NO_COLOR: "1" },
      },
      (error, stdout, stderr) =>
        resolve({
          code: error
            ? typeof (error as { code?: unknown }).code === "number"
              ? ((error as { code: number }).code ?? 1)
              : 1
            : 0,
          stdout: String(stdout),
          stderr: String(stderr),
        }),
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

export const BINARIES: Record<Harness, string | null> = {
  claude: "claude",
  codex: "codex",
  antigravity: "agy",
  gemini: null,
  cursor: null,
};

function cliError(harness: Harness, out: { stdout: string; stderr: string }) {
  const text = (out.stderr || out.stdout)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .trim()
    .split("\n")[0]
    ?.slice(0, 200);
  return new Error(
    `${HARNESS_LABELS[harness]} refused the change${text ? `: ${text}` : "."}`,
  );
}

// ---------------------------------------------------------------- file writes

async function atomicWrite(path: string, content: string) {
  let mode = 0o600;
  try {
    mode = (await stat(path)).mode & 0o777;
  } catch {
    /* New file. */
  }
  const tmp = join(dirname(path), `.${Date.now()}.mcp-sync.tmp`);
  await writeFile(tmp, content, { mode });
  await chmod(tmp, mode);
  await rename(tmp, path);
}

/** Appends one `[mcp_servers.<name>]` table, keeping the rest byte for byte. */
export function appendCodexServer(
  content: string,
  name: string,
  def: McpDef,
): string {
  const block = stringifyToml({ mcp_servers: { [name]: toCodex(def) } });
  const next = `${content.replace(/\s*$/, "")}${content.trim() ? "\n\n" : ""}${block.trim()}\n`;
  const servers = record(record(parseToml(next))?.mcp_servers);
  if (!servers || !record(servers[name]))
    throw new Error("Could not add the server to Codex's config.toml.");
  return next;
}

export function setJsonServer(
  content: string,
  name: string,
  value: unknown,
): string {
  const base = content.trim() ? content : "{}\n";
  const edits = modify(base, ["mcpServers", name], value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
  });
  const next = applyEdits(base, edits);
  parseJsonFile(next);
  return next;
}

// ---------------------------------------------------------------- enable/disable

/** Gemini CLI's `mcp.excluded` list. */
export function excludedNames(settings: unknown): Set<string> {
  const list = record(record(settings)?.mcp)?.excluded;
  return new Set(
    Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : [],
  );
}

function setJsonPath(content: string, path: string[], value: unknown): string {
  const base = content.trim() ? content : "{}\n";
  const next = applyEdits(
    base,
    modify(base, path, value, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
    }),
  );
  parseJsonFile(next);
  return next;
}

/** Adds or removes `{ "serverName": name }` in Claude's `deniedMcpServers`. */
export function setClaudeDenied(
  content: string,
  name: string,
  denied: boolean,
): string {
  const value = content.trim() ? parseJsonFile(content) : {};
  const list = record(value)?.deniedMcpServers;
  const current = Array.isArray(list) ? list : [];
  const others = current.filter((item) => record(item)?.serverName !== name);
  const next = denied ? [...others, { serverName: name }] : others;
  if (!denied && next.length === current.length) return content;
  // Leave no empty list behind when the last entry goes.
  return setJsonPath(content, ["deniedMcpServers"], next.length ? next : undefined);
}

/**
 * Sets `enabled` in one `[mcp_servers.<name>]` table, editing only that
 * table's lines so comments and layout elsewhere stay as they are.
 */
export function setCodexEnabled(
  content: string,
  name: string,
  enabled: boolean,
): string {
  const lines = content.split("\n");
  const isHeader = (line: string) => /^\s*\[\[?[^\]]+\]\]?\s*(#.*)?$/.test(line);
  const header = lines.findIndex((line) => {
    if (!isHeader(line) || line.trim().startsWith("[[")) return false;
    try {
      const table = record(record(record(parseToml(line.replace(/#.*$/, "")))?.mcp_servers)?.[name]);
      return !!table && Object.keys(table).length === 0;
    } catch {
      return false;
    }
  });
  if (header < 0)
    throw new Error(`Could not find ${name} in Codex's config.toml.`);
  let end = header + 1;
  while (end < lines.length && !isHeader(lines[end])) end++;
  const at = lines.findIndex(
    (line, i) => i > header && i < end && /^\s*enabled\s*=/.test(line),
  );
  if (enabled) {
    if (at >= 0) lines.splice(at, 1);
  } else if (at >= 0) lines[at] = "enabled = false";
  else lines.splice(header + 1, 0, "enabled = false");
  const next = lines.join("\n");
  const table = record(record(record(parseToml(next))?.mcp_servers)?.[name]);
  if (!table || (table.enabled === false) === enabled)
    throw new Error(`Could not change ${name} in Codex's config.toml.`);
  return next;
}

/** Cursor keeps on/off state in its own app storage, not in mcp.json. */
export const CAN_TOGGLE: Record<Harness, boolean> = {
  claude: true,
  codex: true,
  antigravity: true,
  gemini: true,
  cursor: false,
};

export async function setServerEnabled(
  harness: Harness,
  name: string,
  enabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
  project?: string,
): Promise<void> {
  if (!validName(name)) throw new Error("This server name cannot be used.");
  const read = await readConfig(harness, env, project);
  const entry = read.entries.find((e) => e.name === name);
  if (!entry)
    throw new Error(`${name} is not installed in ${HARNESS_LABELS[harness]}.`);
  if (project) return setProjectEnabled(harness, name, enabled, entry, project, env);
  switch (harness) {
    case "claude": {
      const path = claudeSettingsPath(env);
      const { content } = await readJsonFile(path);
      const next = setClaudeDenied(content, name, !enabled);
      if (next !== content) await atomicWrite(path, next);
      return;
    }
    case "codex": {
      const path = configPath(harness, env);
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(path, setCodexEnabled(content, name, enabled));
      return;
    }
    case "antigravity": {
      const out = await run("agy", ["mcp", enabled ? "enable" : "disable", name]);
      if (out.code !== 0) throw cliError(harness, out);
      return;
    }
    case "gemini": {
      const path = configPath(harness, env);
      const { content, value } = await readJsonFile(path);
      const names = excludedNames(value);
      if (enabled) names.delete(name);
      else names.add(name);
      await atomicWrite(path, setJsonPath(content, ["mcp", "excluded"], [...names]));
      return;
    }
    case "cursor":
      throw new Error("Cursor turns servers on and off in its own settings.");
  }
}


async function setProjectEnabled(
  harness: Harness,
  name: string,
  enabled: boolean,
  entry: ConfigEntry,
  project: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const path = projectConfigPath(harness, project);
  switch (harness) {
    case "claude":
      if (entry.shared) await setClaudeApproval(project, name, enabled ? "on" : "off", env);
      else
        await setClaudeProjectList(project, "disabledMcpServers", name, !enabled, env);
      return;
    case "codex": {
      const content = (await readBounded(path!)) ?? "";
      await atomicWrite(path!, setCodexEnabled(content, name, enabled));
      return;
    }
    case "antigravity": {
      // Antigravity ignores `disabled` on plugin servers, so a switched-off
      // server waits in a side file it does not read.
      const parked = agyParkedPath(path!);
      const [from, to] = enabled ? [parked, path!] : [path!, parked];
      const source = (await readBounded(from)) ?? "";
      const value = record(record(source.trim() ? parseJsonFile(source) : {})?.mcpServers)?.[name];
      if (value === undefined) return;
      const target = (await readBounded(to)) ?? "";
      await atomicWrite(to, setJsonServer(target, name, value));
      await atomicWrite(from, setJsonServer(source, name, undefined));
      await tidy(parked, project);
      return;
    }
    case "gemini": {
      const { content, value } = await readJsonFile(path!);
      const off = excludedNames(value);
      if (enabled) off.delete(name);
      else off.add(name);
      await atomicWrite(path!, setJsonPath(content, ["mcp", "excluded"], [...off]));
      return;
    }
    default:
      throw new Error(`${HARNESS_LABELS[harness]} cannot turn project servers on and off here.`);
  }
}

// ---------------------------------------------------------------- install/remove

async function clearClaudeDenied(name: string, env: NodeJS.ProcessEnv) {
  const path = claudeSettingsPath(env);
  try {
    const { content } = await readJsonFile(path);
    const next = setClaudeDenied(content, name, false);
    if (next !== content) await atomicWrite(path, next);
  } catch {
    /* Leave an unreadable settings file alone. */
  }
}

export async function installServer(
  harness: Harness,
  name: string,
  def: McpDef,
  env: NodeJS.ProcessEnv = process.env,
  project?: string,
  shared = false,
): Promise<void> {
  if (!validName(name)) throw new Error("This server name cannot be used.");
  const existing = await readConfig(harness, env, project);
  if (existing.status === "error")
    throw new Error(
      `${HARNESS_LABELS[harness]} config could not be read: ${existing.issue}`,
    );
  if (existing.entries.some((entry) => entry.name === name))
    throw new Error(
      `${name} is already installed in ${HARNESS_LABELS[harness]}.`,
    );
  if (project) return installProjectServer(harness, name, def, project, shared, env);
  switch (harness) {
    case "claude": {
      // Claude rewrites ~/.claude.json constantly; its own CLI is the safe writer.
      const out = await run(
        "claude",
        ["mcp", "add-json", "-s", "user", name, "-"],
        { input: JSON.stringify(toClaude(def)) },
      );
      if (out.code !== 0) throw cliError(harness, out);
      await clearClaudeDenied(name, env);
      return;
    }
    case "codex": {
      const path = configPath(harness, env);
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(path, appendCodexServer(content, name, def));
      return;
    }
    case "antigravity": {
      // agy keeps the Antigravity IDE's copy of the file in step.
      const value = toJsonFamily("antigravity", def, env);
      const flags: string[] = [];
      for (const [key, v] of Object.entries(
        (value.env as Record<string, string>) ?? {},
      ))
        flags.push("--env", `${key}=${v}`);
      for (const [key, v] of Object.entries(
        (value.headers as Record<string, string>) ?? {},
      ))
        flags.push("--header", `${key}: ${v}`);
      const args =
        def.transport === "stdio"
          ? [
              "mcp",
              "add",
              ...flags,
              name,
              "--",
              def.command!,
              ...(def.args ?? []),
            ]
          : ["mcp", "add", ...flags, "--type", "http", name, def.url!];
      const out = await run("agy", args);
      if (out.code !== 0) throw cliError(harness, out);
      if (def.transport === "stdio" && def.cwd) {
        const path = configPath(harness, env);
        const content = (await readBounded(path)) ?? "";
        await atomicWrite(
          path,
          setJsonServer(content, name, { ...value, disabled: false }),
        );
      }
      return;
    }
    case "gemini":
    case "cursor": {
      const path = configPath(harness, env);
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(
        path,
        setJsonServer(content, name, toJsonFamily(harness, def, env)),
      );
      return;
    }
  }
}

export async function removeServer(
  harness: Harness,
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  project?: string,
): Promise<void> {
  if (!validName(name)) throw new Error("This server name cannot be used.");
  if (project) return removeProjectServer(harness, name, project, env);
  switch (harness) {
    case "claude": {
      const out = await run("claude", ["mcp", "remove", "-s", "user", name]);
      if (out.code !== 0) throw cliError(harness, out);
      await clearClaudeDenied(name, env);
      return;
    }
    case "codex": {
      const out = await run("codex", ["mcp", "remove", name]);
      if (out.code !== 0) throw cliError(harness, out);
      return;
    }
    case "antigravity": {
      const out = await run("agy", ["mcp", "remove", name]);
      if (out.code !== 0) throw cliError(harness, out);
      return;
    }
    case "gemini":
    case "cursor": {
      const path = configPath(harness, env);
      const content = await readBounded(path);
      if (content === null) return;
      await atomicWrite(path, setJsonServer(content, name, undefined));
      return;
    }
  }
}

async function installProjectServer(
  harness: Harness,
  name: string,
  def: McpDef,
  project: string,
  shared: boolean,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const path = projectConfigPath(harness, project)!;
  switch (harness) {
    case "antigravity": {
      await ensureAgyPlugin(project);
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(path, setJsonServer(content, name, toJsonFamily(harness, def, env)));
      return;
    }
    case "claude": {
      // local: ~/.claude.json, this project only; project: the repo's .mcp.json.
      const out = await run(
        "claude",
        ["mcp", "add-json", "-s", shared ? "project" : "local", name, "-"],
        { input: JSON.stringify(toClaude(def)), cwd: project },
      );
      if (out.code !== 0) throw cliError(harness, out);
      if (shared) await setClaudeApproval(project, name, "on", env);
      else await setClaudeProjectList(project, "disabledMcpServers", name, false, env);
      return;
    }
    case "codex": {
      await mkdir(dirname(path), { recursive: true });
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(path, appendCodexServer(content, name, def));
      return;
    }
    case "gemini":
    case "cursor": {
      await mkdir(dirname(path), { recursive: true });
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(path, setJsonServer(content, name, toJsonFamily(harness, def, env)));
      return;
    }
  }
}

/**
 * Deletes a project file our removal left with nothing in it, and its
 * `.codex` / `.claude` style folder when that is empty too.
 */
async function tidy(path: string, project: string) {
  try {
    const content = (await readBounded(path))?.trim();
    if (content === undefined) return;
    if (content) {
      if (path.endsWith(".toml")) return;
      const value = record(parseJsonFile(content));
      const keys = Object.keys(value ?? {});
      const emptyServers =
        keys.length === 1 &&
        keys[0] === "mcpServers" &&
        Object.keys(record(value!.mcpServers) ?? {}).length === 0;
      if (keys.length && !emptyServers) return;
    }
    await unlink(path);
    const dir = dirname(path);
    if (dir !== project && !(await readdir(dir)).length) await rmdir(dir);
  } catch {
    /* Leave anything unexpected alone. */
  }
}

async function removeProjectServer(
  harness: Harness,
  name: string,
  project: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const path = projectConfigPath(harness, project)!;
  const read = await readProjectConfig(harness, project, env);
  const entry = read.entries.find((e) => e.name === name);
  if (!entry) return;
  switch (harness) {
    case "claude": {
      const out = await run(
        "claude",
        ["mcp", "remove", "-s", entry.shared ? "project" : "local", name],
        { cwd: project },
      );
      if (out.code !== 0) throw cliError(harness, out);
      if (entry.shared) {
        await setClaudeApproval(project, name, null, env);
        await tidy(path, project);
        await tidy(claudeProjectSettings(project), project);
      } else await setClaudeProjectList(project, "disabledMcpServers", name, false, env);
      return;
    }
    case "codex": {
      const content = (await readBounded(path)) ?? "";
      await atomicWrite(path, removeCodexServer(content, name));
      await tidy(path, project);
      return;
    }
    case "antigravity":
    case "gemini":
    case "cursor": {
      if (harness === "antigravity") {
        const parked = agyParkedPath(path);
        const held = await readBounded(parked);
        if (held !== null) {
          await atomicWrite(parked, setJsonServer(held, name, undefined));
          await tidy(parked, project);
        }
      }
      const content = await readBounded(path);
      if (content !== null) {
        await atomicWrite(path, setJsonServer(content, name, undefined));
        await tidy(path, project);
      }
      if (
        harness === "antigravity" &&
        (await readBounded(path)) === null &&
        (await readBounded(agyParkedPath(path))) === null
      ) {
        // The plugin held only these servers: take it away with them.
        const dir = dirname(path);
        await unlink(join(dir, "plugin.json")).catch(() => {});
        for (const d of [dir, dirname(dir), dirname(dirname(dir))])
          if (!(await readdir(d).catch(() => ["x"])).length)
            await rmdir(d).catch(() => {});
      }
      return;
    }
  }
}
