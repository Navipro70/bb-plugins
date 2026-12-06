import { useCallback, useEffect, useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  experimental_usePluginId as usePluginId,
  experimental_useSidebarThreads as useSidebarThreads,
  useComposer,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { ComposerUsageResponse, usageHudRpcContract } from "../contract";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import {
  barToneClass,
  formatCompactWindowLabel,
  formatShortCountdown,
  formatShortPillPrefix,
  getTone,
} from "./format";
import { UsageHudCard } from "./SidebarUsageCard";

const POLL_MS = 2 * 60_000;
const TICK_MS = 30_000;

// Keep last known composer pill response per provider/model/project so
// remounts and refreshes never blank out the indicator.
const composerCache = new Map<string, ComposerUsageResponse>();
let hydratedPluginId: string | null = null;

function storageKeyFor(pluginId: string): string {
  return `bb.${pluginId}.composer-cache.v1`;
}

function hydrateComposerCache(pluginId: string): void {
  if (hydratedPluginId === pluginId) return;
  hydratedPluginId = pluginId;
  try {
    const raw = window.localStorage.getItem(storageKeyFor(pluginId));
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, ComposerUsageResponse>;
    if (!parsed || typeof parsed !== "object") return;
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === "object" && !composerCache.has(k)) {
        composerCache.set(k, v);
      }
    }
  } catch {
    // ignore invalid storage payload
  }
}

function persistComposerCache(pluginId: string): void {
  try {
    const entries = Array.from(composerCache.entries()).slice(-24);
    window.localStorage.setItem(
      storageKeyFor(pluginId),
      JSON.stringify(Object.fromEntries(entries)),
    );
  } catch {
    // ignore storage quota errors
  }
}

function cacheKey(
  providerId: string,
  model: string | null,
  projectId: string | null,
): string {
  return `${providerId}|${model ?? ""}|${projectId ?? ""}`;
}

export function ComposerUsagePill() {
  const pluginId = usePluginId();
  const composer = useComposer();
  const rpc = useRpc<typeof usageHudRpcContract>();
  const portalProps = usePortalScopeProps();
  const sidebarThreads = useSidebarThreads();

  hydrateComposerCache(pluginId);

  const threadId =
    composer.scope.kind === "thread" ? composer.scope.threadId : null;
  const projectId =
    composer.scope.kind === "thread" || composer.scope.kind === "new-thread"
      ? composer.scope.projectId
      : null;

  const threadSummary = useMemo(
    () =>
      threadId
        ? sidebarThreads.threads.find((t) => t.id === threadId) ?? null
        : null,
    [sidebarThreads.threads, threadId],
  );

  const hostId = threadSummary?.host?.id ?? null;
  const providerId =
    composer.selection?.providerId ?? threadSummary?.providerId ?? null;
  const model = composer.selection?.model ?? null;

  const key = providerId ? cacheKey(providerId, model, projectId) : null;

  const [data, setData] = useState<ComposerUsageResponse | null>(() =>
    key ? composerCache.get(key) ?? null : null,
  );
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Immediately show cached entry when switching provider/model without blanking.
  useEffect(() => {
    if (!key) return;
    const cached = composerCache.get(key);
    if (cached) {
      setData(cached);
    }
  }, [key]);

  const load = useCallback(
    (force: boolean) => {
      if (!providerId || !key) return;
      rpc
        .call("getComposerUsage", {
          providerId,
          model,
          projectId,
          hostId,
          force,
        })
        .then(
          (res) => {
            composerCache.set(key, res);
            persistComposerCache(pluginId);
            setData(res);
          },
          () => {},
        );
    },
    [rpc, providerId, model, projectId, hostId, key, pluginId],
  );

  useEffect(() => {
    load(false);
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        load(false);
      }
    }, POLL_MS);
    return () => window.clearInterval(poll);
  }, [load]);

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), TICK_MS);
    return () => window.clearInterval(tick);
  }, []);

  useRealtime("usage-changed", () => load(false));

  if (!providerId || !data || !data.visible) {
    return null;
  }

  const win = data.activeWindow;
  if (data.status !== "ok" && !win) {
    if (data.status !== "unauthenticated" && data.status !== "expired") {
      return null;
    }
  }

  const pct = win ? Math.max(0, Math.round(win.usedPercent)) : null;
  const clamped = pct !== null ? Math.min(100, pct) : 0;
  const prefix = win ? formatShortPillPrefix(win) : "";
  const countdown =
    win && data.showResetInPill
      ? formatShortCountdown(win.resetsAt, nowMs)
      : null;
  const tone = pct !== null ? getTone(pct) : "normal";

  const ariaLabel = win
    ? `${data.displayName} ${formatCompactWindowLabel(win)}: ${pct}% used${countdown ? `, resets in ${countdown}` : ""}`
    : `${data.displayName} usage: ${data.status}`;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          title={ariaLabel}
          className={cn(
            "uh-pill flex h-8 min-w-[3.25rem] shrink-0 cursor-pointer flex-col items-stretch justify-center gap-[2px] rounded-md px-1.5 py-0.5 tabular-nums select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            open && "bg-accent",
          )}
        >
          {pct !== null ? (
            <>
              <span className="flex items-baseline justify-between gap-1 text-[10px] leading-none">
                {prefix ? (
                  <span className="text-muted-foreground/80">{prefix}</span>
                ) : null}
                <span
                  className={cn(
                    "font-semibold",
                    tone === "critical"
                      ? "text-destructive"
                      : tone === "warning"
                        ? "text-amber-500"
                        : "text-foreground/90",
                  )}
                >
                  {pct}%
                </span>
              </span>
              <span
                aria-hidden="true"
                className="block h-[2px] w-full overflow-hidden rounded-full bg-muted-foreground/20"
              >
                <span
                  className={cn("block h-full rounded-full", barToneClass(pct))}
                  style={{ width: `${Math.max(clamped, clamped > 0 ? 6 : 0)}%` }}
                />
              </span>
              {countdown ? (
                <span className="text-center text-[9px] leading-none text-muted-foreground/75">
                  {countdown}
                </span>
              ) : null}
            </>
          ) : (
            <span className="flex items-center justify-center gap-1 text-[10px] font-medium leading-none text-amber-500">
              <span
                aria-hidden="true"
                className="size-1.5 rounded-full bg-amber-500"
              />
              {data.status === "expired" ? "Expired" : "Sign in"}
            </span>
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          {...portalProps}
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-[296px] outline-none"
        >
          <UsageHudCard surface="popover" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
