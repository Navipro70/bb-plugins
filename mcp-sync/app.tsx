// MCP Sync page: the shared MCP library across the enabled agent providers.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  experimental_ProviderIcon as ProviderIcon,
  useBbNavigate,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  Login,
  Outcome,
  ProjectInfo,
  Provider,
  Snapshot,
} from "./src/contract";
import type { rpcContract } from "./server";
import type { Harness } from "./src/defs";
import {
  activeProviders,
  buildRows,
  groupForProvider,
  matches,
  STATE_ORDER,
  type Cell,
  type CellState,
  type Row,
} from "./src/ui/model";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ICON_NAMES, iconComponent } from "./src/ui/icons";
import { mountQuiet } from "./src/ui/quiet";

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
type ActiveProvider = Provider & { harness: Harness };

// ------------------------------------------------------------------ data

/** Methods that act on one list: the global one or a project's own. */
const SCOPED = new Set([
  "snapshot",
  "refresh",
  "recheck",
  "install",
  "remove",
  "replace",
  "installEverywhere",
  "installAllMissing",
  "removeEverywhere",
  "setEnabled",
  "setEnabledEverywhere",
  "add",
  "login",
]);

/** The RPC client, with `project` added to every call that takes it. */
function useScopedRpc(project: string | null): Rpc {
  const rpc = useRpc<typeof rpcContract>();
  return useMemo(() => {
    if (!project) return rpc;
    const call = (method: string, input?: unknown) =>
      (rpc.call as (m: string, i?: unknown) => Promise<unknown>)(
        method,
        SCOPED.has(method)
          ? { ...((input as Record<string, unknown> | null | undefined) ?? {}), project }
          : input,
      );
    return Object.assign(Object.create(rpc) as Rpc, { call }) as Rpc;
  }, [rpc, project]);
}

type ProjectRow = ProjectInfo & { count: number };

/** bb projects on this machine with how many MCP servers each keeps. */
function useProjects() {
  const rpc = useRpc<typeof rpcContract>();
  const [projects, setProjects] = useState<ProjectRow[] | null>(null);
  const load = useCallback(async () => {
    try {
      setProjects(await rpc.call("projects", null));
    } catch {
      setProjects((p) => p ?? []);
    }
  }, [rpc]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime("mcp-sync-changed", () => void load());
  return projects;
}

function useMcpSync(project: string | null) {
  const rpc = useScopedRpc(project);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const version = useRef(0);
  const load = useCallback(
    async (refresh = false) => {
      const mine = ++version.current;
      try {
        const next = await rpc.call(refresh ? "refresh" : "snapshot", null);
        if (mine === version.current) {
          setSnapshot(next);
          setLoadError(null);
        }
      } catch (cause) {
        if (mine === version.current)
          setLoadError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [rpc],
  );
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime("mcp-sync-changed", () => void load());
  return { rpc, snapshot, loadError, load };
}

/** Tracks in-flight actions by key and collects their failures. */
function useActions(rpc: Rpc) {
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState<
    Array<{ id: number; tone: "error" | "info"; text: string }>
  >([]);
  const next = useRef(0);
  const note = useCallback((tone: "error" | "info", text: string) => {
    const id = ++next.current;
    setNotes((n) => [...n.slice(-3), { id, tone, text }]);
    if (tone === "info")
      setTimeout(() => setNotes((n) => n.filter((x) => x.id !== id)), 4000);
  }, []);
  const run = useCallback(
    async (key: string, work: () => Promise<Outcome>, success?: string) => {
      setBusy((b) => new Set(b).add(key));
      try {
        const result = await work();
        for (const f of result.failed) note("error", `${f.item}: ${f.error}`);
        if (success && result.done.length && !result.failed.length)
          note("info", success);
      } catch (cause) {
        note("error", cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy((b) => {
          const copy = new Set(b);
          copy.delete(key);
          return copy;
        });
      }
    },
    [note],
  );
  const dismiss = (id: number) => setNotes((n) => n.filter((x) => x.id !== id));
  return { busy, run, notes, note, dismiss };
}

/** Browser sign-in through a harness CLI, polled until it ends. */
function useLogins(
  rpc: Rpc,
  note: (tone: "error" | "info", t: string) => void,
) {
  const [logins, setLogins] = useState<Record<string, Login>>({});
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  const start = useCallback(
    async (harness: Harness, name: string): Promise<Login> => {
      const key = `${harness}:${name}`;
      let state = await rpc.call("login", { harness, name });
      setLogins((l) => ({ ...l, [key]: state }));
      while (alive.current && state.state === "waiting" && state.taskId) {
        await new Promise((r) => setTimeout(r, 1500));
        state = await rpc.call("poll", { taskId: state.taskId });
        setLogins((l) => ({ ...l, [key]: state }));
      }
      if (state.state === "manual") note("info", state.message);
      else if (state.state === "failed")
        note("error", `${name}: ${state.message}`);
      else if (state.state === "complete") {
        await rpc.call("recheck", { harness });
        setTimeout(
          () =>
            setLogins((l) => {
              const copy = { ...l };
              delete copy[key];
              return copy;
            }),
          3000,
        );
      }
      return state;
    },
    [rpc, note],
  );
  const cancel = useCallback(
    async (harness: Harness, name: string) => {
      const task = logins[`${harness}:${name}`]?.taskId;
      if (task) await rpc.call("cancel", { taskId: task });
    },
    [rpc, logins],
  );
  return { logins, start, cancel };
}

// ------------------------------------------------------------------ pieces

const STATE_STYLE: Record<CellState, { dot: string; label: string }> = {
  connected: { dot: "bg-emerald-500", label: "Connected" },
  auth: { dot: "bg-amber-500", label: "Sign in" },
  failed: { dot: "bg-red-500", label: "Failed" },
  disabled: { dot: "bg-muted-foreground/50", label: "Disabled" },
  unknown: { dot: "bg-muted-foreground/50", label: "Unknown" },
  checking: { dot: "bg-muted-foreground/50 animate-pulse", label: "Checking" },
  missing: { dot: "", label: "Not installed" },
};

function Dot({ state }: { state: CellState }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        STATE_STYLE[state].dot,
      )}
    />
  );
}

function PIcon({
  provider,
  className,
}: {
  provider: Provider;
  className?: string;
}) {
  return (
    <ProviderIcon
      providerKind="agent"
      provider={{
        id: provider.providerId,
        logoUrl: provider.logoUrl,
        icon: provider.glyph ? { glyph: provider.glyph } : null,
        strings: { iconTint: provider.iconTint },
      }}
      fallback="Bot"
      className={cn("size-4 shrink-0", className)}
    />
  );
}

function TransportChip({ transport }: { transport: string }) {
  return (
    <span className="rounded border border-border px-1 py-px font-mono text-[10px] uppercase leading-none text-muted-foreground">
      {transport}
    </span>
  );
}

function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
    >
      {children}
    </div>
  );
}

