// Canonical MCP server definitions and the conversions between each harness's
// own configuration format. The canonical shape follows Claude Code's JSON:
// an environment variable that is passed through from the parent process is
// written as the literal "${NAME}", and so is a header read from one.
import { createHash } from "node:crypto";

export type Transport = "stdio" | "http" | "sse";

export interface McpDef {
  transport: Transport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
}

export type Harness = "claude" | "codex" | "antigravity" | "gemini" | "cursor";

type Rec = Record<string, unknown>;
export const record = (value: unknown): Rec | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Rec)
    : null;
const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;
const strings = (value: unknown): Record<string, string> | undefined => {
  const rec = record(value);
  if (!rec) return undefined;
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(rec))
    if (typeof v === "string") out[key] = v;
  return Object.keys(out).length ? out : undefined;
};
const stringList = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((v) => typeof v === "string")
    ? (value as string[])
    : undefined;

const ENV_REF = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const BEARER_REF = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

/** Drops empty optional fields so equal servers compare equal. */
export function clean(def: McpDef): McpDef {
  const out: McpDef = { transport: def.transport };
  if (def.transport === "stdio") {
    if (def.command) out.command = def.command;
    if (def.args?.length) out.args = [...def.args];
    if (def.env && Object.keys(def.env).length) out.env = { ...def.env };
    if (def.cwd) out.cwd = def.cwd;
  } else {
    if (def.url) out.url = def.url;
    if (def.headers && Object.keys(def.headers).length)
      out.headers = { ...def.headers };
  }
  return out;
}

export function fingerprint(def: McpDef): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : record(value)
        ? Object.fromEntries(
            Object.keys(value as Rec)
              .sort()
              .map((key) => [key, sorted((value as Rec)[key])]),
          )
        : value;
  return createHash("sha256")
    .update(JSON.stringify(sorted(clean(def))))
    .digest("hex")
    .slice(0, 16);
}

// ---------------------------------------------------------------- parsing

/** Claude Code `mcpServers` entry (also Cursor's shape). */
export function fromClaude(raw: unknown): McpDef | null {
  const entry = record(raw);
  if (!entry) return null;
  const command = str(entry.command);
  const url = str(entry.url);
  if (command)
    return clean({
      transport: "stdio",
      command,
      args: stringList(entry.args),
      env: strings(entry.env),
      cwd: str(entry.cwd),
    });
  if (url)
    return clean({
      transport: entry.type === "sse" ? "sse" : "http",
      url,
      headers: strings(entry.headers),
    });
  return null;
}

/** Codex `[mcp_servers.<name>]` table. */
export function fromCodex(raw: unknown): McpDef | null {
  const entry = record(raw);
  if (!entry) return null;
  const command = str(entry.command);
  const url = str(entry.url);
  if (command) {
    const env = { ...(strings(entry.env) ?? {}) };
    for (const item of Array.isArray(entry.env_vars) ? entry.env_vars : []) {
      const name =
        typeof item === "string" ? item : str(record(item)?.name ?? undefined);
      if (name && !(name in env)) env[name] = `\${${name}}`;
    }
    return clean({
      transport: "stdio",
      command,
      args: stringList(entry.args),
      env,
      cwd: str(entry.cwd),
    });
  }
  if (url) {
    const headers = { ...(strings(entry.http_headers) ?? {}) };
    for (const [header, variable] of Object.entries(
      strings(entry.env_http_headers) ?? {},
    ))
      headers[header] = `\${${variable}}`;
    const bearer = str(entry.bearer_token_env_var);
    if (bearer) headers.Authorization = `Bearer \${${bearer}}`;
    return clean({ transport: "http", url, headers });
  }
  return null;
}

/** Antigravity (`serverUrl`), Gemini CLI (`httpUrl`/`url`) and similar JSON. */
export function fromJsonFamily(
  raw: unknown,
  harness: "antigravity" | "gemini" | "cursor" = "antigravity",
): McpDef | null {
  const entry = record(raw);
  if (!entry) return null;
  const command = str(entry.command);
  if (command)
    return clean({
      transport: "stdio",
      command,
      args: stringList(entry.args),
      env: strings(entry.env),
      cwd: str(entry.cwd),
    });
  const http = str(entry.serverUrl) ?? str(entry.httpUrl);
  const url = http ?? str(entry.url);
  if (!url) return null;
  // Gemini CLI's plain `url` is SSE; Cursor's is streamable HTTP unless typed.
  const sse =
    entry.type === "sse" ||
    (!http && harness === "gemini" && entry.type !== "http");
  return clean({
    transport: sse ? "sse" : "http",
    url,
    headers: strings(entry.headers),
  });
}

export function isDisabled(raw: unknown): boolean {
  const entry = record(raw);
  return entry?.enabled === false || entry?.disabled === true;
}

// ---------------------------------------------------------------- writing

export function toClaude(def: McpDef): Rec {
  const d = clean(def);
  if (d.transport === "stdio")
    return {
      type: "stdio",
      command: d.command,
      args: d.args ?? [],
      env: d.env ?? {},
    };
  return {
    type: d.transport,
    url: d.url,
    ...(d.headers ? { headers: d.headers } : {}),
  };
}

