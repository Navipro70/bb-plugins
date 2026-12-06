// Turns whatever the user pastes from an MCP server's install docs into
// definitions: a JSON config block, a Codex TOML table, a `claude mcp add` /
// `codex mcp add` line, a plain command, or a server URL.
import { parse as parseToml } from "smol-toml";
import {
  clean,
  fromClaude,
  fromCodex,
  fromJsonFamily,
  record,
  validName,
  type McpDef,
} from "./defs";

export interface ParsedServer {
  /** The name the snippet gives the server, if any. */
  name: string | null;
  def: McpDef;
}

/** Splits a shell command line, honouring quotes and backslashes. */
export function shellSplit(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < line.length)
        current += line[++i];
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (ch === "\\" && i + 1 < line.length) {
      const next = line[++i];
      if (next !== "\n") current += next;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || current) out.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
      started = true;
    }
  }
  if (quote) throw new Error("The command has an unclosed quote.");
  if (started || current) out.push(current);
  return out;
}

function fromAnyJson(raw: unknown): McpDef | null {
  const entry = record(raw);
  if (!entry) return null;
  if (entry.serverUrl || entry.httpUrl) return fromJsonFamily(entry);
  return fromClaude(entry);
}

const looksLikeServer = (value: unknown) => {
  const entry = record(value);
  return (
    !!entry &&
    ["command", "url", "serverUrl", "httpUrl"].some(
      (key) => typeof entry[key] === "string",
    )
  );
};

function parseJson(text: string): ParsedServer[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    try {
      // Docs often show only `"name": { … }` without the outer braces.
      value = JSON.parse(`{${text.replace(/,\s*$/, "")}}`);
    } catch {
      throw new Error("This looks like JSON but could not be parsed.");
    }
  }
  const root = record(value);
  if (!root) throw new Error("Expected a JSON object.");
  if (looksLikeServer(root)) {
    const def = fromAnyJson(root);
    return def ? [{ name: null, def }] : [];
  }
  const servers =
    record(root.mcpServers) ??
    record(root.servers) ??
    record(record(root.mcp)?.servers) ??
    root;
  const out: ParsedServer[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!looksLikeServer(raw)) continue;
    const def = fromAnyJson(raw);
    if (def) out.push({ name, def });
  }
  return out;
}

function parseToml_(text: string): ParsedServer[] {
  let value: unknown;
  try {
    value = parseToml(text);
  } catch {
    throw new Error("This looks like TOML but could not be parsed.");
  }
  const servers = record(record(value)?.mcp_servers);
  if (!servers) return [];
  const out: ParsedServer[] = [];
  for (const [name, raw] of Object.entries(servers)) {
    const def = fromCodex(raw);
    if (def) out.push({ name, def });
  }
  return out;
}

function urlDef(url: string, headers?: Record<string, string>): McpDef {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    throw new Error("Only http and https server URLs are supported.");
  return clean({
    transport: /\/sse\/?$/.test(parsed.pathname) ? "sse" : "http",
    url,
    headers,
  });
}

const pair = (value: string, sep: string): [string, string] | null => {
  const at = value.indexOf(sep);
  return at > 0 ? [value.slice(0, at).trim(), value.slice(at + 1).trim()] : null;
};

/** `claude mcp add [flags] <name> <commandOrUrl> [args…]`. */
function parseClaudeAdd(tokens: string[]): ParsedServer {
  const env: Record<string, string> = {};
  const headers: Record<string, string> = {};
  let transport: string | null = null;
  const rest: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") {
      rest.push(...tokens.slice(i + 1));
      break;
    }
    const [flag, inline] = t.startsWith("--") ? t.split(/=(.*)/s) : [t];
    const value = () => inline ?? tokens[++i] ?? "";
    if (flag === "--transport" || flag === "-t") transport = value();
    else if (flag === "--scope" || flag === "-s") value();
    else if (flag === "--env" || flag === "-e") {
      const kv = pair(value(), "=");
      if (kv) env[kv[0]] = kv[1];
    } else if (flag === "--header" || flag === "-H") {
      const kv = pair(value(), ":");
      if (kv) headers[kv[0]] = kv[1];
    } else if (flag === "--callback-port" || flag === "--client-id") value();
    else if (flag === "--client-secret") continue;
    else rest.push(t);
  }
  const [name, target, ...args] = rest;
  if (!name || !target)
    throw new Error("`claude mcp add` needs a name and a command or URL.");
  if (transport === "http" || transport === "sse" || /^https?:\/\//.test(target))
    return {
      name,
      def: clean({
        ...urlDef(target, Object.keys(headers).length ? headers : undefined),
        ...(transport === "sse" ? { transport: "sse" as const } : {}),
      }),
    };
  return {
    name,
    def: clean({ transport: "stdio", command: target, args, env }),
  };
}

