// Browser sign-in for remote MCP servers through each harness's own CLI.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Harness } from "./defs";

export interface LoginState {
  taskId: string | null;
  state: "waiting" | "complete" | "failed" | "manual";
  message: string;
  url: string | null;
}

const LOGIN: Partial<Record<Harness, (name: string) => [string, string[]]>> = {
  claude: (name) => ["claude", ["mcp", "login", name]],
  codex: (name) => ["codex", ["mcp", "login", name]],
};

const shellQuote = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;

/**
 * Antigravity has no sign-in command: its CLI signs in to an MCP server from
 * `/mcp` in its terminal UI. On macOS this opens that UI in Terminal.
 */
export function antigravitySignIn(name: string, cwd?: string): LoginState {
  const steps = `type /mcp, pick ${name}, choose Sign in and finish in the browser`;
  if (process.platform !== "darwin")
    return {
      taskId: null,
      state: "manual",
      message: `Run \`agy\` in a terminal, ${steps}.`,
      url: null,
    };
  try {
    const dir = mkdtempSync(join(tmpdir(), "mcp-sync-agy-"));
    const script = join(dir, "antigravity-sign-in.command");
    writeFileSync(
      script,
      [
        "#!/bin/zsh -l",
        `cd ${shellQuote(cwd ?? homedir())} || exit 1`,
        `echo ${shellQuote(`MCP Sync: in Antigravity ${steps}. Close this window when done.`)}`,
        "exec agy",
        "",
      ].join("\n"),
    );
    chmodSync(script, 0o700);
    const child = spawn("open", ["-a", "Terminal", script], {
      stdio: "ignore",
      detached: true,
    });
    child.once("error", () => {});
    child.unref();
  } catch {
    return {
      taskId: null,
      state: "manual",
      message: `Run \`agy\` in a terminal, ${steps}.`,
      url: null,
    };
  }
  return {
    taskId: null,
    state: "manual",
    message: `Antigravity opened in Terminal: ${steps}. Then refresh here.`,
    url: null,
  };
}

export function authorizationUrl(output: string): string | null {
  // Control characters end a URL: Claude prints OSC 8 hyperlinks.
  for (const match of output.matchAll(/https:\/\/[^\s<>"\x00-\x1f\x7f]+/g)) {
    try {
      const url = new URL(match[0]);
      if (
        url.href.length <= 8192 &&
        !url.username &&
        !url.password &&
        url.searchParams.has("client_id") &&
        url.searchParams.has("response_type") &&
        !["access_token", "id_token", "code", "client_secret"].some((key) =>
          url.searchParams.has(key),
        )
      )
        return url.href;
    } catch {
      /* Ignore terminal fragments. */
    }
  }
  return null;
}

interface Job {
  key: string;
  value: LoginState;
  child: ChildProcess;
  timer: ReturnType<typeof setTimeout>;
}

export class LoginJobs {
  private jobs = new Map<string, Job>();

  /** `cwd` is a project's root when the server is kept in that project. */
  start(harness: Harness, name: string, cwd?: string): LoginState {
    if (harness === "antigravity") return antigravitySignIn(name, cwd);
    const login = LOGIN[harness];
    if (!login)
      return {
        taskId: null,
        state: "manual",
        message: "Sign in from this harness's own MCP settings.",
        url: null,
      };
    const key = `${harness}:${name}:${cwd ?? ""}`;
    for (const job of this.jobs.values())
      if (job.key === key && job.value.state === "waiting")
        return { ...job.value };
    if (
      [...this.jobs.values()].filter((j) => j.value.state === "waiting")
        .length >= 3
    )
      return {
        taskId: null,
        state: "failed",
        message: "Finish an open sign-in first.",
        url: null,
      };
    for (const [id, job] of this.jobs)
      if (this.jobs.size >= 20 && job.value.state !== "waiting")
        this.jobs.delete(id);
    const [binary, args] = login(name);
    const id = randomUUID();
    // Claude Code only signs in with a TTY on stdin; BSD/util-linux `script`
    // supplies one.
    const terminal =
      harness === "claude" &&
      (process.platform === "darwin" || process.platform === "linux");
    const quoted = [binary, ...args].map(shellQuote).join(" ");
    const child = spawn(
      terminal ? "script" : binary,
      !terminal
        ? args
        : process.platform === "linux"
          ? ["--quiet", "--return", "--command", quoted, "/dev/null"]
          : ["-q", "/dev/null", binary, ...args],
      {
        cwd: cwd ?? homedir(),
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        env: {
          ...process.env,
          NO_COLOR: "1",
          ...(process.platform === "darwin"
            ? { BROWSER: "open" }
            : process.platform === "linux"
              ? { BROWSER: "xdg-open" }
              : {}),
        },
      },
    );
    const job: Job = {
      key,
      child,
      value: {
        taskId: id,
        state: "waiting",
        message: "Complete sign-in in your browser.",
        url: null,
      },
      timer: setTimeout(() => this.stop(id, "Sign-in timed out."), 300_000),
    };
    this.jobs.set(id, job);
    let output = "";
    const read = (chunk: Buffer) => {
      if (job.value.state !== "waiting") return;
      output += chunk.toString();
      if (output.length > 262_144) {
        this.stop(id, "Sign-in output exceeded the limit.");
        return;
      }
      job.value.url = authorizationUrl(output);
    };
    child.stdout?.on("data", read);
    child.stderr?.on("data", read);
    const finish = (ok: boolean) => {
      clearTimeout(job.timer);
      if (job.value.state !== "waiting") return;
      job.value = {
        ...job.value,
        state: ok ? "complete" : "failed",
        url: null,
        message: ok
          ? "Signed in."
          : "Sign-in did not finish. Check the server's OAuth setup and try again.",
      };
      output = "";
    };
    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0));
    return { ...job.value };
  }

  poll(id: string): LoginState {
    return {
      ...(this.jobs.get(id)?.value ?? {
        taskId: id,
        state: "failed",
        message: "Sign-in expired. Try again.",
        url: null,
      }),
    };
  }

  stop(id: string, message = "Sign-in cancelled."): LoginState {
    const job = this.jobs.get(id);
    if (!job || job.value.state !== "waiting") return this.poll(id);
    clearTimeout(job.timer);
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== "win32" && job.child.pid)
          process.kill(-job.child.pid, signal);
        else job.child.kill(signal);
      } catch {
        /* Already exited. */
      }
    };
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), 2000).unref();
    job.value = { ...job.value, state: "failed", message, url: null };
    return { ...job.value };
  }

  dispose() {
    for (const id of this.jobs.keys()) this.stop(id);
  }
}
