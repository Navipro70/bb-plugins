import { useCallback, useEffect, useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useComposer,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  ComposerUsageResponse,
  UsageWindow,
  usageHudRpcContract,
} from "../contract";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import {
  barToneClass,
  filterActiveWindows,
  formatCompactWindowLabel,
  formatLongCountdown,
  formatPercent,
  formatShortCountdown,
  formatShortPillPrefix,
  getTone,
  strokeToneClass,
  textToneClass,
} from "./format";

const POLL_MS = 2 * 60_000;
const TICK_MS = 30_000;

function QuotaRing({
  usedPercent,
  size = 15,
}: {
  usedPercent: number;
  size?: number;
}) {
  const strokeWidth = 2;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, usedPercent));
  const offset = circumference * (1 - clamped / 100);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      className="shrink-0 -rotate-90"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth={strokeWidth}
        className="stroke-muted-foreground/25"
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        className={cn("uh-ring-progress", strokeToneClass(clamped))}
      />
    </svg>
  );
}

function PopoverWindowRow({
  window: w,
  active,
  nowMs,
}: {
  window: UsageWindow;
  active: boolean;
  nowMs: number;
}) {
  const clamped = Math.max(0, Math.min(100, w.usedPercent));
  const resetText = formatLongCountdown(w.resetsAt, nowMs);
  return (
    <div
      className={cn(
        "rounded-md px-2 py-1.5",
        active && "bg-muted/60 ring-1 ring-border/70",
      )}
    >
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span
          className={cn(
            "truncate",
            active ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {formatCompactWindowLabel(w)}
        </span>
        <span
          className={cn(
            "shrink-0 tabular-nums font-medium",
            getTone(w.usedPercent) === "normal"
              ? "text-foreground"
              : textToneClass(w.usedPercent),
          )}
        >
          {formatPercent(w.usedPercent)}
        </span>
      </div>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", barToneClass(w.usedPercent))}
          style={{ width: `${Math.max(clamped, clamped > 0 ? 3 : 0)}%` }}
        />
      </div>
      {resetText ? (
        <p className="mt-1 text-[11px] leading-tight text-muted-foreground">
          {resetText}
        </p>
      ) : null}
    </div>
  );
}

export function ComposerUsagePill() {
  const composer = useComposer();
  const rpc = useRpc<typeof usageHudRpcContract>();
  const navigate = useBbNavigate();
  const portalProps = usePortalScopeProps();
  const sidebarThreads = useSidebarThreads();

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

  const [data, setData] = useState<ComposerUsageResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(
    (force: boolean) => {
      if (!providerId) return;
      if (force) setRefreshing(true);
      rpc
        .call("getComposerUsage", {
          providerId,
          model,
          projectId,
          hostId,
          force,
        })
        .then(
          (res) => setData(res),
          () => {},
        )
        .finally(() => {
          if (force) setRefreshing(false);
        });
    },
    [rpc, providerId, model, projectId, hostId],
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

  // Handle non-ok states (unauthenticated / expired) with a compact status dot.
  const win = data.activeWindow;
  if (data.status !== "ok" && !win) {
    if (data.status !== "unauthenticated" && data.status !== "expired") {
      return null;
    }
  }

  const pct = win ? Math.max(0, Math.round(win.usedPercent)) : null;
  const prefix = win ? formatShortPillPrefix(win) : "";
  const countdown =
    win && data.showResetInPill
      ? formatShortCountdown(win.resetsAt, nowMs)
      : null;
  const tone = pct !== null ? getTone(pct) : "normal";

  const activeWindows = filterActiveWindows(data.windows, nowMs);
  const windowsToShow =
    activeWindows.length > 0 ? activeWindows : data.windows;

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
            "uh-pill inline-flex h-7 max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-transparent px-2 text-xs tabular-nums select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            open && "bg-accent text-foreground",
            tone === "critical"
              ? "text-destructive"
              : tone === "warning"
                ? "text-amber-500"
                : "text-muted-foreground",
          )}
        >
          {pct !== null ? (
            <>
              <QuotaRing usedPercent={pct} />
              <span className="flex items-center gap-1 leading-none">
                {prefix ? (
                  <span className="font-medium opacity-80">{prefix}</span>
                ) : null}
                <span
                  className={cn(
                    "font-medium",
                    tone === "normal" && "text-foreground/90",
                  )}
                >
                  {pct}%
                </span>
                {countdown ? (
                  <span className="text-[11px] opacity-65">· {countdown}</span>
                ) : null}
              </span>
            </>
          ) : (
            <>
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-amber-500"
              />
              <span className="font-medium leading-none">
                {data.status === "expired" ? "Expired" : "Sign in"}
              </span>
            </>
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
          className="z-50 w-72 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg outline-none"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <ProviderIcon
                providerKind="agent"
                provider={{
                  id: data.providerId,
                  logoUrl: data.logoUrl,
                  icon: data.icon,
                  strings: data.iconTint ? { iconTint: data.iconTint } : undefined,
                }}
                fallback="Bot"
                className="size-4 shrink-0"
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs font-semibold text-foreground">
                    {data.displayName}
                  </span>
                  {data.planLabel ? (
                    <span className="shrink-0 rounded-sm border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                      {data.planLabel}
                    </span>
                  ) : null}
                </div>
                {data.accountLabel ? (
                  <p className="truncate text-[11px] text-muted-foreground">
                    {data.accountLabel}
                  </p>
                ) : data.familyLabel ? (
                  <p className="truncate text-[11px] text-muted-foreground">
                    Active group: {data.familyLabel}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                aria-label="Refresh usage"
                title="Refresh usage"
                disabled={refreshing}
                onClick={() => load(true)}
                className="uh-icon-btn flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground disabled:opacity-50"
              >
                <Icon
                  name="RotateCcw"
                  className={cn("size-3.5", refreshing && "animate-spin")}
                />
              </button>
              <button
                type="button"
                aria-label="Usage HUD settings"
                title="Usage HUD settings"
                onClick={() => {
                  setOpen(false);
                  navigate.experimental_toSettings();
                }}
                className="uh-icon-btn flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground"
              >
                <Icon name="Settings" className="size-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-2.5 space-y-1.5">
            {data.status === "ok" && windowsToShow.length > 0 ? (
              windowsToShow.map((w) => (
                <PopoverWindowRow
                  key={w.id}
                  window={w}
                  active={win?.id === w.id}
                  nowMs={nowMs}
                />
              ))
            ) : (
              <p className="rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
                {data.errorMessage ??
                  (data.status === "unauthenticated"
                    ? "Not signed in to this provider."
                    : data.status === "expired"
                      ? "Session expired. Sign in again, then refresh."
                      : "No active quota windows reported.")}
              </p>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
