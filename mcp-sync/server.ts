// MCP Sync — one shared MCP library across the agent providers enabled in bb,
// plus each project's own servers.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { cliCommand, defineCli, PluginCliError } from "@get-bb/plugin-sdk";
import {
  CHANGED,
  hostContract,
  PROJECT_HARNESSES,
  rpcContract,
  type Check,
  type Outcome,
  type ProjectInfo,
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

const isProjectHarness = (h: Harness) =>
  (PROJECT_HARNESSES as readonly string[]).includes(h);

/** One list the page can show: the global one or a project's own. */
interface Scope {
  key: string;
  project: (ProjectInfo & { path: string }) | null;
  scan: Scan | null;
  checks: Record<string, Check>;
  checking: Set<Harness>;
  checkedAt: string | null;
  error: string | null;
  generation: number;
  lastCheck: Promise<void>;
  started: Promise<void> | null;
}

const newScope = (key: string, project: Scope["project"]): Scope => ({
  key,
  project,
  scan: null,
  checks: {},
  checking: new Set(),
  checkedAt: null,
  error: null,
  generation: 0,
  lastCheck: Promise.resolve(),
  started: null,
});

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });

  let providers: Provider[] = [];
  const global = newScope("global", null);
  const scopes = new Map<string, Scope>([["global", global]]);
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

  const publish = (scope: Scope) =>
    bb.realtime.publish(CHANGED, { at: Date.now(), scope: scope.key });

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

  const allHarnesses = () =>
    providers.flatMap((p) => (p.harness ? [p.harness] : []));
  const harnessesOf = (scope: Scope) =>
    scope.project ? allHarnesses().filter(isProjectHarness) : allHarnesses();
  const where = (scope: Scope) =>
    scope.project ? { project: scope.project.path } : {};

  // ------------------------------------------------------------ projects

  let projectCache: { at: number; list: ProjectInfo[] } | null = null;
  async function listProjects(): Promise<ProjectInfo[]> {
    if (projectCache && Date.now() - projectCache.at < 30_000)
      return projectCache.list;
    const primary = await hostId();
    const list = (await bb.sdk.projects.list()) as Array<{
      id: string;
      name: string;
      sources?: Array<{
        type?: string;
        hostId?: string;
        path?: string;
        isDefault?: boolean;
      }>;
    }>;
    const out = list.map((p) => {
      const local = (p.sources ?? []).filter(
        (s) => s.type === "local_path" && s.hostId === primary && s.path,
      );
      const source = local.find((s) => s.isDefault) ?? local[0];
      return { id: p.id, name: p.name, path: source?.path ?? null };
    });
    projectCache = { at: Date.now(), list: out };
    return out;
  }

  /** Finds a project by id, name or folder; "." is the caller's project. */
  async function findProject(
    ref: string,
    ctx?: { projectId?: string | null; cwd?: string | null },
  ): Promise<ProjectInfo> {
    const list = await listProjects();
    const here = ref === "." || ref === "current";
    if (here && ctx?.projectId) {
      const hit = list.find((p) => p.id === ctx.projectId);
      if (hit) return hit;
    }
    const folder = here ? ctx?.cwd : ref.startsWith("/") ? ref : null;
    if (folder) {
      const hit = list
        .filter(
          (p) =>
            p.path &&
            (folder === p.path || folder.startsWith(`${p.path.replace(/\/$/, "")}/`)),
        )
        .sort((a, b) => b.path!.length - a.path!.length)[0];
      if (hit) return hit;
    }
    if (!here) {
      const hit =
        list.find((p) => p.id === ref) ??
        list.find((p) => p.name.toLowerCase() === ref.toLowerCase());
      if (hit) return hit;
    }
    throw new PluginCliError(
      here
        ? "This command is not running inside a bb project."
        : `No bb project matches "${ref}".`,
      {
        code: "project_not_found",
        hint: "Run `bb mcp-sync projects` to see project names and ids.",
      },
    );
  }

  async function scopeFor(projectId?: string, ctx?: Parameters<typeof findProject>[1]) {
    if (!projectId) return global;
    const project = await findProject(projectId, ctx);
    if (!project.path)
      throw new Error(`${project.name} has no folder on this machine.`);
    let scope = scopes.get(project.id);
    if (!scope) {
      scope = newScope(project.id, { ...project, path: project.path });
      scopes.set(project.id, scope);
    } else scope.project = { ...project, path: project.path };
    return scope;
  }

  // ------------------------------------------------------------ state

  async function rescan(scope: Scope) {
    if (scope === global || !providers.length) providers = await loadProviders();
    scope.scan = await host.call(
      "scan",
      { harnesses: harnessesOf(scope), ...where(scope) },
      { hostId: await hostId(), signal: disposed.signal },
    );
  }

  /** Re-checks connection status in the background; the page follows along. */
  function recheck(scope: Scope, only?: Harness[]): Promise<void> {
    const targets = (only ?? harnessesOf(scope)).filter((h) =>
      harnessesOf(scope).includes(h),
    );
    if (!targets.length) return Promise.resolve();
    const run = scope.generation;
    for (const h of targets) scope.checking.add(h);
    publish(scope);
    return (async () => {
      try {
        const result = await host.call(
          "check",
          { harnesses: targets, ...where(scope) },
          {
            hostId: await hostId(),
            signal: disposed.signal,
            timeoutMs: 240_000,
          },
        );
        if (run !== scope.generation) return;
        scope.checks = { ...scope.checks, ...result };
        scope.checkedAt = new Date().toISOString();
      } catch (cause) {
        if (run === scope.generation && !disposed.signal.aborted)
          bb.log.warn(`status check failed: ${String(cause)}`);
      } finally {
        if (run === scope.generation) {
          for (const h of targets) scope.checking.delete(h);
          publish(scope);
        }
      }
    })();
  }

  async function refresh(scope: Scope, only?: Harness[]) {
    try {
      if (!only) {
        scope.generation++;
        scope.checking = new Set();
      }
      await rescan(scope);
      scope.error = null;
      scope.lastCheck = recheck(scope, only);
    } catch (cause) {
      scope.error = cause instanceof Error ? cause.message : String(cause);
    }
    publish(scope);
  }

  const snapshot = (scope: Scope): Snapshot => ({
    project: scope.project
      ? { id: scope.project.id, name: scope.project.name, path: scope.project.path }
      : null,
    providers: scope.project
      ? providers.filter((p) => p.harness && isProjectHarness(p.harness))
      : providers,
    globalOnly: scope.project
      ? providers.filter((p) => p.harness && !isProjectHarness(p.harness))
      : [],
    scan: scope.scan,
    checks: scope.checks,
    checking: [...scope.checking],
    checkedAt: scope.checkedAt,
    error: scope.error,
  });

  const ensureStarted = async (scope: Scope) => {
    if (scope !== global) await (global.started ??= refresh(global));
    await (scope.started ??= refresh(scope));
  };

  // Every change goes through here so the page and statuses stay current.
  async function apply(
    scope: Scope,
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
    await refresh(scope, affected);
    // A project install can copy from the shared library, so keep it fresh.
    if (scope !== global && global.started) void rescan(global).catch(() => {});
    return result;
  }

  const call = async <M extends "install" | "remove" | "replace">(
    scope: Scope,
    method: M,
    harness: Harness,
    name: string,
  ) =>
    host.call(
      method,
      { harness, name, ...where(scope) },
      { hostId: await hostId(), timeoutMs: 120_000 },
    );

  const entryOf = (scope: Scope, harness: Harness, name: string) =>
    scope.scan?.reads
      .find((r) => r.harness === harness)
      ?.entries.find((e) => e.name === name);
  const installed = (scope: Scope, harness: Harness, name: string) =>
    !!entryOf(scope, harness, name);

  const canToggle = (h: Harness) => h !== "cursor";

  const setEnabled = async (
    scope: Scope,
    harness: Harness,
    name: string,
    enabled: boolean,
  ) =>
    host.call(
      "setEnabled",
      { harness, name, enabled, ...where(scope) },
      { hostId: await hostId(), timeoutMs: 60_000 },
    );

  /** Reads a pasted snippet and installs it (globally or into a project). */
  async function addServers(
    scope: Scope,
    input: {
      text: string;
      name?: string;
      harnesses?: Harness[];
      replace?: boolean;
      shared?: boolean;
    },
  ): Promise<Outcome & { names: string[] }> {
    await ensureStarted(scope);
    const servers = parseServerInput(input.text, input.name);
    const enabled = harnessesOf(scope);
    const targets = input.harnesses?.length
      ? input.harnesses.filter((h) => enabled.includes(h))
      : enabled;
    if (!targets.length)
      throw new Error(
        scope.project
          ? "None of the chosen providers keeps MCP servers per project."
          : "None of the chosen providers is enabled in bb.",
      );
    const result: Outcome = { done: [], failed: [] };
    const fail = (item: string, cause: unknown) =>
      result.failed.push({
        item,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    for (const server of servers) {
      const name = server.name!;
      if (!scope.project)
        try {
          await host.call(
            "define",
            { name, def: server.def, origin: targets[0], replace: !!input.replace },
            { hostId: await hostId() },
          );
        } catch (cause) {
          fail(name, cause);
          continue;
        }
      for (const h of targets) {
        const item = `${name} → ${LABELS[h]}`;
        try {
          const present = installed(scope, h, name);
          if (present && !input.replace) {
            result.done.push(`${item} (already installed)`);
            continue;
          }
          if (!scope.project) {
            await call(scope, present ? "replace" : "install", h, name);
          } else {
            if (present) await call(scope, "remove", h, name);
            await host.call(
              "install",
              {
                harness: h,
                name,
                def: server.def,
                shared: h === "claude" && !!input.shared,
                project: scope.project.path,
              },
              { hostId: await hostId(), timeoutMs: 120_000 },
            );
          }
          result.done.push(item);
        } catch (cause) {
          fail(item, cause);
        }
      }
    }
    await refresh(scope, targets);
    return { ...result, names: servers.map((s) => s.name!) };
  }

  const removeEverywhere = (scope: Scope, name: string, forget: boolean) => {
    const present = harnessesOf(scope).filter((h) => installed(scope, h, name));
    return apply(
      scope,
      [
        ...present.map((h) => ({
          item: LABELS[h],
          run: () => call(scope, "remove", h, name),
        })),
        ...(forget && !scope.project
          ? [
              {
                item: "MCP library",
                run: async () =>
                  host.call("forget", { name }, { hostId: await hostId() }),
              },
            ]
          : []),
      ],
      present,
    );
  };

  bb.rpc.register(rpcContract, {
    snapshot: async (input) => {
      const scope = await scopeFor(input?.project);
      await ensureStarted(scope);
      return snapshot(scope);
    },
    refresh: async (input) => {
      const scope = await scopeFor(input?.project);
      projectCache = null;
      await refresh(scope);
      return snapshot(scope);
    },
    projects: async () => {
      // Counting needs only the provider list, not a full status check.
      if (!providers.length) providers = await loadProviders();
      const list = await listProjects();
      const paths = list.flatMap((p) => (p.path ? [p.path] : []));
      const counts = paths.length
        ? await host.call(
            "counts",
            { paths, harnesses: allHarnesses() },
            { hostId: await hostId(), timeoutMs: 60_000 },
          )
        : {};
      return list.map((p) => ({ ...p, count: p.path ? (counts[p.path] ?? 0) : 0 }));
    },
    recheck: async ({ harness, project }) => {
      await refresh(await scopeFor(project), [harness]);
      return null;
    },
    install: async ({ harness, name, project }) => {
      const scope = await scopeFor(project);
      return apply(
        scope,
        [{ item: LABELS[harness], run: () => call(scope, "install", harness, name) }],
        [harness],
      );
    },
    remove: async ({ harness, name, project }) => {
      const scope = await scopeFor(project);
      return apply(
        scope,
        [{ item: LABELS[harness], run: () => call(scope, "remove", harness, name) }],
        [harness],
      );
    },
    replace: async ({ harness, name, project }) => {
      const scope = await scopeFor(project);
      return apply(
        scope,
        [{ item: LABELS[harness], run: () => call(scope, "replace", harness, name) }],
        [harness],
      );
    },
    adopt: ({ harness, name }) =>
      apply(
        global,
        [
          {
            item: LABELS[harness],
            run: async () =>
              host.call("adopt", { harness, name }, { hostId: await hostId() }),
          },
        ],
        [],
      ),
    installEverywhere: async ({ name, project }) => {
      const scope = await scopeFor(project);
      await ensureStarted(scope);
      const missing = harnessesOf(scope).filter((h) => !installed(scope, h, name));
      return apply(
        scope,
        missing.map((h) => ({
          item: LABELS[h],
          run: () => call(scope, "install", h, name),
        })),
        missing,
      );
    },
    installAllMissing: async ({ harness, project }) => {
      const scope = await scopeFor(project);
      await ensureStarted(scope);
      const snap = snapshot(scope);
      const names = (scope.scan?.library ?? [])
        .map((entry) => entry.name)
        .filter((name) => !installed(scope, harness, name))
        // A server switched off everywhere stays out of bulk installs.
        .filter((name) => !scope.scan || !harnessesDisabled(snap, name));
      return apply(
        scope,
        names.map((name) => ({
          item: name,
          run: () => call(scope, "install", harness, name),
        })),
        [harness],
      );
    },
    removeEverywhere: async ({ name, project }) => {
      const scope = await scopeFor(project);
      await ensureStarted(scope);
      return removeEverywhere(scope, name, true);
    },
    setEnabled: async ({ harness, name, enabled, project }) => {
      const scope = await scopeFor(project);
      return apply(
        scope,
        [
          {
            item: LABELS[harness],
            run: () => setEnabled(scope, harness, name, enabled),
          },
        ],
        [harness],
      );
    },
    setEnabledEverywhere: async ({ name, enabled, project }) => {
      const scope = await scopeFor(project);
      await ensureStarted(scope);
      const targets = harnessesOf(scope).filter(
        (h) =>
          canToggle(h) &&
          entryOf(scope, h, name) &&
          entryOf(scope, h, name)!.disabled === enabled,
      );
      return apply(
        scope,
        targets.map((h) => ({
          item: LABELS[h],
          run: () => setEnabled(scope, h, name, enabled),
        })),
        targets,
      );
    },
    add: async ({ project, ...input }) => addServers(await scopeFor(project), input),
    login: async ({ harness, name, project }) => {
      const scope = await scopeFor(project);
      return host.call(
        "login",
        { harness, name, ...where(scope) },
        { hostId: await hostId() },
      );
    },
    poll: async (input) => host.call("poll", input, { hostId: await hostId() }),
    cancel: async (input) =>
      host.call("cancel", input, { hostId: await hostId() }),
  });

  // ------------------------------------------------------------ CLI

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
  const projectOption = {
    type: "string" as const,
    description:
      "Work on a project's own servers instead of the global list: a bb project name, id or folder, or `.` for the project this thread runs in. Antigravity has no project servers.",
  } as const;
  const nameArg = {
    name: "name",
    description: "Server name as shown by `bb mcp-sync list`",
    required: true,
  } as const;
  const pick = (scope: Scope, only: readonly string[] | undefined) => {
    const enabled = harnessesOf(scope);
    const wanted = (only ?? []) as Harness[];
    const bad = wanted.filter((h) => !enabled.includes(h));
    if (bad.length)
      throw new PluginCliError(
        scope.project
          ? `No project servers in: ${bad.join(", ")}`
          : `Not enabled in bb: ${bad.join(", ")}`,
        {
          code: "provider_not_enabled",
          hint: `Usable providers: ${enabled.join(", ")}`,
        },
      );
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
  const stateOf = (scope: Scope, h: Harness, name: string) => {
    const entry = entryOf(scope, h, name);
    if (!entry) return "—";
    if (entry.disabled) return "disabled";
    return (
      scope.checks[h]?.statuses[name]?.state ??
      (scope.checking.has(h) ? "checking" : "installed")
    );
  };
  const cliScope = async (
    project: string | undefined,
    ctx: { projectId?: string | null; cwd?: string | null },
  ) => {
    const scope = await scopeFor(project, ctx);
    await ensureStarted(scope);
    return scope;
  };
  const scopeLabel = (scope: Scope) =>
    scope.project ? ` in ${scope.project.name}` : "";

  /** Runs each provider's browser sign-in and waits for it to finish. */
  async function signIn(
    scope: Scope,
    name: string,
    targets: Harness[],
    signal?: AbortSignal,
  ) {
    const lines: string[] = [];
    let failed = false;
    for (const h of targets) {
      let state = await host.call(
        "login",
        { harness: h, name, ...where(scope) },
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
    await refresh(scope, targets);
    return { failed, lines };
  }

  bb.cli.register(
    defineCli({
      name: "mcp-sync",
      summary:
        "Install, sign in, disable or remove MCP servers in every agent provider enabled in bb at once, globally or per project",
      commands: {
        list: cliCommand({
          summary: "Every MCP server and its state per enabled provider",
          options: {
            json: { type: "boolean", description: "Print the full snapshot as JSON" },
            project: projectOption,
          },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            if (input.options.json)
              return { exitCode: 0, stdout: JSON.stringify(snapshot(scope)) };
            const hs = harnessesOf(scope);
            const names = new Set([
              ...(scope.scan?.library ?? []).map((e) => e.name),
              ...(scope.scan?.reads ?? []).flatMap((r) => r.entries.map((e) => e.name)),
            ]);
            const lines = [...names].sort().map((name) => {
              const cells = hs.map((h) => {
                const shared = entryOf(scope, h, name)?.shared ? " (.mcp.json)" : "";
                return `${LABELS[h]}: ${stateOf(scope, h, name)}${shared}`;
              });
              return `${name}  ${cells.join(" | ")}`;
            });
            return {
              exitCode: 0,
              stdout: lines.length
                ? lines.join("\n")
                : scope.project
                  ? `${scope.project.name} has no MCP servers of its own.`
                  : "No MCP servers yet.",
            };
          },
        }),
        projects: cliCommand({
          summary: "bb projects on this machine and how many MCP servers each keeps",
          options: {},
          async run() {
            if (!providers.length) providers = await loadProviders();
            projectCache = null;
            const list = await listProjects();
            const paths = list.flatMap((p) => (p.path ? [p.path] : []));
            const counts = paths.length
              ? await host.call(
                  "counts",
                  { paths, harnesses: allHarnesses() },
                  { hostId: await hostId(), timeoutMs: 60_000 },
                )
              : {};
            return {
              exitCode: 0,
              stdout:
                list
                  .map(
                    (p) =>
                      `${p.name}  ${p.id}  ${p.path ?? "(no folder here)"}  ${p.path ? `${counts[p.path] ?? 0} servers` : ""}`,
                  )
                  .join("\n") || "No projects.",
            };
          },
        }),
        add: cliCommand({
          summary:
            "Add a server from an install snippet and install it into every enabled provider (or one project)",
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
            project: projectOption,
            shared: {
              type: "boolean",
              description:
                "With --project: put Claude Code's copy in the repo's .mcp.json (committed, shared with the team) instead of this machine only",
            },
            replace: {
              type: "boolean",
              description:
                "Overwrite a server of the same name that is set up differently",
            },
          },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            const targets = pick(scope, input.options.harness);
            const result = await addServers(scope, {
              text: input.options.config,
              name: input.positionals.name ?? undefined,
              harnesses: targets,
              replace: input.options.replace,
              shared: input.options.shared,
            });
            await Promise.race([
              scope.lastCheck,
              new Promise((r) => setTimeout(r, 180_000)),
              new Promise((r) => ctx.signal?.addEventListener("abort", r, { once: true })),
            ]);
            const status = result.names.map((name) => {
              const cells = targets.map(
                (h) => `${LABELS[h]}: ${stateOf(scope, h, name)}`,
              );
              return `${name}${scopeLabel(scope)}  ${cells.join(" | ")}`;
            });
            const flag = scope.project ? ` --project ${scope.project.id}` : "";
            const needLogin = result.names.filter((name) =>
              harnessesOf(scope).some((h) => stateOf(scope, h, name) === "auth"),
            );
            const out = report(result, "Nothing to add.");
            return {
              ...out,
              stdout: [
                out.stdout,
                "",
                ...status,
                ...needLogin.map(
                  (name) => `Needs sign-in: run \`bb mcp-sync login ${name}${flag}\``,
                ),
              ].join("\n"),
            };
          },
        }),
        install: cliCommand({
          summary:
            "Install a known server into providers that lack it; with --project, copies a global server into the project",
          positionals: [nameArg],
          options: { harness: harnessOption, project: projectOption },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            const name = input.positionals.name;
            const targets = pick(scope, input.options.harness).filter(
              (h) => !installed(scope, h, name),
            );
            return report(
              await apply(
                scope,
                targets.map((h) => ({
                  item: `${LABELS[h]}${scopeLabel(scope)}`,
                  run: () => call(scope, "install", h, name),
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
          options: { harness: harnessOption, project: projectOption },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            const name = input.positionals.name;
            // Wait for a running status check so only real sign-ins start.
            if (scope.checking.size)
              await Promise.race([
                scope.lastCheck,
                new Promise((r) => setTimeout(r, 180_000)),
              ]);
            const explicit = !!input.options.harness?.length;
            const targets = pick(scope, input.options.harness).filter((h) => {
              const entry = entryOf(scope, h, name);
              return (
                entry &&
                !entry.disabled &&
                entry.summary?.transport !== "stdio" &&
                (explicit || stateOf(scope, h, name) === "auth")
              );
            });
            if (!targets.length)
              return {
                exitCode: 0,
                stdout: `${name} needs no sign-in in the chosen providers (it is missing, local, or already connected).`,
              };
            const { failed, lines } = await signIn(scope, name, targets, ctx.signal);
            return { exitCode: failed ? 1 : 0, stdout: lines.join("\n") };
          },
        }),
        disable: cliCommand({
          summary: "Turn a server off without removing it",
          positionals: [nameArg],
          options: { harness: harnessOption, project: projectOption },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            const name = input.positionals.name;
            const targets = pick(scope, input.options.harness).filter(
              (h) =>
                canToggle(h) &&
                entryOf(scope, h, name) &&
                !entryOf(scope, h, name)!.disabled,
            );
            return report(
              await apply(
                scope,
                targets.map((h) => ({
                  item: LABELS[h],
                  run: () => setEnabled(scope, h, name, false),
                })),
                targets,
              ),
              "Nothing to disable.",
            );
          },
        }),
        enable: cliCommand({
          summary: "Turn a disabled server back on",
          positionals: [nameArg],
          options: { harness: harnessOption, project: projectOption },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            const name = input.positionals.name;
            const targets = pick(scope, input.options.harness).filter(
              (h) => canToggle(h) && entryOf(scope, h, name)?.disabled,
            );
            return report(
              await apply(
                scope,
                targets.map((h) => ({
                  item: LABELS[h],
                  run: () => setEnabled(scope, h, name, true),
                })),
                targets,
              ),
              "Nothing to enable.",
            );
          },
        }),
        remove: cliCommand({
          summary:
            "Remove a server from providers; without --harness or --project also from the shared library",
          positionals: [nameArg],
          options: { harness: harnessOption, project: projectOption },
          async run(input, ctx) {
            const scope = await cliScope(input.options.project, ctx);
            const name = input.positionals.name;
            if (!input.options.harness?.length)
              return report(
                await removeEverywhere(scope, name, true),
                "Nothing to remove.",
              );
            const targets = pick(scope, input.options.harness).filter((h) =>
              installed(scope, h, name),
            );
            return report(
              await apply(
                scope,
                targets.map((h) => ({
                  item: LABELS[h],
                  run: () => call(scope, "remove", h, name),
                })),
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
