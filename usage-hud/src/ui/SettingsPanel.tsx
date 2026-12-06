import { useCallback, useEffect, useMemo, useState } from "react";
import {
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type { DashboardResponse, usageHudRpcContract } from "../contract";
import { cn } from "@/lib/utils";
import {
  barToneClass,
  filterActiveWindows,
  formatLongCountdown,
  formatPercent,
  getTone,
  textToneClass,
} from "./format";

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-primary" : "bg-muted-foreground/30",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-background shadow-sm transition-transform",
          checked ? "translate-x-4.5" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

export function SettingsPanel() {
  const rpc = useRpc<typeof usageHudRpcContract>();
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    (force: boolean) => {
      if (force) setRefreshing(true);
      rpc
        .call("getDashboard", { force })
        .then(
          (res) => setData(res),
          () => {},
        )
        .finally(() => setRefreshing(false));
    },
    [rpc],
  );

  useEffect(() => {
    load(false);
  }, [load]);

  useRealtime("usage-changed", () => load(false));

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
        await rpc.call("updatePreferences", {
          hiddenProviders: Array.from(next),
        });
        load(false);
      } finally {
        setSaving(false);
      }
    },
    [data, rpc, load],
  );

  if (!data) {
    return (
      <div className="space-y-2 py-2">
        <div className="h-4 w-48 animate-pulse rounded bg-muted" />
        <div className="h-16 w-full animate-pulse rounded-lg bg-muted" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Visible providers toggle list */}
      <div className="rounded-lg border border-border bg-card">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <h4 className="text-sm font-medium text-foreground">
              Visible providers
            </h4>
            <p className="text-xs text-muted-foreground">
              Turn off providers you do not use to hide them from the sidebar
              card and composer 5-hour indicator.
            </p>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => load(true)}
            className="uh-icon-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium text-foreground disabled:opacity-50"
          >
            <Icon
              name="RotateCcw"
              className={cn("size-3.5", refreshing && "animate-spin")}
            />
            Refresh
          </button>
        </div>

        <div className="divide-y divide-border">
          {data.knownProviders.length === 0 ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">
              No usage-reporting providers discovered yet.
            </p>
          ) : (
            data.knownProviders.map((provider) => {
              const visible = !hiddenSet.has(provider.id);
              return (
                <div
                  key={provider.id}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <ProviderIcon
                      providerKind="agent"
                      provider={{
                        id: provider.id,
                        logoUrl: provider.logoUrl,
                        icon: provider.icon,
                        strings: provider.iconTint
                          ? { iconTint: provider.iconTint }
                          : undefined,
                      }}
                      fallback="Bot"
                      className="size-4 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {provider.displayName}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {provider.id}
                      </p>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={visible}
                    disabled={saving}
                    label={`Show ${provider.displayName}`}
                    onChange={(next) => toggleProvider(provider.id, next)}
                  />
                </div>
              );
            })
          )}
        </div>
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
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
