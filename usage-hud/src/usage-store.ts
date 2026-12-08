import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  collectAntigravityUsageWithResets,
  isAntigravityProvider,
  selectComposerWindow,
} from "./antigravity";
import {
  resetCreditSchema,
  usageFetchMethod,
  usageListMethod,
  usageMeasurementSchema,
  usageSourceRpcContract,
  type ComposerUsageResponse,
  type DashboardResponse,
  type KnownProvider,
  type MachineGroup,
  type ProviderEntry,
  type RedeemResetResult,
  type ResetCredit,
  type UsageHudPreferences,
  type UsageMeasurement,
  type UsageResource,
  type UsageState,
  type UsageWindow,
} from "./contract";
import { sortByProviderOrder } from "./provider-order";
import { ResetStore, type ProviderResetsSnapshot } from "./resets";

const CACHE_TTL_MS = 2 * 60_000;
const RPC_TIMEOUT_MS = 35_000;
const LOCAL_ANTIGRAVITY_RESOURCE_ID = "antigravity:local";
const CACHE_KV_KEY = "usage-cache.v1";
const RESETS_CACHE_KV_KEY = "resets-cache.v1";

const PLAN_LABELS: Record<string, string> = {
  free: "Free",
  go: "Go",
  plus: "Plus",
  pro: "Pro",
  max: "Max",
  ultra: "Ultra",
  team: "Team",
  business: "Business",
  enterprise: "Enterprise",
  education: "Education",
  edu: "Education",
};

const KIND_LABELS: Record<UsageWindow["kind"], string> = {
  "five-hour": "Five-hour limit",
  daily: "Daily limit",
  weekly: "Weekly limit",
  custom: "",
};

const persistedCacheSchema = z.record(z.string(), usageMeasurementSchema);
const persistedResetsCacheSchema = z.record(
  z.string(),
  z.object({
    email: z.string().nullable(),
    resets: z.array(resetCreditSchema),
  }),
);

const projectAccountWindowSchema = z.object({
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]).optional(),
  id: z.string(),
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.number().nullable(),
  model: z.string().nullable(),
});

const projectAccountViewSchema = z
  .object({
    source: z.enum(["own", "pool", "local"]),
    provider: z.string(),
    label: z.string(),
    email: z.string().nullable(),
    plan: z.string().nullable(),
    status: z.string(),
    error: z.string().nullable(),
    observedAt: z.number().nullable(),
    windows: z.array(projectAccountWindowSchema),
  })
  .nullable();

interface SourceInventory {
  pluginId: string;
  label: string | null;
  resources: UsageResource[];
  error: string | null;
}

interface CachedMeasurement {
  value: UsageMeasurement;
  loadedAt: number;
}

interface InFlightFetch {
  force: boolean;
  promise: Promise<UsageMeasurement>;
}

interface ProviderMeta {
  id: string;
  displayName: string;
  logoUrl: string | null;
  icon: string | { glyph: string } | null;
  iconTint: { light: string; dark: string } | null;
  signInHint: string;
  expiredHint: string;
}

function normalizeMeasurement(measurement: UsageMeasurement): UsageMeasurement {
  if (measurement.usage.status !== "ok") {
    return measurement;
  }
  const usage = measurement.usage;
  const plan = usage.plan;
  const mappedPlan = plan ? PLAN_LABELS[plan.id] : undefined;
  const planLabel = mappedPlan
    ? `${mappedPlan}${plan?.multiplier == null ? "" : ` (${plan.multiplier}x)`}`
    : usage.planLabel;

  const windows: UsageWindow[] = usage.windows.map((w) => {
    if (w.kind && w.kind !== "custom") {
      const base =
        w.kind === "weekly" && w.model ? "Weekly" : KIND_LABELS[w.kind];
      const modelDisplay = w.model
        ? w.model.charAt(0).toUpperCase() + w.model.slice(1)
        : null;
      return {
        ...w,
        label: modelDisplay ? `${base} · ${modelDisplay}` : base,
      };
    }
    return w;
  });

  return {
    ...measurement,
    usage: {
      ...usage,
      planLabel,
      windows,
    },
  };
}

function parseIconTint(raw: unknown): { light: string; dark: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.light === "string" && typeof r.dark === "string") {
    return { light: r.light, dark: r.dark };
  }
  return null;
}

