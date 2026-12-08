import { useCallback, useMemo, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
} from "@get-bb/plugin-sdk/app";
import type { ProviderEntry, ResetCredit } from "../contract";
import { cn } from "@/lib/utils";
import {
  barToneClass,
  filterActiveWindows,
  formatLongCountdown,
  formatPercent,
  formatResetExpiryLong,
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

export function SettingsPanel() {
  const { data, isRefreshing, refresh, updatePreferences, redeemReset } =
    useDashboardStore();
  const [saving, setSaving] = useState(false);
  const [pendingReset, setPendingReset] = useState<PendingResetAction | null>(
    null,
  );

  const hiddenSet = useMemo(
    () => new Set(data?.preferences.hiddenProviders ?? []),
    [data?.preferences.hiddenProviders],
  );

  const toggleProvider = useCallback(
    async (providerId: string, show: boolean) => {
      if (!data) return;
      const next = new Set(data.preferences.hiddenProviders);
      if (show) next.delete(providerId);
      else next.add(providerId);
      setSaving(true);
      try {
        await updatePreferences({ hiddenProviders: Array.from(next) });
      } finally {
        setSaving(false);
      }
    },
    [data, updatePreferences],
  );

  const reorderProviders = useCallback(
    async (orderedIds: string[]) => {
      setSaving(true);
      try {
        await updatePreferences({ providerOrder: orderedIds });
      } finally {
        setSaving(false);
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

  if (!data) {
    return (
      <p className="py-2 text-xs text-muted-foreground">Loading usage…</p>
    );
  }

  return (
    <div className="space-y-5">
      {/* Visible providers toggle list */}
      <div className="rounded-lg border border-border bg-card">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <h4 className="text-sm font-medium text-foreground">
              Visible providers &amp; order
            </h4>
            <p className="text-xs text-muted-foreground">
              Drag providers to set their display order, or turn off providers
              you do not use to hide them from the sidebar card and composer
              indicator.
            </p>
          </div>
          <button
            type="button"
            disabled={isRefreshing}
            onClick={() => refresh()}
            className="uh-icon-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium text-foreground disabled:opacity-60"
          >
            <Icon
              name="RotateCcw"
              className={cn("size-3.5", isRefreshing && "animate-spin")}
            />
            Refresh
          </button>
        </div>

        {data.knownProviders.length === 0 ? (
          <p className="px-4 py-3 text-xs text-muted-foreground">
            No usage-reporting providers discovered yet.
          </p>
        ) : (
          <ProviderDragList
            providers={data.knownProviders}
            hiddenSet={hiddenSet}
            disabled={saving}
            variant="settings"
            onToggleVisibility={toggleProvider}
            onReorder={reorderProviders}
          />
        )}
      </div>

      {/* Live quotas preview */}
      <div className="space-y-3">
        {data.machines.map((machine) => {
          const visible = machine.providers.filter(
            (p) => !hiddenSet.has(p.providerId),
          );
          if (visible.length === 0) return null;
          return (
            <div
              key={machine.id}
              className="rounded-lg border border-border bg-card"
            >
              <div className="border-b border-border px-4 py-2.5">
                <p className="text-xs font-medium text-muted-foreground">
                  {machine.displayName}
                </p>
              </div>
              <div className="divide-y divide-border">
                {visible.map((entry) => {
                  const windows =
                    entry.usage?.status === "ok"
                      ? filterActiveWindows(entry.usage.windows)
                      : [];
                  return (
                    <div key={entry.id} className="space-y-2.5 px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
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
                            className="size-4 shrink-0"
                          />
                          <span className="truncate text-sm font-medium text-foreground">
                            {entry.displayName}
                          </span>
                          {entry.accountLabel ? (
                            <span className="truncate text-xs text-muted-foreground">
                              {entry.accountLabel}
                            </span>
                          ) : null}
                        </div>
                        {entry.usage?.planLabel ? (
                          <span className="shrink-0 rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            {entry.usage.planLabel}
                          </span>
                        ) : null}
                      </div>

                      {entry.usage?.status === "ok" && windows.length > 0 ? (
                        <div className="space-y-2 pl-6">
                          {windows.map((w) => {
                            const clamped = Math.max(
                              0,
                              Math.min(100, w.usedPercent),
                            );
                            const reset = formatLongCountdown(w.resetsAt);
                            return (
                              <div key={w.id} className="space-y-1">
                                <div className="flex items-baseline justify-between gap-2 text-xs">
                                  <span className="text-foreground">
                                    {w.label}
                                  </span>
                                  <span
                                    className={cn(
                                      "tabular-nums font-medium",
                                      getTone(w.usedPercent) === "normal"
                                        ? "text-muted-foreground"
                                        : textToneClass(w.usedPercent),
                                    )}
                                  >
                                    {formatPercent(w.usedPercent)} used
                                  </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                  <div
                                    className={cn(
                                      "h-full rounded-full",
                                      barToneClass(w.usedPercent),
                                    )}
                                    style={{
                                      width: `${Math.max(clamped, clamped > 0 ? 2 : 0)}%`,
                                    }}
                                  />
                                </div>
                                {reset ? (
                                  <p className="text-[11px] text-muted-foreground">
                                    {reset}
                                  </p>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="pl-6 text-xs text-muted-foreground">
                          {entry.usage?.status === "error"
                            ? entry.usage.message
                            : entry.usage?.status === "unauthenticated"
                              ? entry.signInHint
                              : "No active usage limits reported."}
                        </p>
                      )}
                      {(entry.resets ?? []).length > 0 ? (
                        <div className="space-y-1.5 pl-6 pt-1">
                          <p className="text-[11px] font-medium text-muted-foreground">
                            Available limit resets
                          </p>
                          {(entry.resets ?? []).map((reset) => {
                            const expiryLong = formatResetExpiryLong(
                              reset.expiresAt,
                            );
                            const expiringSoon = isExpiringSoon(reset.expiresAt);
                            const actionable =
                              reset.canRedeem && reset.usableNow;
                            return (
                              <div
                                key={reset.id}
                                className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/25 px-2.5 py-2"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                    <span className="font-medium text-foreground">
                                      {reset.label}
                                    </span>
                                    <span className="rounded bg-muted px-1.5 py-0.25 text-[10px] font-medium tabular-nums text-foreground">
                                      {reset.remainingCount} left
                                    </span>
                                    {expiryLong ? (
                                      <span
                                        className={cn(
                                          "text-[11px] tabular-nums",
                                          expiringSoon
                                            ? "font-medium text-amber-500"
                                            : "text-muted-foreground",
                                        )}
                                      >
                                        Expires {expiryLong}
                                      </span>
                                    ) : null}
                                  </div>
                                  {reset.description ? (
                                    <p className="truncate text-[11px] text-muted-foreground">
                                      {reset.description}
                                    </p>
                                  ) : null}
                                </div>
                                {reset.canRedeem ? (
                                  <button
                                    type="button"
                                    disabled={!actionable}
                                    onClick={() =>
                                      handleRequestRedeem(entry, reset)
                                    }
                                    title={
                                      actionable
                                        ? `Use ${reset.label} (confirmation required)`
                                        : reset.unavailableReason ??
                                          "Unavailable right now"
                                    }
                                    className={cn(
                                      "shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                                      actionable
                                        ? "uh-reset-btn cursor-pointer border-border bg-background text-foreground"
                                        : "cursor-not-allowed border-border/60 text-muted-foreground/60",
                                    )}
                                  >
                                    {actionable
                                      ? "Use reset"
                                      : reset.unavailableReason ?? "Unavailable"}
                                  </button>
                                ) : (
                                  <span className="shrink-0 text-[11px] text-muted-foreground">
                                    {reset.unavailableReason ?? "Banked"}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <ResetConfirmDialog
        pending={pendingReset}
        onClose={() => setPendingReset(null)}
        onConfirm={redeemReset}
      />
    </div>
  );
}