/** `codex mcp add <name> [--env K=V] [--url U] [--bearer-token-env-var V] -- cmd args`. */
function parseCodexAdd(tokens: string[]): ParsedServer {
  const env: Record<string, string> = {};
  let name: string | null = null;
  let url: string | null = null;
  let bearer: string | null = null;
  let command: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") {
      command = tokens.slice(i + 1);
      break;
    }
    const [flag, inline] = t.startsWith("--") ? t.split(/=(.*)/s) : [t];
    const value = () => inline ?? tokens[++i] ?? "";
    if (flag === "--env") {
      const kv = pair(value(), "=");
      if (kv) env[kv[0]] = kv[1];
    } else if (flag === "--url") url = value();
    else if (flag === "--bearer-token-env-var") bearer = value();
    else if (!name) name = t;
    else command.push(t);
  }
  if (!name) throw new Error("`codex mcp add` needs a server name.");
  if (url)
    return {
      name,
      def: urlDef(
        url,
        bearer ? { Authorization: `Bearer \${${bearer}}` } : undefined,
      ),
    };
  const [cmd, ...args] = command;
  if (!cmd) throw new Error("`codex mcp add` needs a command after `--`.");
  return { name, def: clean({ transport: "stdio", command: cmd, args, env }) };
}

function parseCommand(text: string): ParsedServer[] {
  const tokens = shellSplit(text.replace(/\\\r?\n/g, " "));
  if (!tokens.length) return [];
  const head = tokens.slice(0, 3).join(" ");
  if (/^claude mcp add(-json)?$/.test(head)) {
    if (tokens[2] === "add-json") {
      const rest = tokens.slice(3).filter((t, i, all) => {
        if (t === "--scope" || t === "-s") return false;
        if (i > 0 && (all[i - 1] === "--scope" || all[i - 1] === "-s"))
          return false;
        return true;
      });
      const [name, json] = rest;
      const def = json ? fromAnyJson(JSON.parse(json)) : null;
      if (!name || !def) throw new Error("Could not read `claude mcp add-json`.");
      return [{ name, def }];
    }
    return [parseClaudeAdd(tokens.slice(3))];
  }
  if (head === "codex mcp add") return [parseCodexAdd(tokens.slice(3))];
  if (/^(gemini|agy|antigravity) mcp add$/.test(head))
    return [parseClaudeAdd(tokens.slice(3))];
  // A bare command, with optional leading `KEY=value` assignments.
  const env: Record<string, string> = {};
  let start = 0;
  while (start < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[start])) {
    const kv = pair(tokens[start], "=")!;
    env[kv[0]] = kv[1];
    start++;
  }
  const [command, ...args] = tokens.slice(start);
  if (!command) return [];
  return [
    { name: null, def: clean({ transport: "stdio", command, args, env }) },
  ];
}

/** Guesses a server name from a package or URL when the snippet has none. */
export function suggestName(def: McpDef): string {
  const tidy = (s: string) =>
    s
      .toLowerCase()
      .replace(/^@[^/]+\//, "")
      .replace(/@[^@]*$/, "")
      .replace(/[-_]?mcp[-_]?(server)?|server[-_]?mcp/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  if (def.transport !== "stdio") {
    try {
      const host = new URL(def.url ?? "").hostname.split(".");
      const core = host.filter((p) => !["www", "mcp", "api"].includes(p));
      return tidy(core.length > 1 ? core[core.length - 2] : (core[0] ?? "")) || "server";
    } catch {
      return "server";
    }
  }
  const pkg = (def.args ?? []).find(
    (a) => !a.startsWith("-") && !/^(run|x|exec|dlx)$/.test(a),
  );
  return tidy(pkg ?? def.command ?? "") || "server";
}

/**
 * Reads a pasted snippet. `name` overrides the snippet's own name when it
 * describes a single server, and names a server that has none.
 */
export function parseServerInput(
  text: string,
  name?: string | null,
): ParsedServer[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Paste a config, a command or a server URL.");
  let servers: ParsedServer[];
  if (trimmed.startsWith("{") || /^"[^"]+"\s*:\s*\{/.test(trimmed))
    servers = parseJson(trimmed);
  else if (/^\[mcp_servers\./m.test(trimmed)) servers = parseToml_(trimmed);
  else if (/^https?:\/\/\S+$/.test(trimmed))
    servers = [{ name: null, def: urlDef(trimmed) }];
  else servers = parseCommand(trimmed.replace(/^\$\s+/, ""));
  if (!servers.length)
    throw new Error("No MCP server found in what you pasted.");
  const wanted = name?.trim();
  if (wanted && servers.length === 1) servers[0] = { ...servers[0], name: wanted };
  return servers.map((s) => {
    const finalName = s.name ?? suggestName(s.def);
    if (!validName(finalName)) throw new Error(`"${finalName}" cannot be used as a name.`);
    return { name: finalName, def: s.def };
  });
}
