import { useCallback, useEffect, useMemo, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_usePluginId as usePluginId,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbContext,
} from "@get-bb/plugin-sdk/app";
import type {
  MachineGroup,
  ProviderEntry,
  ResetCredit,
  UsageWindow,
} from "../contract";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import {
  barToneClass,
  filterActiveWindows,
  formatCompactWindowLabel,
  formatPercent,
  formatResetExpiry,
  formatResetExpiryLong,
  formatShortCountdown,
  getTone,
  isExpiringSoon,
  textToneClass,
} from "./format";
import { ProviderDragList } from "./ProviderDragList";
import {
  ResetConfirmDialog,
  type PendingResetAction,
} from "./ResetConfirmDialog";
import { useDashboardStore } from "./usage-client-store";

const ALL_TAB = "__all__";
const TICK_MS = 30_000;

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

function providerAlertTone(entry: ProviderEntry): "critical" | "warning" | null {
  if (entry.usage?.status !== "ok") return null;
  let worst: "critical" | "warning" | null = null;
  for (const w of filterActiveWindows(entry.usage.windows)) {
    const t = getTone(w.usedPercent);
    if (t === "critical") return "critical";
    if (t === "warning") worst = "warning";
  }
  return worst;
}

function WindowBarRow({
  window: w,
  nowMs,
}: {
  window: UsageWindow;
  nowMs: number;
}) {
  const clamped = Math.max(0, Math.min(100, w.usedPercent));
  const tone = getTone(w.usedPercent);
  const reset = formatShortCountdown(w.resetsAt, nowMs);

  return (
    <div className="grid grid-cols-[minmax(88px,1.45fr)_minmax(42px,1fr)_2rem_2.75rem] items-center gap-x-2 text-xs leading-tight">
      <span className="truncate text-muted-foreground" title={w.label}>
        {formatCompactWindowLabel(w)}
      </span>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", barToneClass(w.usedPercent))}
          style={{ width: `${Math.max(clamped, clamped > 0 ? 3 : 0)}%` }}
        />
      </div>
      <span
        className={cn(
          "text-right tabular-nums font-medium",
          tone === "normal" ? "text-foreground" : textToneClass(w.usedPercent),
        )}
      >
        {formatPercent(w.usedPercent)}
      </span>
      <span className="text-right tabular-nums text-[11px] text-muted-foreground">
        {reset ?? "—"}
      </span>
    </div>
  );
}

function ResetCreditRow({
  reset,
  nowMs,
  onRequestRedeem,
}: {
  reset: ResetCredit;
  nowMs: number;
  onRequestRedeem: (reset: ResetCredit) => void;
}) {
  const expiryShort = formatResetExpiry(reset.expiresAt);
  const expiryLong = formatResetExpiryLong(reset.expiresAt);
  const expiringSoon = isExpiringSoon(reset.expiresAt, nowMs);
  const actionable = reset.canRedeem && reset.usableNow;

  const tooltipParts = [
    reset.description ?? reset.label,
    reset.clears.length > 0 ? `Clears: ${reset.clears.join(", ")}` : null,
    reset.remainingCount > 1
      ? `${reset.remainingCount} remaining`
      : "1 remaining",
    expiryLong ? `Expires ${expiryLong}` : null,
    !actionable && reset.unavailableReason ? reset.unavailableReason : null,
  ].filter(Boolean);
  const tooltip = tooltipParts.join(" · ");

  return (
    <div
      className="flex items-center justify-between gap-2 text-[11px] leading-tight"
      title={tooltip}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon
          name="RotateCcw"
          className={cn(
            "size-3 shrink-0",
            actionable ? "text-primary" : "text-muted-foreground/70",
          )}
        />
        <span className="truncate text-muted-foreground">{reset.label}</span>
        {reset.remainingCount > 1 ? (
          <span className="shrink-0 rounded bg-muted px-1 py-0.25 text-[10px] font-medium tabular-nums text-foreground">
            ×{reset.remainingCount}
          </span>
        ) : null}
        {expiryShort ? (
          <span
            className={cn(
              "shrink-0 tabular-nums text-[10px]",
              expiringSoon ? "font-medium text-amber-500" : "text-muted-foreground/75",
            )}
          >
            {expiryShort}
          </span>
        ) : null}
      </div>

      {reset.canRedeem ? (
        <button
          type="button"
          disabled={!actionable}
          onClick={() => onRequestRedeem(reset)}
          title={
            actionable
              ? `Use ${reset.label} (confirmation required)`
              : reset.unavailableReason ?? "Unavailable right now"
          }
          className={cn(
            "shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
            actionable
              ? "uh-reset-btn cursor-pointer border-sidebar-border bg-muted/50 text-foreground"
              : "cursor-not-allowed border-sidebar-border/60 bg-transparent text-muted-foreground/55",
          )}
        >
          Reset
        </button>
      ) : (
        <span
          className="shrink-0 text-[10px] text-muted-foreground/70"
          title={reset.unavailableReason ?? undefined}
        >
          {reset.unavailableReason ?? "Banked"}
        </span>
      )}
    </div>
  );
}