/** A destructive button that asks once more before it acts. */
function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  disabled,
  icon = "Trash2",
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => void;
  disabled?: boolean;
  icon?: string;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <span title={armed ? confirmLabel : label}>
      <Button
        variant={armed ? "destructive" : "ghost"}
        size="sm"
        disabled={disabled}
        aria-label={armed ? confirmLabel : label}
        onClick={(e) => {
          e.stopPropagation();
          if (armed) {
            setArmed(false);
            onConfirm();
          } else setArmed(true);
        }}
        className={cn(!armed && "text-muted-foreground")}
      >
        <Icon name={icon} className="size-4" />
        {armed ? confirmLabel : null}
      </Button>
    </span>
  );
}

interface Ctx {
  rpc: Rpc;
  busy: Set<string>;
  run: ReturnType<typeof useActions>["run"];
  note: ReturnType<typeof useActions>["note"];
  logins: ReturnType<typeof useLogins>;
  providers: ActiveProvider[];
  /** Set on a project's page: its servers, not the global list. */
  project: ProjectInfo | null;
}

/** Cursor keeps on/off state in its own app, so it has no toggle here. */
const canToggle = (h: Harness) => h !== "cursor";

/** Turns one provider's copy of a server off or back on. */
function ToggleButton({
  ctx,
  harness,
  name,
  disabled,
  label,
}: {
  ctx: Ctx;
  harness: Harness;
  name: string;
  disabled: boolean;
  label?: boolean;
}) {
  if (!canToggle(harness)) return null;
  const key = `${harness}:${name}`;
  const busy = ctx.busy.has(key);
  const text = disabled ? "Enable" : "Disable";
  return (
    <span title={`${text} in this provider`}>
      <Button
        variant="ghost"
        size="sm"
        disabled={busy}
        aria-label={`${text} ${name}`}
        className="text-muted-foreground"
        onClick={(e) => {
          e.stopPropagation();
          void ctx.run(key, () =>
            ctx.rpc.call("setEnabled", { harness, name, enabled: disabled }),
          );
        }}
      >
        <Icon
          name={busy ? "mcp-sync-loader" : "mcp-sync-power"}
          className={cn("size-3.5", busy && "animate-spin")}
        />
        {label ? text : null}
      </Button>
    </span>
  );
}

/** Signs in to a server in every provider that needs it, one after another. */
async function signInEverywhere(ctx: Ctx, row: Row) {
  const targets = ctx.providers.filter(
    (p) => row.cells[p.harness]?.state === "auth",
  );
  for (const p of targets) await ctx.logins.start(p.harness, row.name);
}

function SignInButton({
  ctx,
  harness,
  name,
}: {
  ctx: Ctx;
  harness: Harness;
  name: string;
}) {
  const login = ctx.logins.logins[`${harness}:${name}`];
  if (login?.state === "waiting")
    return (
      <span className="flex items-center gap-1.5">
        {login.url ? (
          <a
            href={login.url}
            target="_blank"
            rel="noreferrer"
            className="text-xs text-primary underline-offset-2 hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            Open sign-in page
          </a>
        ) : (
          <span className="text-xs text-muted-foreground">
            Waiting for browser…
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            void ctx.logins.cancel(harness, name);
          }}
        >
          Cancel
        </Button>
      </span>
    );
  if (login?.state === "complete")
    return (
      <span className="text-xs text-emerald-600 dark:text-emerald-400">
        Signed in
      </span>
    );
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={(e) => {
        e.stopPropagation();
        void ctx.logins.start(harness, name);
      }}
    >
      <Icon name="mcp-sync-log-in" className="size-3.5" />
      Sign in
    </Button>
  );
}

/** One provider's cell in the All MCPs matrix. */
function MatrixCell({ ctx, row, cell }: { ctx: Ctx; row: Row; cell: Cell }) {
  const key = `${cell.harness}:${row.name}`;
  if (cell.state === "missing") {
    if (!row.library)
      return <span className="text-xs text-muted-foreground">—</span>;
    return (
      <Button
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={ctx.busy.has(key)}
        onClick={(e) => {
          e.stopPropagation();
          void ctx.run(key, () =>
            ctx.rpc.call("install", { harness: cell.harness, name: row.name }),
          );
        }}
      >
        <Icon
          name={ctx.busy.has(key) ? "mcp-sync-loader" : "mcp-sync-plus"}
          className={cn("size-3.5", ctx.busy.has(key) && "animate-spin")}
        />
        Install
      </Button>
    );
  }
  if (cell.state === "auth")
    return <SignInButton ctx={ctx} harness={cell.harness} name={row.name} />;
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-xs"
      title={cell.message}
    >
      <Dot state={cell.state} />
      <span
        className={cn(
          "truncate",
          cell.state === "failed" && "text-red-600 dark:text-red-400",
        )}
      >
        {cell.message.startsWith("Not approved")
          ? "Not approved"
          : STATE_STYLE[cell.state].label}
      </span>
      {cell.differs ? (
        <span title={OWN_SETUP_HINT}>
          <Icon name="mcp-sync-compare" className="size-3.5 text-amber-500" />
        </span>
      ) : null}
    </span>
  );
}

