// Connection status per harness. Claude Code and Codex report what they know
// themselves; everything else is verified with an MCP handshake.
import { fingerprint, type Harness, type McpDef } from "./defs";
import { run, type ConfigEntry } from "./config";
import { mapLimit, probeDef, status, type Status } from "./probe";

export interface ExternalEntry {
  name: string;
  kind: "plugin" | "connector" | "local";
  status: Status;
}

export interface HarnessCheck {
  statuses: Record<string, Status>;
  externals: ExternalEntry[];
  error: string | null;
}

// Codex starts stdio servers with this environment plus `env` and `env_vars`.
const CODEX_BASE_ENV = [
  "HOME",
  "LOGNAME",
  "PATH",
  "SHELL",
  "USER",
  "__CF_USER_TEXT_ENCODING",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "TZ",
] as const;

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]/g;

export function parseClaudeStatus(text: string): Status {
  const t = text.trim();
  if (/needs authentication|not authenticated/i.test(t))
    return status("auth", "Sign-in required");
  if (/failed to connect/i.test(t)) {
    const detail = t.split(/—|--/).slice(1).join("—").trim();
    return status(
      "failed",
      detail ? detail.slice(0, 200) : "Failed to connect",
    );
  }
  if (/^[!⚠]/.test(t) && /connected/i.test(t))
    return status(
      "failed",
      t.replace(/^[!⚠]\s*/, "").slice(0, 200) || "Connected with warnings",
    );
  if (/pending approval/i.test(t)) return status("unknown", "Pending approval");
  if (/not checked/i.test(t)) return status("unknown", "Not checked");
  if (/^⊘|disabled/i.test(t)) return status("disabled", "Disabled");
  if (/connected/i.test(t)) return status("connected", "Connected");
  return status("unknown", t.slice(0, 120) || "Status unavailable");
}

/** Parses `claude mcp list`: `<name>: <command or url> - <status>` lines. */
export function parseClaudeList(output: string): Map<string, Status> {
  const result = new Map<string, Status>();
  for (const raw of output.replace(ANSI, "").split("\n")) {
    const line = raw.trimEnd();
    const colon = line.indexOf(": ");
    if (colon <= 0) continue;
    const marker = line.search(/ - (?=[✔✓✘✗!⚠⏸⊘]|Not checked|Pending|Disabled)/);
    if (marker < 0) continue;
    const name = line.slice(0, colon);
    if (/^(Location|Checking|For help)/.test(name)) continue;
    result.set(name, parseClaudeStatus(line.slice(marker + 3)));
  }
  return result;
}

function externalKind(name: string): ExternalEntry["kind"] {
  if (name.startsWith("plugin:")) return "plugin";
  if (name.startsWith("claude.ai ")) return "connector";
  return "local";
}

type ProbeCache = Map<string, Promise<Status>>;

function cachedProbe(
  cache: ProbeCache,
  key: string,
  def: McpDef,
  options: Parameters<typeof probeDef>[1],
): Promise<Status> {
  const id = `${key}:${fingerprint(def)}`;
  let pending = cache.get(id);
  if (!pending) {
    pending = probeDef(def, options);
    cache.set(id, pending);
  }
  return pending;
}

const missingDef = status("failed", "Definition is incomplete or unsupported");

async function checkClaude(
  entries: ConfigEntry[],
  signal?: AbortSignal,
  project?: string,
): Promise<HarnessCheck> {
  const out = await run("claude", ["mcp", "list"], {
    timeoutMs: 150_000,
    signal,
    cwd: project,
  });
  const listed = parseClaudeList(out.stdout);
  if (!listed.size && out.code !== 0)
    return {
      statuses: Object.fromEntries(
        entries.map((e) => [
          e.name,
          status("unknown", "Claude Code CLI did not answer"),
        ]),
      ),
      externals: [],
      error: "`claude mcp list` failed. Check that Claude Code is installed.",
    };
  const statuses: Record<string, Status> = {};
  const names = new Set(entries.map((e) => e.name));
  for (const entry of entries)
    statuses[entry.name] =
      listed.get(entry.name) ??
      status("unknown", "Not reported by Claude Code");
  // A project view lists only its own servers.
  const externals = [...listed]
    .filter(([name]) => !project && !names.has(name))
    .map(([name, s]) => ({ name, kind: externalKind(name), status: s }));
  return { statuses, externals, error: null };
}

async function checkCodex(
  entries: ConfigEntry[],
  cache: ProbeCache,
  signal?: AbortSignal,
  project?: string,
): Promise<HarnessCheck> {
  const out = await run("codex", ["mcp", "list", "--json"], {
    timeoutMs: 30_000,
    signal,
    cwd: project,
  });
  let rows: Array<Record<string, unknown>> = [];
  try {
    const parsed: unknown = JSON.parse(out.stdout);
    if (Array.isArray(parsed)) rows = parsed;
  } catch {
    /* Fall back to handshakes only. */
  }
  const statuses: Record<string, Status> = {};
  await mapLimit(entries, 4, async (entry) => {
    const row = rows.find((r) => r?.name === entry.name);
    if (entry.disabled || row?.enabled === false) {
      statuses[entry.name] = status("disabled", "Disabled in Codex");
      return;
    }
    if (!entry.def) {
      statuses[entry.name] = missingDef;
      return;
    }
    const auth = String(row?.auth_status ?? "");
    if (entry.def.transport !== "stdio") {
      if (auth === "not_logged_in") {
        statuses[entry.name] = status("auth", "Sign-in required");
        return;
      }
      if (auth === "o_auth" || auth === "oauth") {
        // OAuth tokens live in Codex's credential store; trust its record.
        statuses[entry.name] = status("connected", "Signed in (OAuth)");
        return;
      }
    }
    statuses[entry.name] = await cachedProbe(cache, "codex", entry.def, {
      inherit: CODEX_BASE_ENV,
      signal,
      cwd: project,
    });
  });
  return { statuses, externals: [], error: null };
}

async function checkByProbe(
  harness: Harness,
  entries: ConfigEntry[],
  cache: ProbeCache,
  signal?: AbortSignal,
  project?: string,
): Promise<HarnessCheck> {
  const statuses: Record<string, Status> = {};
  await mapLimit(entries, 4, async (entry) => {
    if (entry.disabled) statuses[entry.name] = status("disabled", "Disabled");
    else if (!entry.def) statuses[entry.name] = missingDef;
    else {
      const result = await cachedProbe(cache, "full", entry.def, {
        signal,
        cwd: project,
      });
      statuses[entry.name] =
        result.state === "auth" && harness === "antigravity"
          ? status("auth", "Sign in from Antigravity's MCP settings")
          : result;
    }
  });
  return { statuses, externals: [], error: null };
}

export async function checkHarnesses(
  input: Array<{ harness: Harness; entries: ConfigEntry[] }>,
  signal?: AbortSignal,
  project?: string,
): Promise<Partial<Record<Harness, HarnessCheck>>> {
  const cache: ProbeCache = new Map();
  const results = await Promise.all(
    input.map(async ({ harness, entries }) => {
      try {
        const check =
          harness === "claude"
            ? await checkClaude(entries, signal, project)
            : harness === "codex"
              ? await checkCodex(entries, cache, signal, project)
              : await checkByProbe(harness, entries, cache, signal, project);
        return [harness, check] as const;
      } catch {
        return [
          harness,
          {
            statuses: {},
            externals: [],
            error: "Status check failed.",
          } satisfies HarnessCheck,
        ] as const;
      }
    }),
  );
  return Object.fromEntries(results);
}