function AccountBlock({
  entry,
  showProviderIcon,
  nowMs,
  onRequestRedeem,
}: {
  entry: ProviderEntry;
  showProviderIcon: boolean;
  nowMs: number;
  onRequestRedeem: (entry: ProviderEntry, reset: ResetCredit) => void;
}) {
  const usage = entry.usage;
  const planLabel = usage?.planLabel ?? null;
  const heading = entry.accountLabel ?? entry.displayName;
  const activeWindows =
    usage?.status === "ok" ? filterActiveWindows(usage.windows, nowMs) : [];
  const resets = entry.resets ?? [];

  return (
    <div className="space-y-2 border-t border-sidebar-border pt-2.5 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {showProviderIcon ? (
            <ProviderIcon
              providerKind="agent"
              provider={{
                id: entry.providerId,
                logoUrl: entry.logoUrl,
                icon: entry.icon,
                strings: entry.iconTint
                  ? { iconTint: entry.iconTint }
                  : undefined,
              }}
              fallback="Bot"
              className="size-3.5 shrink-0"
            />
          ) : null}
          <span
            className="truncate text-xs font-medium text-sidebar-foreground"
            title={heading}
          >
            {heading}
          </span>
        </div>
        {planLabel ? (
          <span className="shrink-0 rounded-sm border border-sidebar-border bg-muted/40 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
            {planLabel}
          </span>
        ) : null}
      </div>

      {usage === null ? (
        <p className="text-xs text-muted-foreground">Updating…</p>
      ) : usage.status === "ok" ? (
        activeWindows.length > 0 ? (
          <div className="space-y-1.5">
            {activeWindows.map((w) => (
              <WindowBarRow key={w.id} window={w} nowMs={nowMs} />
            ))}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            No active usage limits reported.
          </p>
        )
      ) : usage.status === "unauthenticated" ? (
        <p className="text-xs text-muted-foreground">{entry.signInHint}</p>
      ) : usage.status === "expired" ? (
        <p className="text-xs text-muted-foreground">{entry.expiredHint}</p>
      ) : usage.status === "not_installed" ? (
        <p className="text-xs text-muted-foreground">CLI not installed.</p>
      ) : (
        <p className="text-xs text-muted-foreground">{usage.message}</p>
      )}

      {resets.length > 0 ? (
        <div className="space-y-1 border-t border-sidebar-border/60 pt-1.5">
          {resets.map((reset) => (
            <ResetCreditRow
              key={reset.id}
              reset={reset}
              nowMs={nowMs}
              onRequestRedeem={(r) => onRequestRedeem(entry, r)}
            />
          ))}
        </div>
      ) : null}

      {entry.refreshError ? (
        <p className="text-[11px] text-amber-500">{entry.refreshError}</p>
      ) : null}
    </div>
  );
}

