// MCP Sync — one shared MCP library across the agent providers enabled in bb.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  CHANGED,
  hostContract,
  rpcContract,
  type Check,
  type Outcome,
  type Provider,
  type Scan,
  type Snapshot,
} from "./src/contract";
import type { Harness } from "./src/defs";
import { harnessesDisabled } from "./src/ui/model";

export type { rpcContract } from "./src/contract";

/** Maps a bb agent provider to the harness whose MCP config it reads. */
export function harnessFor(providerId: string): Harness | null {
  if (providerId === "claude-code") return "claude";
  if (providerId === "codex") return "codex";
  if (/antigravity/i.test(providerId)) return "antigravity";
  if (/gemini/i.test(providerId)) return "gemini";
  if (/cursor/i.test(providerId)) return "cursor";
  return null;
}

const LABELS: Record<Harness, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  gemini: "Gemini CLI",
  cursor: "Cursor",
};

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });

  let providers: Provider[] = [];
  let scan: Scan | null = null;
  let checks: Record<string, Check> = {};
  let checking = new Set<Harness>();
  let checkedAt: string | null = null;
  let error: string | null = null;
  let generation = 0;
  const disposed = new AbortController();
  bb.onDispose(() => disposed.abort());

  const settings = bb.settings.define({
    hideSignInWarnings: {
      type: "boolean",
      label: "Hide sign-in warnings in threads",
      description:
        "Hides bb's \"MCP server … needs you to sign in again\" rows in thread timelines. The MCP Sync page still lists servers that need a sign-in.",
      default: true,
    },
  });
  bb.http.route("GET", "/prefs", async (c) =>
    c.json({
      hideSignInWarnings: (await settings.get()).hideSignInWarnings,
    }),
  );

  const publish = () => bb.realtime.publish(CHANGED, { at: Date.now() });

  async function hostId() {
    const id = (await bb.sdk.system.config()).primaryHostId;
    if (!id) throw new Error("No primary host is available.");
    return id;
  }

  async function loadProviders(): Promise<Provider[]> {
    // The same list as Settings → Providers and `bb provider list`: enabled
    // providers that are available on the server machine, in saved order.
    const list = await bb.sdk.providers.list();
    const seen = new Set<Harness>();
    const out: Provider[] = [];
    for (const entry of list) {
      if (!entry.available) continue;
      const harness = harnessFor(entry.id);
      if (harness && seen.has(harness)) continue;
      if (harness) seen.add(harness);
      const tint = entry.strings?.iconTint;
      out.push({
        providerId: entry.id,
        displayName: entry.displayName,
        harness,
        logoUrl: entry.logoUrl ?? null,
        glyph: entry.icon?.glyph ?? null,
        iconTint: tint ? { light: tint.light, dark: tint.dark } : null,
      });
    }
    return out;
  }

  const harnesses = () =>
    providers.flatMap((p) => (p.harness ? [p.harness] : []));

  async function rescan() {
    providers = await loadProviders();
    scan = await host.call(
      "scan",
      { harnesses: harnesses() },
      { hostId: await hostId(), signal: disposed.signal },
    );
  }

  /** Re-checks connection status in the background; the page follows along. */
  function recheck(only?: Harness[]) {
    const targets = (only ?? harnesses()).filter((h) =>
      harnesses().includes(h),
    );
    if (!targets.length) return;
    const run = generation;
    for (const h of targets) checking.add(h);
    publish();
    void (async () => {
      try {
        const result = await host.call(
          "check",
          { harnesses: targets },
          {
            hostId: await hostId(),
            signal: disposed.signal,
            timeoutMs: 240_000,
          },
        );
        if (run !== generation) return;
        checks = { ...checks, ...result };
        checkedAt = new Date().toISOString();
      } catch (cause) {
        if (run === generation && !disposed.signal.aborted)
          bb.log.warn(`status check failed: ${String(cause)}`);
      } finally {
        if (run === generation) {
          for (const h of targets) checking.delete(h);
          publish();
        }
      }
    })();
  }

  async function refresh(only?: Harness[]) {
    try {
      if (!only) {
        generation++;
        checking = new Set();
      }
      await rescan();
      error = null;
      recheck(only);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    publish();
  }

  const snapshot = (): Snapshot => ({
    providers,
    scan,
    checks,
    checking: [...checking],
    checkedAt,
    error,
  });

  let started: Promise<void> | null = null;
  const ensureStarted = () => (started ??= refresh());

  // Every change goes through here so the page and statuses stay current.
  async function apply(
    items: Array<{ item: string; run: () => Promise<unknown> }>,
    affected: Harness[],
  ): Promise<Outcome> {
    const result: Outcome = { done: [], failed: [] };
    for (const { item, run } of items) {
      try {
        await run();
        result.done.push(item);
      } catch (cause) {
        result.failed.push({
          item,
          error: cause instanceof Error ? cause.message : String(cause),
        });
      }
    }
    await refresh(affected);
    return result;
  }

  const call = async <M extends "install" | "remove" | "replace" | "adopt">(
    method: M,
    harness: Harness,
    name: string,
  ) =>
    host.call(
      method,
      { harness, name },
      {
        hostId: await hostId(),
        timeoutMs: 120_000,
      },
    );

  const installed = (harness: Harness, name: string) =>
    scan?.reads
      .find((r) => r.harness === harness)
      ?.entries.some((e) => e.name === name) ?? false;

  bb.rpc.register(rpcContract, {
    snapshot: async () => {
      await ensureStarted();
      return snapshot();
    },
    refresh: async () => {
      await refresh();
      return snapshot();
    },
    recheck: async ({ harness }) => {
      await refresh([harness]);
      return null;
    },
    install: ({ harness, name }) =>
      apply(
        [{ item: LABELS[harness], run: () => call("install", harness, name) }],
        [harness],
      ),
    remove: ({ harness, name }) =>
      apply(
        [{ item: LABELS[harness], run: () => call("remove", harness, name) }],
        [harness],
      ),
    replace: ({ harness, name }) =>
      apply(
        [{ item: LABELS[harness], run: () => call("replace", harness, name) }],
        [harness],
      ),
    adopt: ({ harness, name }) =>
      apply(
        [{ item: LABELS[harness], run: () => call("adopt", harness, name) }],
        [],
      ),
    installEverywhere: async ({ name }) => {
      await ensureStarted();
      const missing = harnesses().filter((h) => !installed(h, name));
      return apply(
        missing.map((h) => ({
          item: LABELS[h],
          run: () => call("install", h, name),
        })),
        missing,
      );
    },
    installAllMissing: async ({ harness }) => {
      await ensureStarted();
      const names = (scan?.library ?? [])
        .map((entry) => entry.name)
        .filter((name) => !installed(harness, name))
        // A server switched off everywhere stays out of bulk installs.
        .filter(
          (name) => !scan || !harnessesDisabled({ scan } as Snapshot, name),
        );
      return apply(
        names.map((name) => ({
          item: name,
          run: () => call("install", harness, name),
        })),
        [harness],
      );
    },
    removeEverywhere: async ({ name }) => {
      await ensureStarted();
      const present = harnesses().filter((h) => installed(h, name));
      return apply(
        [
          ...present.map((h) => ({
            item: LABELS[h],
            run: () => call("remove", h, name),
          })),
          {
            item: "MCP library",
            run: async () =>
              host.call("forget", { name }, { hostId: await hostId() }),
          },
        ],
        present,
      );
    },
    login: async (input) =>
      host.call("login", input, { hostId: await hostId() }),
    poll: async (input) => {
      const state = await host.call("poll", input, { hostId: await hostId() });
      return state;
    },
    cancel: async (input) =>
      host.call("cancel", input, { hostId: await hostId() }),
  });

  bb.cli.register({
    name: "mcp-sync",
    summary: "List the shared MCP library and where each server is installed",
    commands: [
      {
        name: "list",
        summary: "Show every MCP server and its status per enabled provider",
        usage: "bb mcp-sync list [--json]",
      },
      {
        name: "install",
        summary: "Install a library server into a provider, or everywhere",
        usage:
          "bb mcp-sync install <name> [--harness <claude|codex|antigravity|gemini|cursor>]",
      },
    ],
    async run(argv) {
      const [command, ...rest] = argv;
      const json = rest.includes("--json");
      await ensureStarted();
      if (command === "list" || command === undefined) {
        if (json) return { exitCode: 0, stdout: JSON.stringify(snapshot()) };
        const hs = harnesses();
        const lines = (scan?.library ?? []).map((entry) => {
          const cells = hs.map((h) => {
            if (!installed(h, entry.name)) return `${LABELS[h]}: —`;
            const s = checks[h]?.statuses[entry.name];
            return `${LABELS[h]}: ${s ? s.state : checking.has(h) ? "checking" : "installed"}`;
          });
          return `${entry.name} (${entry.summary.transport})  ${cells.join(" | ")}`;
        });
        return {
          exitCode: 0,
          stdout: lines.length ? lines.join("\n") : "The MCP library is empty.",
        };
      }
      if (command === "install") {
        const name = rest.find((arg) => !arg.startsWith("--"));
        const flag = rest.indexOf("--harness");
        const harness = flag >= 0 ? (rest[flag + 1] as Harness) : null;
        if (!name)
          return {
            exitCode: 2,
            stdout: "",
            stderr: "Usage: bb mcp-sync install <name> [--harness <id>]",
          };
        if (harness && !harnesses().includes(harness))
          return {
            exitCode: 2,
            stdout: "",
            stderr: `Enabled harnesses: ${harnesses().join(", ")}`,
          };
        const targets = harness
          ? [harness]
          : harnesses().filter((h) => !installed(h, name));
        const result = await apply(
          targets.map((h) => ({
            item: LABELS[h],
            run: () => call("install", h, name),
          })),
          targets,
        );
        return {
          exitCode: result.failed.length ? 1 : 0,
          stdout:
            [
              ...result.done.map((d) => `Installed in ${d}`),
              ...result.failed.map((f) => `${f.item}: ${f.error}`),
            ].join("\n") || "Already installed everywhere.",
        };
      }
      return {
        exitCode: 2,
        stdout: "",
        stderr:
          "Usage: bb mcp-sync list [--json] | install <name> [--harness <id>]",
      };
    },
  });
}