export function toCodex(def: McpDef): Rec {
  const d = clean(def);
  if (d.transport === "stdio") {
    const env: Record<string, string> = {};
    const envVars: string[] = [];
    for (const [key, value] of Object.entries(d.env ?? {})) {
      const ref = ENV_REF.exec(value);
      if (ref && ref[1] === key) envVars.push(key);
      else env[key] = value;
    }
    return {
      command: d.command,
      ...(d.args ? { args: d.args } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(envVars.length ? { env_vars: envVars } : {}),
      ...(d.cwd ? { cwd: d.cwd } : {}),
    };
  }
  const headers: Record<string, string> = {};
  const envHeaders: Record<string, string> = {};
  let bearer: string | undefined;
  for (const [key, value] of Object.entries(d.headers ?? {})) {
    const bearerRef = BEARER_REF.exec(value);
    const ref = ENV_REF.exec(value);
    if (key.toLowerCase() === "authorization" && bearerRef)
      bearer = bearerRef[1];
    else if (ref) envHeaders[key] = ref[1];
    else headers[key] = value;
  }
  return {
    url: d.url,
    ...(Object.keys(headers).length ? { http_headers: headers } : {}),
    ...(Object.keys(envHeaders).length ? { env_http_headers: envHeaders } : {}),
    ...(bearer ? { bearer_token_env_var: bearer } : {}),
  };
}

/**
 * Harnesses that read plain JSON do not expand "${NAME}". Resolve each
 * reference from the host environment so the copied server can start; an
 * unset variable stays as written.
 */
export function resolveRefs(
  values: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv,
): Record<string, string> | undefined {
  if (!values) return undefined;
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      key,
      value.replace(
        /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
        (whole, name: string) => env[name] ?? whole,
      ),
    ]),
  );
}

export function toJsonFamily(
  harness: "antigravity" | "gemini" | "cursor",
  def: McpDef,
  env: NodeJS.ProcessEnv = process.env,
): Rec {
  const d = clean(def);
  if (d.transport === "stdio")
    return {
      command: d.command,
      args: d.args ?? [],
      ...(d.env ? { env: resolveRefs(d.env, env) } : {}),
      ...(d.cwd ? { cwd: d.cwd } : {}),
    };
  const headers = resolveRefs(d.headers, env);
  const urlKey =
    harness === "antigravity"
      ? "serverUrl"
      : harness === "gemini" && d.transport === "http"
        ? "httpUrl"
        : "url";
  return {
    [urlKey]: d.url,
    ...(harness === "cursor" ? { type: d.transport } : {}),
    ...(headers ? { headers } : {}),
  };
}

// ---------------------------------------------------------------- display

const SECRET_FLAG = /(key|token|secret|password|passwd|auth|credential)/i;
const SECRETISH = /^[A-Za-z0-9_\-+/=.]{32,}$/;

/** A one-line description safe to show: likely secrets are masked. */
export function describe(def: McpDef): string {
  if (def.transport !== "stdio") {
    try {
      const url = new URL(def.url ?? "");
      for (const key of [...url.searchParams.keys()])
        url.searchParams.set(key, "•••");
      url.username = "";
      url.password = "";
      return decodeURIComponent(url.toString());
    } catch {
      return "(invalid URL)";
    }
  }
  const parts = [def.command ?? "", ...(def.args ?? [])];
  let maskNext = false;
  return parts
    .map((part) => {
      if (maskNext) {
        maskNext = false;
        return "•••";
      }
      const eq = part.indexOf("=");
      if (part.startsWith("-") && SECRET_FLAG.test(part)) {
        if (eq > 0) return `${part.slice(0, eq + 1)}•••`;
        maskNext = true;
        return part;
      }
      if (/^[A-Za-z][\w-]*:/.test(part) && SECRET_FLAG.test(part.split(":")[0]))
        return `${part.split(":")[0]}:•••`;
      return SECRETISH.test(part) && !part.includes("/") ? "•••" : part;
    })
    .join(" ")
    .slice(0, 300);
}

/**
 * Some Codex setups start a server through a small Python wrapper that reads
 * Claude Code's own `mcpServers` entry at launch. Such a server is the same
 * one Claude Code runs; returns the Claude server name it mirrors.
 */
export function mirrorOf(def: McpDef): string | null {
  if (def.transport !== "stdio" || !/(^|\/)python3?$/.test(def.command ?? ""))
    return null;
  const code = (def.args ?? []).join(" ");
  if (!code.includes(".claude.json")) return null;
  return /\[['"]mcpServers['"]\]\[['"]([^'"]+)['"]\]/.exec(code)?.[1] ?? null;
}

export interface DefSummary {
  transport: Transport;
  target: string;
  envKeys: string[];
  headerKeys: string[];
  fingerprint: string;
  mirrorOf: string | null;
}

export function summarize(def: McpDef): DefSummary {
  return {
    transport: def.transport,
    target: describe(def),
    envKeys: Object.keys(def.env ?? {}).sort(),
    headerKeys: Object.keys(def.headers ?? {}).sort(),
    fingerprint: fingerprint(def),
    mirrorOf: mirrorOf(def),
  };
}

/** Rejects names a harness CLI could read as a flag or that break files. */
export function validName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 120 &&
    !name.startsWith("-") &&
    !/[\x00-\x1f\x7f]/.test(name)
  );
}