const OWN_SETUP_HINT =
  "This provider starts the server with a different command or settings than the shared setup the other providers use.";

/** Expanded details: what each provider has, with its actions. */
function RowDetails({ ctx, row }: { ctx: Ctx; row: Row }) {
  const lib = row.library;
  return (
    <div className="border-t border-border bg-muted/30 px-4 py-3 text-xs">
      <div className="divide-y divide-border rounded-md border border-border bg-background">
        {ctx.providers.map((p) => {
          const cell = row.cells[p.harness];
          if (!cell) return null;
          const key = `${p.harness}:${row.name}`;
          const busy = ctx.busy.has(key);
          const installed = cell.state !== "missing";
          return (
            <div
              key={p.harness}
              className="flex flex-wrap items-center gap-2 px-3 py-2"
            >
              <PIcon provider={p} />
              <span className="w-28 shrink-0 font-medium">{p.displayName}</span>
              <span className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
                {installed ? <Dot state={cell.state} /> : null}
                <span className="truncate" title={cell.message}>
                  {cell.message}
                </span>
                {cell.differs ? (
                  <span
                    className="text-amber-600 dark:text-amber-400"
                    title={OWN_SETUP_HINT}
                  >
                    · own setup
                  </span>
                ) : null}
                {cell.shared ? (
                  <span title="Kept in the repository's .mcp.json, so everyone who clones it gets it">
                    · in repo (.mcp.json)
                  </span>
                ) : null}
              </span>
              <span className="flex items-center gap-1">
                {!installed && lib ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void ctx.run(key, () =>
                        ctx.rpc.call("install", {
                          harness: p.harness,
                          name: row.name,
                        }),
                      )
                    }
                  >
                    Install
                  </Button>
                ) : null}
                {cell.state === "auth" ? (
                  <SignInButton ctx={ctx} harness={p.harness} name={row.name} />
                ) : null}
                {cell.differs ? (
                  <>
                    <span
                      title={
                        ctx.project
                          ? "Reinstall this copy the way the other providers in this project run it"
                          : "Replace this provider's copy with the shared setup"
                      }
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void ctx.run(key, () =>
                            ctx.rpc.call("replace", {
                              harness: p.harness,
                              name: row.name,
                            }),
                          )
                        }
                      >
                        {ctx.project ? "Match the others" : "Use shared setup"}
                      </Button>
                    </span>
                    {ctx.project ? null : (
                    <span title="Make this copy the setup new installs use">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void ctx.run(
                            key,
                            () =>
                              ctx.rpc.call("adopt", {
                                harness: p.harness,
                                name: row.name,
                              }),
                            `New installs of ${row.name} now use ${p.displayName}'s setup`,
                          )
                        }
                      >
                        Share this setup
                      </Button>
                    </span>
                    )}
                  </>
                ) : null}
                {installed ? (
                  <ToggleButton
                    ctx={ctx}
                    harness={p.harness}
                    name={row.name}
                    disabled={cell.state === "disabled"}
                    label
                  />
                ) : null}
                {installed ? (
                  <ConfirmButton
                    label={`Remove from ${p.displayName}`}
                    confirmLabel="Remove"
                    disabled={busy}
                    onConfirm={() =>
                      void ctx.run(key, () =>
                        ctx.rpc.call("remove", {
                          harness: p.harness,
                          name: row.name,
                        }),
                      )
                    }
                  />
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ All tab

function AllView({ ctx, rows }: { ctx: Ctx; rows: Row[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const columns = `minmax(12rem,1fr) repeat(${ctx.providers.length}, minmax(7.5rem, 9rem)) 8.5rem`;
  if (!rows.length) return <EmptyState>No MCP servers match.</EmptyState>;
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <div className="min-w-fit">
        <div
          className="grid items-center gap-3 border-b border-border px-4 py-2 text-xs font-medium text-muted-foreground"
          style={{ gridTemplateColumns: columns }}
        >
          <span>Server</span>
          {ctx.providers.map((p) => (
            <span key={p.harness} className="flex items-center gap-1.5">
              <PIcon provider={p} />
              <span className="truncate">{p.displayName}</span>
            </span>
          ))}
          <span />
        </div>
        {rows.map((row) => {
          const expanded = open === row.name;
          const everywhereKey = `everywhere:${row.name}`;
          const toggleable = ctx.providers.filter(
            (p) =>
              canToggle(p.harness) &&
              row.cells[p.harness] &&
              row.cells[p.harness]!.state !== "missing",
          );
          const allOff =
            toggleable.length > 0 &&
            toggleable.every((p) => row.cells[p.harness]!.state === "disabled");
          const needAuth = ctx.providers.filter(
            (p) => row.cells[p.harness]?.state === "auth",
          ).length;
          const signingKey = `signin:${row.name}`;
          return (
            <div
              key={row.name}
              className="border-b border-border last:border-b-0"
            >
              <div
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : row.name)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setOpen(expanded ? null : row.name);
                  }
                }}
                className="grid cursor-pointer items-center gap-3 px-4 py-2 text-sm [@media(hover:hover)]:hover:bg-state-hover"
                style={{ gridTemplateColumns: columns }}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon
                    name={expanded ? "ChevronDown" : "ChevronRight"}
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                  <span className="truncate font-medium">{row.name}</span>
                  {row.library ? (
                    <TransportChip transport={row.library.summary.transport} />
                  ) : null}
                </span>
                {ctx.providers.map((p) => {
                  const cell = row.cells[p.harness];
                  return (
                    <span key={p.harness} className="min-w-0">
                      {cell ? (
                        <MatrixCell ctx={ctx} row={row} cell={cell} />
                      ) : null}
                    </span>
                  );
                })}
                <span className="flex items-center justify-end gap-0.5">
                  {needAuth > 1 ? (
                    <span title={`Sign in everywhere (${needAuth} providers)`}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-amber-600 dark:text-amber-400"
                        aria-label={`Sign in to ${row.name} in ${needAuth} providers`}
                        disabled={ctx.busy.has(signingKey)}
                        onClick={(e) => {
                          e.stopPropagation();
                          void ctx.run(signingKey, async () => {
                            await signInEverywhere(ctx, row);
                            return { done: [], failed: [] };
                          });
                        }}
                      >
                        <Icon
                          name={
                            ctx.busy.has(signingKey)
                              ? "mcp-sync-loader"
                              : "mcp-sync-log-in"
                          }
                          className={cn(
                            "size-4",
                            ctx.busy.has(signingKey) && "animate-spin",
                          )}
                        />
                      </Button>
                    </span>
                  ) : null}
                  {toggleable.length ? (
                    <span
                      title={allOff ? "Enable everywhere" : "Disable everywhere"}
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        className={cn(
                          allOff ? "text-muted-foreground/60" : "text-muted-foreground",
                        )}
                        aria-label={`${allOff ? "Enable" : "Disable"} ${row.name} everywhere`}
                        disabled={ctx.busy.has(everywhereKey)}
                        onClick={(e) => {
                          e.stopPropagation();
                          void ctx.run(everywhereKey, () =>
                            ctx.rpc.call("setEnabledEverywhere", {
                              name: row.name,
                              enabled: allOff,
                            }),
                          );
                        }}
                      >
                        <Icon name="mcp-sync-power" className="size-4" />
                      </Button>
                    </span>
                  ) : null}
                  {row.missing.length > 0 &&
                  row.missing.length < ctx.providers.length + 1 ? (
                    <span title={`Install in ${row.missing.length} more provider${row.missing.length > 1 ? "s" : ""}`}>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground"
                      aria-label={`Install in ${row.missing.length} more provider${row.missing.length > 1 ? "s" : ""}`}
                      disabled={ctx.busy.has(everywhereKey)}
                      onClick={(e) => {
                        e.stopPropagation();
                        void ctx.run(everywhereKey, () =>
                          ctx.rpc.call("installEverywhere", { name: row.name }),
                        );
                      }}
                    >
                      <Icon
                        name={
                          ctx.busy.has(everywhereKey)
                            ? "mcp-sync-loader"
                            : "mcp-sync-copy-plus"
                        }
                        className={cn(
                          "size-4",
                          ctx.busy.has(everywhereKey) && "animate-spin",
                        )}
                      />
                    </Button>
                    </span>
                  ) : null}
                  <ConfirmButton
                    label="Remove from every provider and the library"
                    confirmLabel="Remove all"
                    disabled={ctx.busy.has(everywhereKey)}
                    onConfirm={() =>
                      void ctx.run(everywhereKey, () =>
                        ctx.rpc.call("removeEverywhere", { name: row.name }),
                      )
                    }
                  />
                </span>
              </div>
              {expanded ? <RowDetails ctx={ctx} row={row} /> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ provider tab

function Section({
  title,
  count,
  tone,
  children,
  action,
}: {
  title: string;
  count: number;
  tone?: CellState;
  children: ReactNode;
  action?: ReactNode;
}) {
  if (!count) return null;
  return (
    <section className="mt-5">
      <div className="mb-2 flex items-center gap-2">
        {tone ? <Dot state={tone} /> : null}
        <h2 className="text-sm font-medium">{title}</h2>
        <span className="text-xs text-muted-foreground">{count}</span>
        <span className="flex-1" />
        {action}
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        {children}
      </ul>
    </section>
  );
}

function ProviderRow({
  ctx,
  row,
  provider,
}: {
  ctx: Ctx;
  row: Row;
  provider: ActiveProvider;
}) {
  const [open, setOpen] = useState(false);
  const cell = row.cells[provider.harness]!;
  const summary = cell.summary ?? row.library?.summary ?? null;
  const key = `${provider.harness}:${row.name}`;
  const busy = ctx.busy.has(key);
  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen(!open);
          }
        }}
        className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm [@media(hover:hover)]:hover:bg-state-hover"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{row.name}</span>
            {summary ? <TransportChip transport={summary.transport} /> : null}
            {cell.differs ? (
              <span
                className="text-xs text-amber-600 dark:text-amber-400"
                title={OWN_SETUP_HINT}
              >
                own setup
              </span>
            ) : null}
            {cell.state === "missing" && row.disabledEverywhere ? (
              <span className="text-xs text-muted-foreground">
                disabled everywhere · skipped by Install all
              </span>
            ) : null}
          </div>
        </div>
        {cell.state !== "missing" &&
        cell.state !== "connected" &&
        cell.state !== "disabled" ? (
          <span
            className={cn(
              "hidden max-w-[16rem] truncate text-xs sm:inline",
              cell.state === "failed"
                ? "text-red-600 dark:text-red-400"
                : "text-muted-foreground",
            )}
            title={cell.message}
          >
            {cell.message}
          </span>
        ) : null}
        <span
          className="flex shrink-0 items-center gap-1"
          onClick={(e) => e.stopPropagation()}
        >
          {cell.state === "missing" ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void ctx.run(key, () =>
                  ctx.rpc.call("install", {
                    harness: provider.harness,
                    name: row.name,
                  }),
                )
              }
            >
              <Icon
                name={busy ? "mcp-sync-loader" : "mcp-sync-plus"}
                className={cn("size-3.5", busy && "animate-spin")}
              />
              Install
            </Button>
          ) : null}
          {cell.state === "auth" ? (
            <SignInButton
              ctx={ctx}
              harness={provider.harness}
              name={row.name}
            />
          ) : null}
          {cell.state === "connected" ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Dot state="connected" />
              {cell.message}
            </span>
          ) : null}
          {cell.state === "checking" ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Dot state="checking" />
              Checking…
            </span>
          ) : null}
          {cell.state !== "missing" ? (
            <ToggleButton
              ctx={ctx}
              harness={provider.harness}
              name={row.name}
              disabled={cell.state === "disabled"}
            />
          ) : null}
        </span>
      </div>
      {open ? <RowDetails ctx={ctx} row={row} /> : null}
    </li>
  );
}

