// Reads and writes each harness's user-level MCP configuration on the host.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { chmod, open, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  type ParseError,
} from "jsonc-parser/lib/esm/main.js";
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
): Promise<ConfigRead> {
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

// ---------------------------------------------------------------- CLI helper

export function run(
  command: string,
  args: string[],
  options: { input?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd: homedir(),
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
): Promise<void> {
  if (!validName(name)) throw new Error("This server name cannot be used.");
  const read = await readConfig(harness, env);
  if (!read.entries.some((e) => e.name === name))
    throw new Error(`${name} is not installed in ${HARNESS_LABELS[harness]}.`);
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
): Promise<void> {
  if (!validName(name)) throw new Error("This server name cannot be used.");
  const existing = await readConfig(harness, env);
  if (existing.status === "error")
    throw new Error(
      `${HARNESS_LABELS[harness]} config could not be read: ${existing.issue}`,
    );
  if (existing.entries.some((entry) => entry.name === name))
    throw new Error(
      `${name} is already installed in ${HARNESS_LABELS[harness]}.`,
    );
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
): Promise<void> {
  if (!validName(name)) throw new Error("This server name cannot be used.");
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