export function UsageHudCard({
  dismiss,
  surface = "sidebar",
}: {
  dismiss?: () => void;
  surface?: "sidebar" | "popover";
}) {
  const pluginId = usePluginId();
  const portalProps = usePortalScopeProps();
  const { threadId } = useBbContext();
  const sidebarThreads = useSidebarThreads();
  const { data, isRefreshing, refresh, updatePreferences, redeemReset } =
    useDashboardStore();

  const machineStorageKey = `bb.${pluginId}.selected-machine.v1`;
  const [savingFilter, setSavingFilter] = useState(false);
  const [pendingReset, setPendingReset] = useState<PendingResetAction | null>(
    null,
  );
  const [selectedMachineId, setSelectedMachineId] = useState<string | null>(() =>
    readStored(machineStorageKey),
  );
  const [selectedTab, setSelectedTab] = useState<string>(ALL_TAB);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const threadMachineId = useMemo(
    () =>
      threadId
        ? sidebarThreads.threads.find((t) => t.id === threadId)?.host?.id ??
          null
        : null,
    [sidebarThreads.threads, threadId],
  );

  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), TICK_MS);
    return () => window.clearInterval(tick);
  }, []);

  const machines = data?.machines ?? [];
  const activeMachine: MachineGroup | null = useMemo(() => {
    if (machines.length === 0) return null;
    if (selectedMachineId) {
      const exact = machines.find((m) => m.id === selectedMachineId);
      if (exact) return exact;
    }
    if (threadMachineId) {
      const threadHost = machines.find((m) => m.id === threadMachineId);
      if (threadHost) return threadHost;
    }
    return (
      machines.find((m) => m.kind === "host" && m.providers.length > 0) ??
      machines[0] ??
      null
    );
  }, [machines, selectedMachineId, threadMachineId]);

  const hiddenSet = useMemo(
    () => new Set(data?.preferences.hiddenProviders ?? []),
    [data?.preferences.hiddenProviders],
  );

  const visibleEntries = useMemo(() => {
    if (!activeMachine) return [];
    return activeMachine.providers.filter((p) => !hiddenSet.has(p.providerId));
  }, [activeMachine, hiddenSet]);

  const groupedByProvider = useMemo(() => {
    const map = new Map<
      string,
      {
        providerId: string;
        displayName: string;
        logoUrl: string | null;
        icon: ProviderEntry["icon"];
        iconTint: { light: string; dark: string } | null;
        entries: ProviderEntry[];
        tone: "critical" | "warning" | null;
      }
    >();
    for (const entry of visibleEntries) {
      const existing = map.get(entry.providerId);
      const entryTone = providerAlertTone(entry);
      if (existing) {
        existing.entries.push(entry);
        if (entryTone === "critical") existing.tone = "critical";
        else if (entryTone === "warning" && existing.tone === null) {
          existing.tone = "warning";
        }
      } else {
        map.set(entry.providerId, {
          providerId: entry.providerId,
          displayName: entry.displayName,
          logoUrl: entry.logoUrl,
          icon: entry.icon,
          iconTint: entry.iconTint,
          entries: [entry],
          tone: entryTone,
        });
      }
    }
    return Array.from(map.values());
  }, [visibleEntries]);

  const effectiveTab = useMemo(() => {
    if (selectedTab === ALL_TAB) return ALL_TAB;
    if (groupedByProvider.some((g) => g.providerId === selectedTab)) {
      return selectedTab;
    }
    return ALL_TAB;
  }, [selectedTab, groupedByProvider]);

  const toggleProviderVisibility = useCallback(
    async (providerId: string, nextVisible: boolean) => {
      if (!data) return;
      const current = new Set(data.preferences.hiddenProviders);
      if (nextVisible) {
        current.delete(providerId);
      } else {
        current.add(providerId);
      }
      setSavingFilter(true);
      try {
        await updatePreferences({ hiddenProviders: Array.from(current) });
      } finally {
        setSavingFilter(false);
      }
    },
    [data, updatePreferences],
  );

  const reorderProviders = useCallback(
    async (orderedIds: string[]) => {
      setSavingFilter(true);
      try {
        await updatePreferences({ providerOrder: orderedIds });
      } finally {
        setSavingFilter(false);
      }
    },
    [updatePreferences],
  );

  const handleRequestRedeem = useCallback(
    (entry: ProviderEntry, reset: ResetCredit) => {
      setPendingReset({ entry, reset });
    },
    [],
  );

  const selectMachine = useCallback(
    (id: string) => {
      setSelectedMachineId(id);
      writeStored(machineStorageKey, id);
    },
    [machineStorageKey],
  );

  const showAllTab = groupedByProvider.length > 1;
  const activeGroup =
    effectiveTab === ALL_TAB
      ? null
      : groupedByProvider.find((g) => g.providerId === effectiveTab) ?? null;

  return (
    <div
      className={cn(
        "flex max-h-80 flex-col overflow-hidden rounded-lg border text-sidebar-foreground",
        surface === "popover"
          ? "border-border bg-popover text-popover-foreground shadow-lg"
          : "border-sidebar-border bg-sidebar",
      )}
    >
      {/* Header bar */}
      <div className="flex items-center gap-1 border-b border-sidebar-border px-2 py-1.5">
        <div
          role="tablist"
          aria-label="Provider filter"
          className="flex min-w-0 items-center gap-0.5 overflow-x-auto"
        >
          {showAllTab ? (
            <button
              type="button"
              role="tab"
              aria-selected={effectiveTab === ALL_TAB}
              onClick={() => setSelectedTab(ALL_TAB)}
              className={cn(
                "flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-md px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
                effectiveTab === ALL_TAB
                  ? "bg-sidebar-accent text-sidebar-foreground"
                  : "uh-icon-btn text-muted-foreground",
              )}
            >
              All
            </button>
          ) : null}

          {groupedByProvider.map((group) => {
            const selected =
              effectiveTab === group.providerId ||
              (!showAllTab && groupedByProvider.length === 1);
            return (
              <button
                key={group.providerId}
                type="button"
                role="tab"
                title={group.displayName}
                aria-label={group.displayName}
                aria-selected={selected}
                onClick={() => setSelectedTab(group.providerId)}
                className={cn(
                  "relative flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring",
                  selected
                    ? "bg-sidebar-accent text-sidebar-foreground"
                    : "uh-icon-btn text-muted-foreground",
                )}
              >
                <ProviderIcon
                  providerKind="agent"
                  provider={{
                    id: group.providerId,
                    logoUrl: group.logoUrl,
                    icon: group.icon,
                    strings:
                      selected && group.iconTint
                        ? { iconTint: group.iconTint }
                        : { iconTint: null },
                  }}
                  fallback="Bot"
                  className={cn("size-3.5", !selected && "opacity-65")}
                />
                {group.tone && !selected && effectiveTab !== ALL_TAB ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute right-0.5 top-0.5 size-1.5 rounded-full ring-2 ring-sidebar",
                      group.tone === "critical"
                        ? "bg-destructive"
                        : "bg-amber-500",
                    )}
                  />
                ) : null}
              </button>
            );
          })}
        </div>

        {/* Machine selector */}
        <div className="flex min-w-0 flex-1 justify-end">
          {machines.length > 1 && activeMachine ? (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className="uh-icon-btn flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground"
                  title={activeMachine.displayName}
                >
                  <span className="truncate">{activeMachine.displayName}</span>
                  <Icon name="ChevronDown" className="size-3 shrink-0" />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  {...portalProps}
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-40 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
                >
                  {machines.map((m) => (
                    <DropdownMenu.Item
                      key={m.id}
                      onSelect={() => selectMachine(m.id)}
                      className="uh-row-hover flex cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-xs outline-none"
                    >
                      <span className="truncate">{m.displayName}</span>
                      {m.id === activeMachine.id ? (
                        <Icon name="Check" className="size-3.5 shrink-0" />
                      ) : null}
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : activeMachine ? (
            <span
              className="truncate px-1 text-[11px] text-muted-foreground"
              title={activeMachine.displayName}
            >
              {activeMachine.displayName}
            </span>
          ) : null}
        </div>

        {/* Provider visibility filter popover */}
        <Popover.Root>
          <Popover.Trigger asChild>
            <button
              type="button"
              aria-label="Choose visible providers"
              title="Choose visible providers"
              className={cn(
                "uh-icon-btn relative flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground",
                hiddenSet.size > 0 && "text-foreground",
              )}
            >
              <Icon name="SlidersHorizontal" className="size-3.5" />
              {hiddenSet.size > 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary"
                />
              ) : null}
            </button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              {...portalProps}
              side="top"
              align="end"
              sideOffset={6}
              className="z-50 w-60 rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-md outline-none"
            >
              <div className="flex items-center justify-between px-1.5 pb-1.5">
                <p className="text-[11px] font-medium text-muted-foreground">
                  Visible providers
                </p>
                {(data?.knownProviders.length ?? 0) > 1 ? (
                  <span className="text-[10px] text-muted-foreground/70">
                    Drag to order
                  </span>
                ) : null}
              </div>
              <ProviderDragList
                providers={data?.knownProviders ?? []}
                hiddenSet={hiddenSet}
                disabled={savingFilter}
                variant="compact"
                onToggleVisibility={toggleProviderVisibility}
                onReorder={reorderProviders}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <button
          type="button"
          aria-label="Reload usage"
          title={isRefreshing ? "Updating usage…" : "Reload usage"}
          disabled={isRefreshing}
          onClick={() => refresh()}
          className="uh-icon-btn flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground disabled:opacity-70"
        >
          <Icon
            name="RotateCcw"
            className={cn("size-3.5", isRefreshing && "animate-spin")}
          />
        </button>

        {dismiss ? (
          <button
            type="button"
            aria-label="Collapse Usage HUD"
            title="Collapse"
            onClick={dismiss}
            className="uh-icon-btn flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground"
          >
            <Icon name="ChevronDown" className="size-4" />
          </button>
        ) : null}
      </div>

      {/* Body — always keeps cached limits visible; only the refresh icon spins during updates */}
      <div className="min-h-0 overflow-y-auto p-2.5">
        {!data ? (
          <p className="py-1 text-xs text-muted-foreground">
            Loading usage…
          </p>
        ) : visibleEntries.length === 0 ? (
          <div className="space-y-2 py-1 text-xs text-muted-foreground">
            <p>
              {activeMachine && activeMachine.providers.length > 0
                ? "All providers on this source are hidden."
                : "No providers report usage on this source."}
            </p>
            {hiddenSet.size > 0 ? (
              <button
                type="button"
                disabled={savingFilter}
                onClick={async () => {
                  setSavingFilter(true);
                  try {
                    await updatePreferences({ hiddenProviders: [] });
                  } finally {
                    setSavingFilter(false);
                  }
                }}
                className="cursor-pointer text-xs font-medium text-primary underline-offset-2 hover:underline"
              >
                Show all providers
              </button>
            ) : null}
          </div>
        ) : effectiveTab === ALL_TAB || !showAllTab ? (
          <div className="space-y-2.5">
            {visibleEntries.map((entry) => (
              <AccountBlock
                key={entry.id}
                entry={entry}
                showProviderIcon={true}
                nowMs={nowMs}
                onRequestRedeem={handleRequestRedeem}
              />
            ))}
          </div>
        ) : activeGroup ? (
          <div className="space-y-2.5">
            {activeGroup.entries.map((entry) => (
              <AccountBlock
                key={entry.id}
                entry={entry}
                showProviderIcon={false}
                nowMs={nowMs}
                onRequestRedeem={handleRequestRedeem}
              />
            ))}
          </div>
        ) : null}
      </div>

      <ResetConfirmDialog
        pending={pendingReset}
        onClose={() => setPendingReset(null)}
        onConfirm={redeemReset}
      />
    </div>
  );
}

export function SidebarUsageCard({ dismiss }: { dismiss: () => void }) {
  return <UsageHudCard dismiss={dismiss} surface="sidebar" />;
}