function ProviderView({
  ctx,
  rows,
  provider,
  snapshot,
}: {
  ctx: Ctx;
  rows: Row[];
  provider: ActiveProvider;
  snapshot: Snapshot;
}) {
  const groups = groupForProvider(rows, provider.harness);
  const attention = [...groups.attention].sort(
    (a, b) =>
      STATE_ORDER[a.cells[provider.harness]!.state] -
      STATE_ORDER[b.cells[provider.harness]!.state],
  );
  const needAuth = attention.filter(
    (r) => r.cells[provider.harness]!.state === "auth",
  );
  const read = snapshot.scan?.reads.find((r) => r.harness === provider.harness);
  const check = snapshot.checks[provider.harness];
  const allKey = `all:${provider.harness}`;
  const bulk = groups.missing.filter((r) => !r.disabledEverywhere);
  const [signingAll, setSigningAll] = useState(false);
  const signInAll = async () => {
    setSigningAll(true);
    try {
      for (const row of needAuth) {
        const result = await ctx.logins.start(provider.harness, row.name);
        if (result.state === "manual") break;
      }
    } finally {
      setSigningAll(false);
    }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-4 py-3">
        <PIcon provider={provider} className="size-5" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">{provider.displayName}</div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">
            {read?.path}
            {read?.status === "error" ? ` — ${read.issue}` : ""}
          </div>
        </div>
        {needAuth.length > 1 && provider.harness !== "antigravity" ? (
          <Button
            variant="outline"
            size="sm"
            disabled={signingAll}
            onClick={() => void signInAll()}
          >
            <Icon name="mcp-sync-log-in" className="size-3.5" />
            Sign in to {needAuth.length}
          </Button>
        ) : null}
        <Button
          size="sm"
          disabled={!bulk.length || ctx.busy.has(allKey)}
          onClick={() =>
            void ctx.run(
              allKey,
              () =>
                ctx.rpc.call("installAllMissing", {
                  harness: provider.harness,
                }),
              `Installed ${bulk.length} servers in ${provider.displayName}`,
            )
          }
        >
          <Icon
            name={
              ctx.busy.has(allKey) ? "mcp-sync-loader" : "mcp-sync-copy-plus"
            }
            className={cn("size-3.5", ctx.busy.has(allKey) && "animate-spin")}
          />
          {bulk.length
            ? `Install all missing (${bulk.length})`
            : "Everything installed"}
        </Button>
      </div>
      {check?.error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {check.error}
        </p>
      ) : null}
      <Section title="Working" count={groups.working.length} tone="connected">
        {groups.working.map((row) => (
          <ProviderRow key={row.name} ctx={ctx} row={row} provider={provider} />
        ))}
      </Section>
      <Section title="Checking" count={groups.checking.length} tone="checking">
        {groups.checking.map((row) => (
          <ProviderRow key={row.name} ctx={ctx} row={row} provider={provider} />
        ))}
      </Section>
      <Section
        title="Installed, not working"
        count={attention.length}
        tone="failed"
      >
        {attention.map((row) => (
          <ProviderRow key={row.name} ctx={ctx} row={row} provider={provider} />
        ))}
      </Section>
      <Section title="Disabled" count={groups.disabled.length} tone="disabled">
        {groups.disabled.map((row) => (
          <ProviderRow key={row.name} ctx={ctx} row={row} provider={provider} />
        ))}
      </Section>
      <Section
        title="Not installed here"
        count={groups.missing.length}
        tone="missing"
      >
        {groups.missing.map((row) => (
          <ProviderRow key={row.name} ctx={ctx} row={row} provider={provider} />
        ))}
      </Section>
      {check?.externals.length ? (
        <Section
          title={`Managed by ${provider.displayName} (plugins, connectors, project scope)`}
          count={check.externals.length}
        >
          {check.externals.map((ext) => (
            <li
              key={ext.name}
              className="flex items-center gap-3 px-4 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">{ext.name}</span>
              <span className="text-xs text-muted-foreground">
                {ext.kind === "plugin"
                  ? "plugin"
                  : ext.kind === "connector"
                    ? "claude.ai"
                    : "local"}
              </span>
              <span
                className="flex max-w-[18rem] items-center gap-1.5 text-xs text-muted-foreground"
                title={ext.status.message}
              >
                <Dot state={ext.status.state} />
                <span className="truncate">{ext.status.message}</span>
              </span>
            </li>
          ))}
        </Section>
      ) : null}
      {!groups.working.length &&
      !attention.length &&
      !groups.disabled.length &&
      !groups.missing.length &&
      !groups.checking.length ? (
        <div className="mt-5">
          <EmptyState>No MCP servers yet.</EmptyState>
        </div>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ add

const AGENT_PROMPT = (link: string, project: ProjectInfo | null) =>
  project
    ? `Install the MCP server described at ${link} for the ${project.name} project only, in every agent provider I use in bb. ` +
      `Follow the mcp-sync skill: read the install instructions on that page, run \`bb mcp-sync add --project ${project.id}\` with the snippet they give ` +
      `(ask me for any API key it needs and pass it with --config-stdin), then run \`bb mcp-sync login <name> --project ${project.id}\` if it needs a sign-in.`
    : `Install the MCP server described at ${link} into every agent provider I use in bb. ` +
      "Follow the mcp-sync skill: read the install instructions on that page, run `bb mcp-sync add` with the snippet they give " +
      "(ask me for any API key it needs and pass it with --config-stdin), then run `bb mcp-sync login <name>` if it needs a sign-in.";

/** On a project page: servers from the global list that can be copied in. */
function useGlobalNames(enabled: boolean, have: Set<string>) {
  const rpc = useRpc<typeof rpcContract>();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void rpc
      .call("snapshot", null)
      .then((snap) => {
        if (live) setNames((snap.scan?.library ?? []).map((l) => l.name));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [rpc, enabled]);
  return names.filter((n) => !have.has(n));
}

function AddPanel({
  ctx,
  have,
  onDone,
  onClose,
}: {
  ctx: Ctx;
  /** Names already in this list. */
  have: Set<string>;
  onDone: (name: string) => void;
  onClose: () => void;
}) {
  const navigate = useBbNavigate();
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [link, setLink] = useState("");
  const [shared, setShared] = useState(false);
  const [copy, setCopy] = useState("");
  const globalNames = useGlobalNames(!!ctx.project, have);
  const [targets, setTargets] = useState<Harness[]>(() =>
    ctx.providers.map((p) => p.harness),
  );
  const busy = ctx.busy.has("add");
  const isDocsLink = /^https?:\/\/\S+$/.test(text.trim()) &&
    !/\/(mcp|sse)\/?$/.test(text.trim()) && !/\bmcp\./.test(text.trim());
  const add = () =>
    void ctx.run(
      "add",
      async () => {
        const result = await ctx.rpc.call("add", {
          text,
          ...(name.trim() ? { name: name.trim() } : {}),
          harnesses: targets,
          ...(ctx.project && shared && targets.includes("claude")
            ? { shared: true }
            : {}),
        });
        if (result.names.length && !result.failed.length) {
          setText("");
          setName("");
          onDone(result.names.length === 1 ? result.names[0] : "");
        }
        return result;
      },
      "Added. Status checks are running; sign in where it asks.",
    );
  const askAgent = (url: string) => {
    navigate.toCompose({
      initialPrompt: AGENT_PROMPT(url, ctx.project),
      focusPrompt: true,
      ...(ctx.project ? { projectId: ctx.project.id } : {}),
    });
    onClose();
  };
  const copyIn = () =>
    void ctx.run(
      "copy",
      async () => {
        const result = await ctx.rpc.call("installEverywhere", { name: copy });
        if (!result.failed.length) {
          onDone(copy);
          setCopy("");
        }
        return result;
      },
      `${copy} added to ${ctx.project?.name ?? "this project"}`,
    );
  return (
    <div className="mt-4 space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">
          {ctx.project
            ? `Add an MCP server to ${ctx.project.name}`
            : "Add an MCP server"}
        </h2>
        <span className="flex-1" />
        <button
          className="text-muted-foreground"
          aria-label="Close"
          onClick={onClose}
        >
          <Icon name="X" className="size-3.5" />
        </button>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={5}
        spellCheck={false}
        aria-label="Install snippet"
        placeholder={
          'Paste what the server\'s docs say to install, for example:\n{ "mcpServers": { "linear": { "url": "https://mcp.linear.app/mcp" } } }\nclaude mcp add --transport http sentry https://mcp.sentry.dev/mcp\nnpx -y @modelcontextprotocol/server-memory\nhttps://mcp.example.com/mcp'
        }
        className="block w-full resize-y rounded-md border border-border bg-background px-3 py-2 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      {isDocsLink ? (
        <p className="text-xs text-muted-foreground">
          This looks like a docs page rather than a server address.{" "}
          <button
            className="text-primary underline-offset-2 [@media(hover:hover)]:hover:underline"
            onClick={() => askAgent(text.trim())}
          >
            Ask an agent to install it from this page
          </button>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-56">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (optional)"
            aria-label="Server name"
          />
        </div>
        {ctx.providers.map((p) => (
          <label
            key={p.harness}
            className="flex items-center gap-1.5 text-sm text-muted-foreground"
          >
            <input
              type="checkbox"
              checked={targets.includes(p.harness)}
              onChange={(e) =>
                setTargets((t) =>
                  e.target.checked
                    ? [...t, p.harness]
                    : t.filter((h) => h !== p.harness),
                )
              }
            />
            <PIcon provider={p} />
            {p.displayName}
          </label>
        ))}
        {ctx.project && targets.includes("claude") ? (
          <label
            className="flex items-center gap-1.5 text-sm text-muted-foreground"
            title="Claude Code's copy goes into the repository's .mcp.json, so everyone who clones it gets the server. Leave off to keep it on this machine only."
          >
            <input
              type="checkbox"
              checked={shared}
              onChange={(e) => setShared(e.target.checked)}
            />
            Share via the repo (.mcp.json)
          </label>
        ) : null}
        <span className="flex-1" />
        <Button
          size="sm"
          disabled={busy || !text.trim() || !targets.length}
          onClick={add}
        >
          <Icon
            name={busy ? "mcp-sync-loader" : "mcp-sync-copy-plus"}
            className={cn("size-3.5", busy && "animate-spin")}
          />
          {targets.length === ctx.providers.length
            ? "Add to all providers"
            : `Add to ${targets.length}`}
        </Button>
      </div>
      {ctx.project && globalNames.length ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="text-xs text-muted-foreground">
            Or copy one from your global list:
          </span>
          <select
            value={copy}
            onChange={(e) => setCopy(e.target.value)}
            aria-label="Global server to copy"
            className="h-8 rounded-md border border-border bg-background px-2 text-sm"
          >
            <option value="">Choose a server…</option>
            {globalNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            disabled={!copy || ctx.busy.has("copy")}
            onClick={copyIn}
          >
            Copy into {ctx.project.name}
          </Button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
        <span className="text-xs text-muted-foreground">
          Only have a docs link?
        </span>
        <div className="min-w-[16rem] flex-1">
          <Input
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://github.com/…/README"
            aria-label="Docs link"
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={!/^https?:\/\/\S+$/.test(link.trim())}
          onClick={() => askAgent(link.trim())}
        >
          <Icon name="Bot" className="size-3.5" />
          Ask an agent
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ page

/** `project/<id>` opens a project's own servers; anything else the global list. */
const projectFromSubPath = (subPath: string) => {
  const match = /^project\/([^/]+)/.exec(subPath);
  return match ? decodeURIComponent(match[1]) : null;
};

const PANEL = "mcp";

/** Switches between the global list and each project's own servers. */
function ScopeBar({ current }: { current: string | null }) {
  const navigate = useBbNavigate();
  const projects = useProjects();
  const go = (id: string | null) =>
    navigate.toPluginPanel(PANEL, { subPath: id ? `project/${id}` : "" });
  const withServers = (projects ?? []).filter(
    (p) => p.path && (p.count > 0 || p.id === current),
  );
  const others = (projects ?? []).filter(
    (p) => p.path && p.count === 0 && p.id !== current,
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Which servers">
      <ScopeChip active={!current} onClick={() => go(null)}>
        <Icon name="mcp-sync-globe" className="size-3.5" />
        Global
      </ScopeChip>
      {withServers.map((p) => (
        <ScopeChip key={p.id} active={p.id === current} onClick={() => go(p.id)}>
          <Icon name="mcp-sync-folder" className="size-3.5" />
          {p.name}
          <span className="text-xs text-muted-foreground">{p.count}</span>
        </ScopeChip>
      ))}
      {others.length ? (
        <select
          value=""
          onChange={(e) => e.target.value && go(e.target.value)}
          aria-label="Open another project"
          className="h-7 rounded-full border border-dashed border-border bg-transparent px-2 text-xs text-muted-foreground"
        >
          <option value="">Another project…</option>
          {others.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

function ScopeChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-sm",
        active
          ? "border-foreground bg-foreground text-background [&_span]:text-background/70"
          : "border-border text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function McpSyncPage({ subPath }: { subPath: string }) {
  const projectId = projectFromSubPath(subPath);
  return <ScopedPage key={projectId ?? "global"} projectId={projectId} />;
}

function ScopedPage({ projectId }: { projectId: string | null }) {
  const { rpc, snapshot, loadError, load } = useMcpSync(projectId);
  const actions = useActions(rpc);
  const logins = useLogins(rpc, actions.note);
  const [tab, setTab] = useState<"all" | Harness>("all");
  const [query, setQuery] = useState("");
  const providers = activeProviders(snapshot);
  const rows = useMemo(() => buildRows(snapshot), [snapshot]);
  const visible = rows.filter((row) => matches(row, query));
  const unsupported = (snapshot?.providers ?? []).filter((p) => !p.harness);
  const current = providers.find((p) => p.harness === tab);
  useEffect(() => {
    if (tab !== "all" && snapshot && !current) setTab("all");
  }, [tab, snapshot, current]);
  const ctx: Ctx = {
    rpc,
    busy: actions.busy,
    run: actions.run,
    note: actions.note,
    logins,
    providers,
    project: snapshot?.project ?? null,
  };
  const project = snapshot?.project ?? null;
  const [adding, setAdding] = useState(false);
  const checking = (snapshot?.checking.length ?? 0) > 0;
  const libraryCount = rows.filter((r) => r.library).length;
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-6xl px-4 pb-8 pt-3 md:px-6 md:pt-5">
        <ScopeBar current={projectId} />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">
            {projectId ? `${project?.name ?? "Project"} MCP servers` : "MCP servers"}
          </h1>
          <span className="text-sm text-muted-foreground">{libraryCount}</span>
          <span className="flex-1" />
          {checking ? (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Icon name="mcp-sync-loader" className="size-3.5 animate-spin" />
              Checking connections…
            </span>
          ) : snapshot?.checkedAt ? (
            <span className="text-xs text-muted-foreground">
              Checked {new Date(snapshot.checkedAt).toLocaleTimeString()}
            </span>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => void load(true)}>
            <Icon name="mcp-sync-refresh" className="size-3.5" />
            Refresh
          </Button>
          <Button size="sm" onClick={() => setAdding(!adding)}>
            <Icon name="mcp-sync-plus" className="size-3.5" />
            Add MCP
          </Button>
        </div>

        {projectId ? (
          <p className="mt-1 text-sm text-muted-foreground">
            Servers only agents working in{" "}
            <span className="font-mono text-xs">{project?.path ?? "this project"}</span>{" "}
            load, on top of the global list. Claude Code keeps them in
            ~/.claude.json for this folder (or the repo's .mcp.json), Codex in
            .codex/config.toml, Antigravity in a project plugin in
            .agents/plugins/project (its tools show as project_&lt;name&gt;).
            {snapshot?.globalOnly.length
              ? ` ${snapshot.globalOnly.map((p) => p.displayName).join(", ")} ${snapshot.globalOnly.length > 1 ? "have" : "has"} no project servers, so ${snapshot.globalOnly.length > 1 ? "they are" : "it is"} not shown.`
              : ""}
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">
            One shared library for{" "}
            {providers.map((p) => p.displayName).join(", ") || "your providers"}.
            Credentials in env and headers travel with a server; OAuth sign-ins
            are per provider.
          </p>
        )}
        {snapshot?.scan?.reads
          .filter((r) => r.issue && r.entries.length)
          .map((r) => (
            <p key={r.harness} className="mt-1 text-xs text-amber-600 dark:text-amber-400">
              {providers.find((p) => p.harness === r.harness)?.displayName}: {r.issue}
            </p>
          ))}
        {adding && providers.length ? (
          <AddPanel
            ctx={ctx}
            have={new Set(rows.map((r) => r.name))}
            onDone={(name) => {
              setAdding(false);
              setTab("all");
              setQuery(name);
            }}
            onClose={() => setAdding(false)}
          />
        ) : null}

        <div
          className="mt-4 flex gap-1 overflow-x-auto border-b border-border"
          role="tablist"
        >
          <TabButton active={tab === "all"} onClick={() => setTab("all")}>
            <Icon name="mcp-sync-library" className="size-4" />
            All MCPs
            <Count>{libraryCount}</Count>
          </TabButton>
          {providers.map((p) => {
            const installed = rows.filter((r) => {
              const s = r.cells[p.harness]?.state;
              return s && s !== "missing";
            }).length;
            const broken = rows.filter((r) => {
              const s = r.cells[p.harness]?.state;
              return s === "auth" || s === "failed";
            }).length;
            return (
              <TabButton
                key={p.harness}
                active={tab === p.harness}
                onClick={() => setTab(p.harness)}
              >
                <PIcon provider={p} />
                {p.displayName}
                <Count>
                  {installed}/{libraryCount}
                </Count>
                {broken ? <Dot state="failed" /> : null}
              </TabButton>
            );
          })}
        </div>

        {actions.notes.length ? (
          <div className="mt-3 space-y-1.5">
            {actions.notes.map((n) => (
              <div
                key={n.id}
                role={n.tone === "error" ? "alert" : "status"}
                className={cn(
                  "flex items-start gap-2 rounded-md border px-3 py-2 text-sm",
                  n.tone === "error"
                    ? "border-destructive/40 text-destructive"
                    : "border-border text-muted-foreground",
                )}
              >
                <span className="flex-1">{n.text}</span>
                <button
                  className="text-muted-foreground"
                  aria-label="Dismiss"
                  onClick={() => actions.dismiss(n.id)}
                >
                  <Icon name="X" className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {loadError || snapshot?.error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {loadError ?? snapshot?.error}
          </p>
        ) : null}

        <div className="mt-4">
          {!snapshot ? (
            <EmptyState>Reading MCP configurations…</EmptyState>
          ) : projectId && !rows.length ? (
            <EmptyState>
              {project?.name ?? "This project"} has no MCP servers of its own.
              Use Add MCP to give its agents one, or copy one in from the
              global list.
            </EmptyState>
          ) : !providers.length ? (
            <EmptyState>
              None of the enabled providers keeps an MCP config this plugin can
              read.
            </EmptyState>
          ) : (
            <>
              {tab === "all" ? (
                <>
                  <div className="mb-3 max-w-sm">
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search servers…"
                      aria-label="Search servers"
                    />
                  </div>
                  <AllView ctx={ctx} rows={visible} />
                </>
              ) : current ? (
                <ProviderView
                  ctx={ctx}
                  rows={rows}
                  provider={current}
                  snapshot={snapshot}
                />
              ) : null}
            </>
          )}
        </div>
        {unsupported.length ? (
          <p className="mt-4 text-xs text-muted-foreground">
            Not synced yet: {unsupported.map((p) => p.displayName).join(", ")}{" "}
            (their MCP configuration format is not supported).
          </p>
        ) : null}
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        "-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm",
        active
          ? "border-foreground font-medium text-foreground"
          : "border-transparent text-muted-foreground [@media(hover:hover)]:hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Count({ children }: { children: ReactNode }) {
  return <span className="text-xs text-muted-foreground">{children}</span>;
}

/** On a project's New thread page: how many servers it keeps, and a way in. */
function ProjectMcpSection({ projectId }: { projectId: string | null }) {
  const navigate = useBbNavigate();
  const projects = useProjects();
  if (!projectId) return null;
  const project = projects?.find((p) => p.id === projectId);
  if (!project?.path) return null;
  return (
    <button
      onClick={() =>
        navigate.toPluginPanel(PANEL, { subPath: `project/${projectId}` })
      }
      className="flex w-full items-center gap-2 rounded-md border border-border px-3 py-2 text-left text-sm text-muted-foreground [@media(hover:hover)]:hover:bg-muted/50 [@media(hover:hover)]:hover:text-foreground"
    >
      <Icon name="mcp-sync-plug" className="size-4" />
      <span className="flex-1">
        {project.count
          ? `${project.count} MCP server${project.count === 1 ? "" : "s"} only for ${project.name}`
          : `No MCP servers only for ${project.name}`}
      </span>
      <span className="text-xs">{project.count ? "Manage" : "Add"}</span>
      <Icon name="ChevronRight" className="size-3.5" />
    </button>
  );
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "quiet-sign-in-warnings",
    mount: ({ pluginId, signal }) =>
      mountQuiet({
        signal,
        enabled: async () => {
          const response = await fetch(
            `/api/v1/plugins/${encodeURIComponent(pluginId)}/http/prefs`,
            { signal },
          );
          if (!response.ok) return true;
          const body = (await response.json()) as { hideSignInWarnings?: unknown };
          return body.hideSignInWarnings !== false;
        },
      }),
  });
  for (const name of ICON_NAMES)
    app.experimental_icons.register({
      name: `mcp-sync-${name}`,
      component: iconComponent(name),
    });
  app.slots.navPanel({
    id: "mcp-sync",
    title: "MCP Sync",
    icon: "mcp-sync-plug",
    path: PANEL,
    component: McpSyncPage,
  });
  app.experimental_sidebarFooter.register({
    kind: "action",
    id: "mcp-sync",
    label: "MCP Sync",
    icon: "mcp-sync-mcp",
    onActivate: ({ navigate }) => navigate.toPluginPanel(PANEL),
  });
  app.slots.homepageSection({
    id: "project-mcp",
    title: "Project MCP servers",
    component: ProjectMcpSection,
  });
});