function dedupeResources<T>(
  items: T[],
  getInfo: (item: T) => {
    providerId: string;
    accountKey: string | null;
    scope: UsageResource["scope"];
  },
): T[] {
  const out: T[] = [];
  const byAccount = new Map<string, number>();
  for (const item of items) {
    const info = getInfo(item);
    if (!info.accountKey) {
      out.push(item);
      continue;
    }
    const key = JSON.stringify([info.providerId, info.accountKey]);
    const existingIdx = byAccount.get(key);
    if (existingIdx === undefined) {
      byAccount.set(key, out.length);
      out.push(item);
    } else if (
      info.scope.kind === "shared" &&
      getInfo(out[existingIdx]!).scope.kind !== "shared"
    ) {
      out[existingIdx] = item;
    }
  }
  return out;
}

export class UsageStore {
  private readonly bb: BbPluginApi;
  private readonly getPreferences: () => Promise<UsageHudPreferences>;
  private readonly inventories = new Map<string, SourceInventory>();
  private readonly cache = new Map<string, CachedMeasurement>();
  private readonly errors = new Map<string, string>();
  private readonly inFlight = new Map<string, InFlightFetch>();
  private readonly resetStore: ResetStore;
  private antigravityResets: ResetCredit[] = [];
  private cacheHydrated = false;
  private backgroundRefreshRunning = false;
  private backgroundResetsRunning = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    bb: BbPluginApi,
    getPreferences: () => Promise<UsageHudPreferences>,
  ) {
    this.bb = bb;
    this.getPreferences = getPreferences;
    this.resetStore = new ResetStore(fetch, () => {
      this.schedulePersist();
      this.bb.rpc.experimental_invalidate(["dashboard"]);
      this.bb.realtime.publish("usage-changed", {});
    });
  }

  dispose(): void {
    this.resetStore.dispose();
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
  }

  markAllStale(): void {
    for (const entry of this.cache.values()) {
      entry.loadedAt = 0;
    }
  }

  private resourceKey(pluginId: string, resourceId: string): string {
    return JSON.stringify([pluginId, resourceId]);
  }

  private async ensureCacheHydrated(): Promise<void> {
    if (this.cacheHydrated) return;
    this.cacheHydrated = true;
    try {
      const [rawUsage, rawResets] = await Promise.all([
        this.bb.storage.kv.get<unknown>(CACHE_KV_KEY),
        this.bb.storage.kv.get<unknown>(RESETS_CACHE_KV_KEY),
      ]);
      if (rawUsage) {
        const parsed = persistedCacheSchema.safeParse(rawUsage);
        if (parsed.success) {
          for (const [key, value] of Object.entries(parsed.data)) {
            if (!this.cache.has(key)) {
              // Mark hydrated entries stale (`loadedAt: 0`) so they display
              // immediately while a background refresh fetches fresh numbers.
              this.cache.set(key, {
                value: normalizeMeasurement(value),
                loadedAt: 0,
              });
            }
          }
        }
      }
      if (rawResets) {
        const parsedResets = persistedResetsCacheSchema.safeParse(rawResets);
        if (parsedResets.success) {
          const toHydrate: Record<string, ProviderResetsSnapshot> = {};
          for (const [providerId, snap] of Object.entries(parsedResets.data)) {
            if (providerId === "acp-antigravity") {
              if (this.antigravityResets.length === 0) {
                this.antigravityResets = snap.resets;
              }
            } else {
              toHydrate[providerId] = snap;
            }
          }
          this.resetStore.hydrate(toHydrate);
        }
      }
    } catch {
      // ignore corrupted or unavailable cache
    }
  }

  private schedulePersist(): void {
    if (this.persistTimer !== null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      const snapshot: Record<string, UsageMeasurement> = {};
      for (const [key, entry] of this.cache.entries()) {
        if (entry.value.usage.status !== "error") {
          snapshot[key] = entry.value;
        }
      }
      const resetsSnapshot: Record<string, ProviderResetsSnapshot> = {
        ...this.resetStore.exportSnapshots(),
        ...(this.antigravityResets.length > 0
          ? {
              "acp-antigravity": {
                email: null,
                resets: this.antigravityResets,
              },
            }
          : {}),
      };
      this.bb.storage.kv.set(CACHE_KV_KEY, snapshot).catch(() => {});
      this.bb.storage.kv.set(RESETS_CACHE_KV_KEY, resetsSnapshot).catch(() => {});
    }, 500);
  }

  private async getPrimaryHost(): Promise<{
    id: string;
    name: string;
    status: string;
  } | null> {
    const [hosts, config] = await Promise.all([
      this.bb.sdk.hosts
        .list()
        .then((list) => list.filter((h) => h.type !== "ephemeral"))
        .catch(() => []),
      this.bb.sdk.system.config().catch(() => null),
    ]);
    if (hosts.length === 0) return null;
    const primary =
      hosts.find((h) => h.id === config?.primaryHostId) ?? hosts[0]!;
    return {
      id: primary.id,
      name: primary.name,
      status: primary.status,
    };
  }

  /**
   * Implements `provider-usage.v1.listResources` for our Antigravity source.
   */
  async listOwnResources(): Promise<{ resources: UsageResource[] }> {
    const prefs = await this.getPreferences();
    if (!prefs.enableAntigravitySource) {
      return { resources: [] };
    }
    const host = await this.getPrimaryHost();
    if (!host) {
      return { resources: [] };
    }
    return {
      resources: [
        {
          accountKey: null,
          id: LOCAL_ANTIGRAVITY_RESOURCE_ID,
          providerId: "acp-antigravity",
          label: "Antigravity",
          scope: {
            kind: "host",
            hostId: host.id,
            hostName: host.name,
          },
        },
      ],
    };
  }

  /**
   * Implements `provider-usage.v1.getResource` for our Antigravity source.
   */
  async getOwnResource(
    resourceId: string,
    refresh: boolean,
    signal?: AbortSignal,
  ): Promise<UsageMeasurement> {
    await this.ensureCacheHydrated();
    if (resourceId !== LOCAL_ANTIGRAVITY_RESOURCE_ID) {
      throw new Error(`Unknown usage resource: ${resourceId}`);
    }
    const key = this.resourceKey(this.bb.pluginId, resourceId);
    const cached = this.cache.get(key);
    if (!refresh && cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
      return cached.value;
    }
    const running = this.inFlight.get(key);
    if (running) {
      if (!refresh || running.force) {
        return running.promise;
      }
      await running.promise.catch(() => {});
    }
    const promise = collectAntigravityUsageWithResets(signal)
      .then(({ measurement, resets }) => {
        const normalized = normalizeMeasurement(measurement);
        if (normalized.usage.status === "error") {
          this.errors.set(key, normalized.usage.message);
        } else {
          this.cache.set(key, { value: normalized, loadedAt: Date.now() });
          this.antigravityResets = resets;
          this.errors.delete(key);
          this.schedulePersist();
        }
        return normalized;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });
    this.inFlight.set(key, { force: refresh, promise });
    return promise;
  }

  private async fetchExternalResource(
    pluginId: string,
    resourceId: string,
    refresh: boolean,
  ): Promise<UsageMeasurement> {
    const key = this.resourceKey(pluginId, resourceId);
    const running = this.inFlight.get(key);
    if (running) {
      if (!refresh || running.force) {
        return running.promise;
      }
      await running.promise.catch(() => {});
      return this.fetchExternalResource(pluginId, resourceId, refresh);
    }

    const promise = this.bb.sdk.plugins
      .callRpc({
        pluginId,
        method: usageFetchMethod,
        input: { resourceId, refresh },
        outputSchema: usageSourceRpcContract[usageFetchMethod].output,
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      })
      .then((raw) => {
        const normalized = normalizeMeasurement(raw);
        if (normalized.usage.status === "error") {
          this.errors.set(
            key,
            normalized.usage.message || "Usage could not be refreshed.",
          );
          return normalized;
        }
        this.cache.set(key, { value: normalized, loadedAt: Date.now() });
        this.errors.delete(key);
        this.schedulePersist();
        return normalized;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, { force: refresh, promise });
    return promise;
  }

  private async fetchItems(
    items: Array<{ source: SourceInventory; resource: UsageResource }>,
    force: boolean,
  ): Promise<void> {
    for (let i = 0; i < items.length; i += 3) {
      await Promise.all(
        items.slice(i, i + 3).map(async ({ source, resource }) => {
          const key = this.resourceKey(source.pluginId, resource.id);
          const cached = this.cache.get(key);
          if (!force && cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
            return;
          }
          try {
            if (source.pluginId === this.bb.pluginId) {
              await this.getOwnResource(resource.id, force);
            } else {
              await this.fetchExternalResource(
                source.pluginId,
                resource.id,
                force,
              );
            }
          } catch {
            this.errors.set(key, "Usage could not be refreshed.");
          }
        }),
      );
    }
  }

  private startBackgroundRefresh(
    items: Array<{ source: SourceInventory; resource: UsageResource }>,
    afterResetProviders: string[] = [],
  ): void {
    if (items.length === 0 || this.backgroundRefreshRunning) return;
    this.backgroundRefreshRunning = true;
    this.fetchItems(items, false)
      .catch(() => {})
      .finally(() => {
        this.backgroundRefreshRunning = false;
        this.bb.rpc.experimental_invalidate(["dashboard"]);
        this.bb.realtime.publish("usage-changed", {});
        if (afterResetProviders.length > 0) {
          this.startBackgroundResetsRefresh(afterResetProviders);
        }
      });
  }

  private startBackgroundResetsRefresh(providerIds: string[]): void {
    if (providerIds.length === 0 || this.backgroundResetsRunning) return;
    this.backgroundResetsRunning = true;
    Promise.all(
      providerIds.map((id) =>
        this.resetStore.getProviderResets(id, false).catch(() => null),
      ),
    )
      .finally(() => {
        this.backgroundResetsRunning = false;
        this.bb.rpc.experimental_invalidate(["dashboard"]);
        this.bb.realtime.publish("usage-changed", {});
      });
  }

  async redeemReset(
    providerId: string,
    resetId: string,
  ): Promise<RedeemResetResult> {
    const result = await this.resetStore.redeem(providerId, resetId);
    if (result.ok) {
      this.markAllStale();
      // Refresh the redeemed provider's usage and remaining reset credits so
      // the dashboard reflects the cleared limits immediately.
      await Promise.all([
        this.resetStore.getProviderResets(providerId, true).catch(() => null),
        this.getDashboard(true).catch(() => null),
      ]);
      this.bb.rpc.experimental_invalidate(["dashboard"]);
      this.bb.realtime.publish("usage-changed", {});
    }
    return result;
  }

  private buildProviderMetaMap(
    providers: Array<{
      id: string;
      displayName: string;
      logoUrl?: string | null;
      icon?: string | { glyph: string } | null;
      strings?: {
        iconTint?: unknown;
        signInHint?: string | null;
        expiredHint?: string | null;
      } | null;
    }>,
  ): Map<string, ProviderMeta> {
    const map = new Map<string, ProviderMeta>();
    for (const p of providers) {
      map.set(p.id, {
        id: p.id,
        displayName: p.displayName,
        logoUrl: p.logoUrl ?? null,
        icon: p.icon ?? null,
        iconTint: parseIconTint(p.strings?.iconTint),
        signInHint:
          p.strings?.signInHint ??
          `Sign in to ${p.displayName}, then reload usage.`,
        expiredHint:
          p.strings?.expiredHint ??
          `Your ${p.displayName} session expired. Sign in again, then reload usage.`,
      });
    }
    return map;
  }

  async getDashboard(force: boolean): Promise<DashboardResponse> {
    await this.ensureCacheHydrated();
    const prefs = await this.getPreferences();
    const [hosts, discovered, rawProviders, config] = await Promise.all([
      this.bb.sdk.hosts
        .list()
        .then((list) => list.filter((h) => h.type !== "ephemeral")),
      this.bb.sdk.plugins.experimental_discoverRpc({ method: usageListMethod }),
      this.bb.sdk.providers.list().catch(() => []),
      this.bb.sdk.system.config().catch(() => null),
    ]);

    hosts.sort(
      (a, b) =>
        Number(b.id === config?.primaryHostId) -
        Number(a.id === config?.primaryHostId),
    );

    const externalSources = discovered.filter(
      (s) => s.pluginId !== this.bb.pluginId,
    );

    const activeIds = new Set([
      ...externalSources.map((s) => s.pluginId),
      this.bb.pluginId,
    ]);
    for (const pluginId of this.inventories.keys()) {
      if (!activeIds.has(pluginId)) {
        this.inventories.delete(pluginId);
      }
    }

    for (let i = 0; i < externalSources.length; i += 3) {
      await Promise.all(
        externalSources.slice(i, i + 3).map(async (src) => {
          try {
            const list = await this.bb.sdk.plugins.callRpc({
              pluginId: src.pluginId,
              method: usageListMethod,
              input: {},
              outputSchema: usageSourceRpcContract[usageListMethod].output,
              signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
            });
            this.inventories.set(src.pluginId, {
              pluginId: src.pluginId,
              label: list.label ?? null,
              resources: list.resources,
              error: null,
            });
          } catch {
            const prev = this.inventories.get(src.pluginId);
            this.inventories.set(src.pluginId, {
              pluginId: src.pluginId,
              label: prev?.label ?? null,
              resources: prev?.resources ?? [],
              error: "Usage resources could not be listed.",
            });
          }
        }),
      );
    }

    const ownList = await this.listOwnResources();
    const externalAntigravityHosts = new Set<string>();
    for (const inv of this.inventories.values()) {
      if (inv.pluginId === this.bb.pluginId) continue;
      for (const r of inv.resources) {
        if (r.scope.kind === "host" && isAntigravityProvider(r.providerId)) {
          externalAntigravityHosts.add(r.scope.hostId);
        }
      }
    }
    const filteredOwnResources = ownList.resources.filter(
      (r) =>
        r.scope.kind !== "host" ||
        !externalAntigravityHosts.has(r.scope.hostId),
    );
    this.inventories.set(this.bb.pluginId, {
      pluginId: this.bb.pluginId,
      label: null,
      resources: filteredOwnResources,
      error: null,
    });

    const validKeys = new Set<string>();
    for (const inv of this.inventories.values()) {
      for (const r of inv.resources) {
        validKeys.add(this.resourceKey(inv.pluginId, r.id));
      }
    }
    for (const k of [...this.cache.keys(), ...this.errors.keys()]) {
      if (!validKeys.has(k)) {
        this.cache.delete(k);
        this.errors.delete(k);
      }
    }

    const connectedHostIds = new Set(
      hosts.filter((h) => h.status === "connected").map((h) => h.id),
    );
    const hiddenSet = new Set(prefs.hiddenProviders);

    const eligible: Array<{ source: SourceInventory; resource: UsageResource }> =
      [];
    for (const inv of this.inventories.values()) {
      for (const r of inv.resources) {
        const isOnline =
          r.scope.kind === "shared" || connectedHostIds.has(r.scope.hostId);
        if (!isOnline) continue;
        if (hiddenSet.has(r.providerId) && !force) continue;
        eligible.push({ source: inv, resource: r });
      }
    }

    const resetEligibleProviders = Array.from(
      new Set(
        eligible
          .map((item) => item.resource.providerId)
          .filter((id) => id === "claude-code" || id === "codex"),
      ),
    );

    if (force) {
      // Fetch usage windows first, then resets so Claude's `/api/oauth/usage`
      // is not hit concurrently by BB's provider plugin and Usage HUD.
      await this.fetchItems(eligible, true);
      await Promise.all(
        resetEligibleProviders.map((id) =>
          this.resetStore.getProviderResets(id, true).catch(() => null),
        ),
      );
    } else {
      // Stale-while-revalidate: never block callers when we already have a
      // cached value. Only await cold-start entries that have never been read.
      const uncached: typeof eligible = [];
      const stale: typeof eligible = [];
      const now = Date.now();
      for (const item of eligible) {
        const key = this.resourceKey(item.source.pluginId, item.resource.id);
        const cached = this.cache.get(key);
        if (!cached) {
          uncached.push(item);
        } else if (now - cached.loadedAt >= CACHE_TTL_MS) {
          stale.push(item);
        }
      }

      if (uncached.length > 0 && stale.length === 0 && this.cache.size === 0) {
        await this.fetchItems(uncached, false);
        await Promise.all(
          resetEligibleProviders.map((id) =>
            this.resetStore.getProviderResets(id, false).catch(() => null),
          ),
        );
      } else {
        const toRefresh = [...uncached, ...stale];
        const staleResetProviders = resetEligibleProviders.filter((id) =>
          this.resetStore.needsRefresh(id, now),
        );
        if (toRefresh.length > 0) {
          this.startBackgroundRefresh(toRefresh, staleResetProviders);
        } else {
          this.startBackgroundResetsRefresh(staleResetProviders);
        }
      }
    }

    const primaryHostId = config?.primaryHostId ?? hosts[0]?.id ?? null;
    const claudeResets = this.resetStore.getCached("claude-code");
    const codexResets = this.resetStore.getCached("codex");

    const metaById = this.buildProviderMetaMap(rawProviders);
    const orderById = new Map(rawProviders.map((p, idx) => [p.id, idx]));

    const machines: MachineGroup[] = hosts.map((h) => ({
      id: h.id,
      displayName: h.name,
      kind: "host",
      status: h.status,
      error: null,
      providers: [],
    }));

    const placements: Array<{
      source: SourceInventory;
      resource: UsageResource;
      machineId: string;
    }> = [];

    for (const inv of this.inventories.values()) {
      const hasShared =
        inv.label !== null ||
        inv.resources.some((r) => r.scope.kind === "shared") ||
        (inv.error !== null && inv.resources.length === 0);
      if (hasShared) {
        const meta = externalSources.find((s) => s.pluginId === inv.pluginId);
        machines.push({
          id: `source:${inv.pluginId}`,
          displayName: inv.label ?? meta?.displayName ?? inv.pluginId,
          kind: "source",
          status: "connected",
          error: inv.error,
          providers: [],
        });
      }
      for (const r of inv.resources) {
        const machineId =
          r.scope.kind === "shared"
            ? `source:${inv.pluginId}`
            : r.scope.hostId;
        placements.push({ source: inv, resource: r, machineId });
      }
    }

    const knownMap = new Map<string, KnownProvider>();
    for (const { resource } of placements) {
      if (!knownMap.has(resource.providerId)) {
        const meta = metaById.get(resource.providerId);
        knownMap.set(resource.providerId, {
          id: resource.providerId,
          displayName:
            meta?.displayName ?? resource.label ?? resource.providerId,
          logoUrl: meta?.logoUrl ?? null,
          icon: meta?.icon ?? null,
          iconTint: meta?.iconTint ?? null,
        });
      }
    }
    for (const hiddenId of prefs.hiddenProviders) {
      if (!knownMap.has(hiddenId)) {
        const meta = metaById.get(hiddenId);
        if (meta) {
          knownMap.set(hiddenId, {
            id: meta.id,
            displayName: meta.displayName,
            logoUrl: meta.logoUrl,
            icon: meta.icon,
            iconTint: meta.iconTint,
          });
        }
      }
    }

    for (const machine of machines) {
      const machinePlacements = placements.filter(
        (p) => p.machineId === machine.id,
      );
      const deduped = dedupeResources(
        machinePlacements,
        ({ source, resource }) => {
          const key = this.resourceKey(source.pluginId, resource.id);
          const cached = this.cache.get(key);
          return {
            providerId: resource.providerId,
            accountKey: cached ? cached.value.accountKey : resource.accountKey,
            scope: resource.scope,
          };
        },
      );

      for (const { source, resource } of deduped) {
        const key = this.resourceKey(source.pluginId, resource.id);
        const cached = this.cache.get(key);
        const err = this.errors.get(key) ?? source.error;
        const meta = metaById.get(resource.providerId);
        const displayName =
          meta?.displayName ?? resource.label ?? resource.providerId;
        const usage: UsageState | null =
          cached?.value.usage ??
          (err !== null
            ? {
                status: "error",
                plan: null,
                accountEmail: null,
                planLabel: null,
                message: err,
              }
            : null);

        const accountLabel =
          resource.scope.kind === "shared"
            ? cached?.value.usage.accountEmail ?? resource.label
            : cached?.value.usage.accountEmail ?? null;

        let resets: ResetCredit[] = [];
        if (machine.kind === "host" && machine.id === primaryHostId) {
          if (resource.providerId === "claude-code" && claudeResets) {
            const emailMatches =
              !claudeResets.email ||
              !accountLabel ||
              claudeResets.email.toLowerCase() === accountLabel.toLowerCase();
            if (emailMatches) resets = claudeResets.resets;
          } else if (resource.providerId === "codex" && codexResets) {
            const emailMatches =
              !codexResets.email ||
              !accountLabel ||
              codexResets.email.toLowerCase() === accountLabel.toLowerCase();
            if (emailMatches) resets = codexResets.resets;
          } else if (isAntigravityProvider(resource.providerId)) {
            resets = this.antigravityResets;
          }
        }

        const entry: ProviderEntry = {
          id: `${source.pluginId}:${resource.id}`,
          providerId: resource.providerId,
          displayName,
          logoUrl: meta?.logoUrl ?? null,
          icon: meta?.icon ?? null,
          iconTint: meta?.iconTint ?? null,
          accountLabel,
          signInHint:
            resource.scope.kind === "shared"
              ? "Sign in to this account in the source plugin’s settings, then reload usage."
              : meta?.signInHint ??
                `Sign in to ${displayName}, then reload usage.`,
          expiredHint:
            resource.scope.kind === "shared"
              ? "This account’s session expired. Sign in again in the source plugin’s settings, then reload usage."
              : meta?.expiredHint ??
                `Your ${displayName} session expired. Sign in again, then reload usage.`,
          observedAt: cached?.value.observedAt ?? null,
          refreshError: cached?.value.usage && err ? err : null,
          usage,
          resets,
        };

        machine.providers.push(entry);
      }

      machine.providers = sortByProviderOrder(
        machine.providers,
        (entry) => entry.providerId,
        prefs.providerOrder,
        orderById,
      );
    }

    const knownProviders = sortByProviderOrder(
      Array.from(knownMap.values()),
      (provider) => provider.id,
      prefs.providerOrder,
      orderById,
    );

    return {
      machines,
      knownProviders,
      preferences: prefs,
      isRefreshing: this.backgroundRefreshRunning || this.inFlight.size > 0,
      updatedAt: Date.now(),
    };
  }

  private async tryProjectAccountOverride(
    projectId: string | null | undefined,
    providerId: string,
    force: boolean,
  ): Promise<{
    accountLabel: string;
    planLabel: string | null;
    windows: UsageWindow[];
    observedAt: number | null;
  } | null> {
    if (
      !projectId ||
      (providerId !== "claude-code" && providerId !== "codex")
    ) {
      return null;
    }
    try {
      const view = await this.bb.sdk.plugins.callRpc({
        pluginId: "project-accounts",
        method: "account_view",
        input: { projectId, providerId, refresh: force },
        outputSchema: projectAccountViewSchema,
        signal: AbortSignal.timeout(10_000),
      });
      if (
        !view ||
        view.source !== "own" ||
        view.status !== "ok" ||
        view.windows.length === 0
      ) {
        return null;
      }
      const windows: UsageWindow[] = view.windows.map((w) => ({
        id: w.id,
        kind:
          w.kind ??
          (w.id.includes("5h") || w.label.toLowerCase().includes("five")
            ? "five-hour"
            : w.id.includes("7d") || w.label.toLowerCase().includes("week")
              ? "weekly"
              : "custom"),
        label: w.label,
        usedPercent: Math.max(0, w.usedPercent),
        resetsAt:
          w.resetsAt !== null && Number.isFinite(w.resetsAt)
            ? new Date(w.resetsAt).toISOString()
            : null,
        model: w.model,
        cost: null,
      }));
      return {
        accountLabel: view.email ?? view.label,
        planLabel: view.plan,
        windows,
        observedAt: view.observedAt,
      };
    } catch {
      return null;
    }
  }

  async getComposerUsage(args: {
    providerId: string;
    model?: string | null;
    projectId?: string | null;
    hostId?: string | null;
    force: boolean;
  }): Promise<ComposerUsageResponse> {
    const prefs = await this.getPreferences();
    const isHidden = prefs.hiddenProviders.includes(args.providerId);

    const dashboard = await this.getDashboard(args.force);
    const meta = dashboard.knownProviders.find((p) => p.id === args.providerId);

    if (!prefs.showComposerPill || isHidden) {
      return {
        visible: false,
        hidden: isHidden,
        providerId: args.providerId,
        displayName: meta?.displayName ?? args.providerId,
        logoUrl: meta?.logoUrl ?? null,
        icon: meta?.icon ?? null,
        iconTint: meta?.iconTint ?? null,
        accountLabel: null,
        planLabel: null,
        familyLabel: null,
        status: "unavailable",
        errorMessage: null,
        activeWindow: null,
        windows: [],
        observedAt: null,
        showResetInPill: prefs.showResetInPill,
      };
    }

    const projectOverride = await this.tryProjectAccountOverride(
      args.projectId,
      args.providerId,
      args.force,
    );
    if (projectOverride) {
      const picked = selectComposerWindow(
        projectOverride.windows,
        args.providerId,
        args.model,
      );
      return {
        visible: true,
        hidden: false,
        providerId: args.providerId,
        displayName: meta?.displayName ?? args.providerId,
        logoUrl: meta?.logoUrl ?? null,
        icon: meta?.icon ?? null,
        iconTint: meta?.iconTint ?? null,
        accountLabel: projectOverride.accountLabel,
        planLabel: projectOverride.planLabel,
        familyLabel: picked.familyLabel,
        status: "ok",
        errorMessage: null,
        activeWindow: picked.window,
        windows: projectOverride.windows,
        observedAt: projectOverride.observedAt,
        showResetInPill: prefs.showResetInPill,
      };
    }

    const hostMachines = dashboard.machines.filter((m) => m.kind === "host");
    const orderedMachines: MachineGroup[] = [];
    if (args.hostId) {
      const requested = hostMachines.find((m) => m.id === args.hostId);
      if (requested) orderedMachines.push(requested);
    }
    for (const m of hostMachines) {
      if (!orderedMachines.includes(m)) orderedMachines.push(m);
    }
    for (const m of dashboard.machines) {
      if (!orderedMachines.includes(m)) orderedMachines.push(m);
    }

    const matchesProvider = (entry: ProviderEntry) => {
      if (entry.providerId === args.providerId) return true;
      if (
        isAntigravityProvider(args.providerId) &&
        isAntigravityProvider(entry.providerId)
      ) {
        return true;
      }
      return false;
    };

    let matched: ProviderEntry | null = null;
    for (const machine of orderedMachines) {
      const found = machine.providers.find(matchesProvider);
      if (found) {
        matched = found;
        break;
      }
    }

    if (!matched || !matched.usage) {
      return {
        visible: false,
        hidden: false,
        providerId: args.providerId,
        displayName: meta?.displayName ?? args.providerId,
        logoUrl: meta?.logoUrl ?? null,
        icon: meta?.icon ?? null,
        iconTint: meta?.iconTint ?? null,
        accountLabel: null,
        planLabel: null,
        familyLabel: null,
        status: "unavailable",
        errorMessage: null,
        activeWindow: null,
        windows: [],
        observedAt: null,
        showResetInPill: prefs.showResetInPill,
      };
    }

    const usage = matched.usage;
    if (usage.status !== "ok") {
      return {
        visible: true,
        hidden: false,
        providerId: matched.providerId,
        displayName: matched.displayName,
        logoUrl: matched.logoUrl,
        icon: matched.icon,
        iconTint: matched.iconTint,
        accountLabel: matched.accountLabel ?? usage.accountEmail,
        planLabel: usage.planLabel,
        familyLabel: null,
        status: usage.status,
        errorMessage: usage.status === "error" ? usage.message : null,
        activeWindow: null,
        windows: [],
        observedAt: matched.observedAt,
        showResetInPill: prefs.showResetInPill,
      };
    }

    const picked = selectComposerWindow(
      usage.windows,
      matched.providerId,
      args.model,
    );

    return {
      visible: picked.window !== null,
      hidden: false,
      providerId: matched.providerId,
      displayName: matched.displayName,
      logoUrl: matched.logoUrl,
      icon: matched.icon,
      iconTint: matched.iconTint,
      accountLabel: matched.accountLabel ?? usage.accountEmail,
      planLabel: usage.planLabel,
      familyLabel: picked.familyLabel,
      status: "ok",
      errorMessage: matched.refreshError,
      activeWindow: picked.window,
      windows: usage.windows,
      observedAt: matched.observedAt,
      showResetInPill: prefs.showResetInPill,
    };
  }
}
