// MCP `initialize` handshakes against stdio and HTTP servers. Launch values
// may hold credentials: they are only passed to the server, never returned.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { resolve as resolvePath } from "node:path";
import { resolveRefs, type McpDef } from "./defs";

export type StatusState =
  "connected" | "auth" | "failed" | "disabled" | "unknown";

export interface Status {
  state: StatusState;
  message: string;
}

export const status = (state: StatusState, message: string): Status => ({
  state,
  message,
});

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bb-mcp-sync", version: "0" },
  },
};
const MAX_OUTPUT = 1024 * 1024;

export function probeStdio(
  input: {
    command: string;
    args: string[];
    env: Record<string, string>;
    cwd: string;
    timeoutMs: number;
  },
  signal?: AbortSignal,
): Promise<Status> {
  return new Promise((resolve) => {
    let settled = false;
    let output = "";
    const child = spawn(input.command, input.args, {
      cwd: input.cwd,
      env: input.env,
      stdio: ["pipe", "pipe", "ignore"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const kill = (sig: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        /* Already exited. */
      }
    };
    const finish = (value: Status) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.stdout?.removeAllListeners("data");
      child.stdin?.end();
      kill("SIGTERM");
      setTimeout(() => kill("SIGKILL"), 2000).unref();
      resolve(value);
    };
    const abort = () => finish(status("unknown", "Check cancelled"));
    const timer = setTimeout(
      () =>
        finish(
          status(
            "failed",
            `No MCP response within ${Math.round(input.timeoutMs / 1000)}s`,
          ),
        ),
      input.timeoutMs,
    );
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    child.once("error", () =>
      finish(status("failed", "Server command could not be started")),
    );
    child.once("exit", (code) =>
      finish(
        status(
          "failed",
          `Server exited before responding${code == null ? "" : ` (code ${code})`}`,
        ),
      ),
    );
    child.stdin?.on("error", () => {
      /* Reported through exit. */
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > MAX_OUTPUT)
        return finish(status("failed", "Server output exceeded the limit"));
      let newline: number;
      while ((newline = output.indexOf("\n")) >= 0) {
        const line = output.slice(0, newline).trim();
        output = output.slice(newline + 1);
        if (!line.startsWith("{")) continue;
        try {
          const message = JSON.parse(line) as Record<string, unknown>;
          if (message.id !== 1) continue;
          return finish(
            "result" in message
              ? status("connected", "Connected")
              : status("failed", "Server rejected the MCP handshake"),
          );
        } catch {
          /* Servers may log non-JSON lines to stdout. */
        }
      }
    });
    child.stdin?.write(JSON.stringify(INITIALIZE) + "\n");
  });
}

export async function probeHttp(
  input: {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    sse?: boolean;
  },
  signal?: AbortSignal,
): Promise<Status> {
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(
      input.url,
      input.sse
        ? {
            method: "GET",
            headers: { ...input.headers, Accept: "text/event-stream" },
            signal: combined,
          }
        : {
            method: "POST",
            headers: {
              ...input.headers,
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify(INITIALIZE),
            signal: combined,
          },
    );
  } catch {
    if (signal?.aborted) return status("unknown", "Check cancelled");
    return timeout.aborted
      ? status(
          "failed",
          `No MCP response within ${Math.round(input.timeoutMs / 1000)}s`,
        )
      : status("failed", "Server is unreachable");
  }
  await response.body?.cancel().catch(() => {});
  const session = response.headers.get("mcp-session-id");
  if (session)
    void fetch(input.url, {
      method: "DELETE",
      headers: { ...input.headers, "Mcp-Session-Id": session },
      signal: AbortSignal.timeout(5000),
    }).catch(() => {});
  if (response.ok) return status("connected", "Connected");
  if (response.status === 401 || response.status === 403)
    return status("auth", "Sign-in required");
  return status("failed", `Not connected (HTTP ${response.status})`);
}

/** Probes a definition the way a JSON-config harness would launch it. */
export function probeDef(
  def: McpDef,
  options: {
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Codex starts stdio servers with only these parent variables. */
    inherit?: readonly string[];
    /** Folder a stdio server starts in (a project's root); default home. */
    cwd?: string;
  },
): Promise<Status> {
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (def.transport === "stdio") {
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries(env))
      if (
        typeof value === "string" &&
        (!options.inherit || options.inherit.includes(key))
      )
        merged[key] = value;
    Object.assign(merged, resolveRefs(def.env, env));
    return probeStdio(
      {
        command: def.command!,
        args: def.args ?? [],
        env: merged,
        cwd: def.cwd
          ? resolvePath(options.cwd ?? homedir(), def.cwd)
          : (options.cwd ?? homedir()),
        timeoutMs,
      },
      options.signal,
    );
  }
  return probeHttp(
    {
      url: def.url!,
      headers: resolveRefs(def.headers, env) ?? {},
      timeoutMs,
      sse: def.transport === "sse",
    },
    options.signal,
  );
}

export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const output: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      output[index] = await run(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return output;
}
