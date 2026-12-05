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
    return {
      harness,
      path,
      status: "loaded",
      issue: null,
      entries: entriesOf(harness, parsed),
    };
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

// ---------------------------------------------------------------- install/remove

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
