// MCP Sync — one shared MCP library across the agent providers enabled in bb.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { cliCommand, defineCli, PluginCliError } from "@get-bb/plugin-sdk";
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
import { parseServerInput } from "./src/parse";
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
  function recheck(only?: Harness[]): Promise<void> {
    const targets = (only ?? harnesses()).filter((h) =>
      harnesses().includes(h),
    );
    if (!targets.length) return Promise.resolve();
    const run = generation;
    for (const h of targets) checking.add(h);
    publish();
    return (async () => {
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

  let lastCheck: Promise<void> = Promise.resolve();
  async function refresh(only?: Harness[]) {
    try {
      if (!only) {
        generation++;
        checking = new Set();
      }
      await rescan();
      error = null;
      lastCheck = recheck(only);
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

  const entryOf = (harness: Harness, name: string) =>
    scan?.reads
      .find((r) => r.harness === harness)
      ?.entries.find((e) => e.name === name);

  const canToggle = (h: Harness) => h !== "cursor";

  const setEnabled = async (harness: Harness, name: string, enabled: boolean) =>
    host.call(
      "setEnabled",
      { harness, name, enabled },
      { hostId: await hostId(), timeoutMs: 60_000 },
    );

  /** Reads a pasted snippet, adds it to the library and installs it. */
  async function addServers(input: {
    text: string;
    name?: string;
    harnesses?: Harness[];
    replace?: boolean;
  }): Promise<Outcome & { names: string[] }> {
    await ensureStarted();
    const servers = parseServerInput(input.text, input.name);
    const enabled = harnesses();
    const targets = input.harnesses?.length
      ? input.harnesses.filter((h) => enabled.includes(h))
      : enabled;
    if (!targets.length)
      throw new Error("None of the chosen providers is enabled in bb.");
    const result: Outcome = { done: [], failed: [] };
    const fail = (item: string, cause: unknown) =>
      result.failed.push({
        item,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    for (const server of servers) {
      try {
        await host.call(
          "define",
          {
            name: server.name!,
            def: server.def,
            origin: targets[0],
            replace: !!input.replace,
          },
          { hostId: await hostId() },
        );
      } catch (cause) {
        fail(server.name!, cause);
        continue;
      }
      for (const h of targets) {
        const item = `${server.name} → ${LABELS[h]}`;
        try {
          if (installed(h, server.name!)) {
            if (!input.replace) {
              result.done.push(`${item} (already installed)`);
              continue;
            }
            await call("replace", h, server.name!);
          } else await call("install", h, server.name!);
          result.done.push(item);
        } catch (cause) {
          fail(item, cause);
        }
      }
    }
    await refresh(targets);
    return { ...result, names: servers.map((s) => s.name!) };
  }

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
    setEnabled: ({ harness, name, enabled }) =>
      apply(
        [{ item: LABELS[harness], run: () => setEnabled(harness, name, enabled) }],
        [harness],
      ),
    setEnabledEverywhere: async ({ name, enabled }) => {
      await ensureStarted();
      const targets = harnesses().filter(
        (h) =>
          canToggle(h) &&
          entryOf(h, name) &&
          entryOf(h, name)!.disabled === enabled,
      );
      return apply(
        targets.map((h) => ({
          item: LABELS[h],
          run: () => setEnabled(h, name, enabled),
        })),
        targets,
      );
    },
    add: (input) => addServers(input),
    login: async (input) =>
      host.call("login", input, { hostId: await hostId() }),
    poll: async (input) => {
      const state = await host.call("poll", input, { hostId: await hostId() });
      return state;
    },
    cancel: async (input) =>
      host.call("cancel", input, { hostId: await hostId() }),
  });

  const HARNESS_IDS = ["claude", "codex", "antigravity", "gemini", "cursor"] as const;
  const harnessOption = {
    type: "enum" as const,
    values: HARNESS_IDS,
    repeatable: true,
    split: ",",
    aliases: ["provider"],
    description:
      "Limit to these providers (claude, codex, antigravity, gemini, cursor). Default: every enabled provider.",
  } as const;
  const nameArg = {
    name: "name",
    description: "Server name as shown by `bb mcp-sync list`",
    required: true,
  } as const;
  const pick = (only: readonly string[] | undefined) => {
    const enabled = harnesses();
    const wanted = (only ?? []) as Harness[];
    const bad = wanted.filter((h) => !enabled.includes(h));
    if (bad.length)
      throw new PluginCliError(`Not enabled in bb: ${bad.join(", ")}`, {
        code: "provider_not_enabled",
        hint: `Enabled providers: ${enabled.join(", ")}`,
      });
    return wanted.length ? wanted : enabled;
  };
  const report = (result: Outcome, empty: string) => ({
    exitCode: result.failed.length ? 1 : 0,
    stdout:
      [
        ...result.done.map((d) => `✓ ${d}`),
        ...result.failed.map((f) => `✗ ${f.item}: ${f.error}`),
      ].join("\n") || empty,
  });
  const stateOf = (h: Harness, name: string) => {
    const entry = entryOf(h, name);
    if (!entry) return "—";
    if (entry.disabled) return "disabled";
    return checks[h]?.statuses[name]?.state ?? (checking.has(h) ? "checking" : "installed");
  };

  /** Runs each provider's browser sign-in and waits for it to finish. */
  async function signIn(name: string, targets: Harness[], signal?: AbortSignal) {
    const lines: string[] = [];
    let failed = false;
    for (const h of targets) {
      let state = await host.call(
        "login",
        { harness: h, name },
        { hostId: await hostId() },
      );
      if (state.url) lines.push(`${LABELS[h]}: if no browser opened, visit ${state.url}`);
      const deadline = Date.now() + 300_000;
      while (state.state === "waiting" && state.taskId && Date.now() < deadline) {
        if (signal?.aborted) {
          await host.call("cancel", { taskId: state.taskId }, { hostId: await hostId() });
          break;
        }
        await new Promise((r) => setTimeout(r, 2000));
        state = await host.call("poll", { taskId: state.taskId }, { hostId: await hostId() });
      }
      if (state.state === "complete") lines.push(`✓ ${LABELS[h]}: signed in`);
      else if (state.state === "manual") lines.push(`• ${LABELS[h]}: ${state.message}`);
      else {
        failed = true;
        lines.push(`✗ ${LABELS[h]}: ${state.message}`);
      }
    }
    await refresh(targets);
    return { failed, lines };
  }

  bb.cli.register(
    defineCli({
      name: "mcp-sync",
      summary:
        "Install, sign in, disable or remove MCP servers in every agent provider enabled in bb at once",
      commands: {
        list: cliCommand({
          summary: "Every MCP server and its state per enabled provider",
          options: {
            json: { type: "boolean", description: "Print the full snapshot as JSON" },
          },
          async run(input) {
            await ensureStarted();
            if (input.options.json)
              return { exitCode: 0, stdout: JSON.stringify(snapshot()) };
            const hs = harnesses();
            const names = new Set([
              ...(scan?.library ?? []).map((e) => e.name),
              ...(scan?.reads ?? []).flatMap((r) => r.entries.map((e) => e.name)),
            ]);
            const lines = [...names].sort().map((name) => {
              const cells = hs.map((h) => `${LABELS[h]}: ${stateOf(h, name)}`);
              return `${name}  ${cells.join(" | ")}`;
            });
            return {
              exitCode: 0,
              stdout: lines.length ? lines.join("\n") : "No MCP servers yet.",
            };
          },
        }),
        add: cliCommand({
          summary:
            "Add a server from an install snippet and install it into every enabled provider",
          positionals: [
            {
              name: "name",
              description:
                "Server name; optional when the snippet names the server",
            },
          ],
          options: {
            config: {
              type: "string",
              required: true,
              stdin: true,
              aliases: ["snippet", "json"],
              description:
                "What the server's docs say to install: a JSON block ({\"mcpServers\": …} or one server), a Codex [mcp_servers.x] table, a `claude mcp add …` / `codex mcp add …` line, a command such as `npx -y pkg`, or a server URL. Use --config-stdin when it holds API keys.",
            },
            harness: harnessOption,
            replace: {
              type: "boolean",
              description:
                "Overwrite a server of the same name that is set up differently",
            },
          },
          async run(input, ctx) {
            const result = await addServers({
              text: input.options.config,
              name: input.positionals.name ?? undefined,
              harnesses: pick(input.options.harness),
              replace: input.options.replace,
            });
            await Promise.race([
              lastCheck,
              new Promise((r) => setTimeout(r, 180_000)),
              new Promise((r) => ctx.signal?.addEventListener("abort", r, { once: true })),
            ]);
            const status = result.names.map((name) => {
              const cells = pick(input.options.harness).map(
                (h) => `${LABELS[h]}: ${stateOf(h, name)}`,
              );
              return `${name}  ${cells.join(" | ")}`;
            });
            const needLogin = result.names.filter((name) =>
              harnesses().some((h) => stateOf(h, name) === "auth"),
            );
            const out = report(result, "Nothing to add.");
            return {
              ...out,
              stdout: [
                out.stdout,
                "",
                ...status,
                ...needLogin.map(
                  (name) => `Needs sign-in: run \`bb mcp-sync login ${name}\``,
                ),
              ].join("\n"),
            };
          },
        }),
        install: cliCommand({
          summary: "Install a known server into providers that lack it",
          positionals: [nameArg],
          options: { harness: harnessOption },
          async run(input) {
            await ensureStarted();
            const name = input.positionals.name;
            const targets = pick(input.options.harness).filter(
              (h) => !installed(h, name),
            );
            return report(
              await apply(
                targets.map((h) => ({
                  item: LABELS[h],
                  run: () => call("install", h, name),
                })),
                targets,
              ),
              "Already installed everywhere.",
            );
          },
        }),
        login: cliCommand({
          summary:
            "Sign in to a remote server in each provider (opens the browser and waits up to 5 minutes)",
          positionals: [nameArg],
          options: { harness: harnessOption },
          async run(input, ctx) {
            await ensureStarted();
            const name = input.positionals.name;
            // Wait for a running status check so only real sign-ins start.
            if (checking.size)
              await Promise.race([
                lastCheck,
                new Promise((r) => setTimeout(r, 180_000)),
              ]);
            const explicit = !!input.options.harness?.length;
            const targets = pick(input.options.harness).filter((h) => {
              const entry = entryOf(h, name);
              return (
                entry &&
                !entry.disabled &&
                entry.summary?.transport !== "stdio" &&
                (explicit || stateOf(h, name) === "auth")
              );
            });
            if (!targets.length)
              return {
                exitCode: 0,
                stdout: `${name} needs no sign-in in the chosen providers (it is missing, local, or already connected).`,
              };
            const { failed, lines } = await signIn(name, targets, ctx.signal);
            return { exitCode: failed ? 1 : 0, stdout: lines.join("\n") };
          },
        }),
        disable: cliCommand({
          summary: "Turn a server off without removing it",
          positionals: [nameArg],
          options: { harness: harnessOption },
          async run(input) {
            await ensureStarted();
            const name = input.positionals.name;
            const targets = pick(input.options.harness).filter(
              (h) => canToggle(h) && entryOf(h, name) && !entryOf(h, name)!.disabled,
            );
            return report(
              await apply(
                targets.map((h) => ({ item: LABELS[h], run: () => setEnabled(h, name, false) })),
                targets,
              ),
              "Nothing to disable.",
            );
          },
        }),
        enable: cliCommand({
          summary: "Turn a disabled server back on",
          positionals: [nameArg],
          options: { harness: harnessOption },
          async run(input) {
            await ensureStarted();
            const name = input.positionals.name;
            const targets = pick(input.options.harness).filter(
              (h) => canToggle(h) && entryOf(h, name)?.disabled,
            );
            return report(
              await apply(
                targets.map((h) => ({ item: LABELS[h], run: () => setEnabled(h, name, true) })),
                targets,
              ),
              "Nothing to enable.",
            );
          },
        }),
        remove: cliCommand({
          summary:
            "Remove a server from providers; without --harness also from the shared library",
          positionals: [nameArg],
          options: { harness: harnessOption },
          async run(input) {
            await ensureStarted();
            const name = input.positionals.name;
            const everywhere = !input.options.harness?.length;
            const targets = pick(input.options.harness).filter((h) => installed(h, name));
            return report(
              await apply(
                [
                  ...targets.map((h) => ({
                    item: LABELS[h],
                    run: () => call("remove", h, name),
                  })),
                  ...(everywhere
                    ? [
                        {
                          item: "shared library",
                          run: async () =>
                            host.call("forget", { name }, { hostId: await hostId() }),
                        },
                      ]
                    : []),
                ],
                targets,
              ),
              "Nothing to remove.",
            );
          },
        }),
      },
    }),
  );
}
