import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  experimental_usePluginId as usePluginId,
  useRealtime,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  DashboardResponse,
  RedeemResetResult,
  usageHudRpcContract,
} from "../contract";
import { sortByProviderOrder } from "../provider-order";

const POLL_MS = 2 * 60_000;

interface StoreState {
  data: DashboardResponse | null;
  isRefreshing: boolean;
  hydratedPluginId: string | null;
}

let state: StoreState = {
  data: null,
  isRefreshing: false,
  hydratedPluginId: null,
};

let inFlightPromise: Promise<void> | null = null;
let inFlightForce = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): StoreState {
  return state;
}

function storageKeyFor(pluginId: string): string {
  return `bb.${pluginId}.dashboard-cache.v1`;
}

function hydrateFromStorage(pluginId: string): void {
  if (state.hydratedPluginId === pluginId) return;
  let cached: DashboardResponse | null = state.data;
  if (cached === null) {
    try {
      const raw = window.localStorage.getItem(storageKeyFor(pluginId));
      if (raw) {
        const parsed = JSON.parse(raw) as DashboardResponse;
        if (parsed && Array.isArray(parsed.machines) && parsed.preferences) {
          cached = { ...parsed, isRefreshing: false };
        }
      }
    } catch {
      // ignore invalid storage payload
    }
  }
  state = {
    data: cached,
    isRefreshing: state.isRefreshing,
    hydratedPluginId: pluginId,
  };
}

function persistToStorage(pluginId: string, data: DashboardResponse): void {
  try {
    window.localStorage.setItem(
      storageKeyFor(pluginId),
      JSON.stringify({ ...data, isRefreshing: false }),
    );
  } catch {
    // ignore quota errors
  }
}

export function useDashboardStore() {
  const pluginId = usePluginId();
  const rpc = useRpc<typeof usageHudRpcContract>();

  // Hydrate synchronously once before the first paint so cached limits appear
  // immediately without flashing a skeleton.
  hydrateFromStorage(pluginId);

  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const fetchDashboard = useCallback(
    (force: boolean) => {
      if (inFlightPromise && (!force || inFlightForce)) {
        return inFlightPromise;
      }
      inFlightForce = force;
      state = {
        ...state,
        isRefreshing: true,
      };
      emit();

      const promise = rpc
        .call("getDashboard", { force })
        .then(
          (res) => {
            persistToStorage(pluginId, res);
            state = {
              data: res,
              isRefreshing: res.isRefreshing,
              hydratedPluginId: pluginId,
            };
            emit();
          },
          () => {
            state = {
              ...state,
              isRefreshing: false,
            };
            emit();
          },
        )
        .finally(() => {
          if (inFlightPromise === promise) {
            inFlightPromise = null;
            inFlightForce = false;
          }
        });

      inFlightPromise = promise;
      return promise;
    },
    [pluginId, rpc],
  );

  useEffect(() => {
    fetchDashboard(false);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchDashboard(false);
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [fetchDashboard]);

  useRealtime("usage-changed", () => {
    fetchDashboard(false);
  });

  const updatePreferences = useCallback(
    async (patch: {
      hiddenProviders?: string[];
      providerOrder?: string[];
      showComposerPill?: boolean;
      showResetInPill?: boolean;
      enableAntigravitySource?: boolean;
    }) => {
      // Optimistically apply preference change so the UI never flickers.
      if (state.data) {
        const nextOrder =
          patch.providerOrder ?? state.data.preferences.providerOrder ?? [];
        const nextKnownProviders =
          patch.providerOrder !== undefined
            ? sortByProviderOrder(
                state.data.knownProviders,
                (p) => p.id,
                nextOrder,
              )
            : state.data.knownProviders;
        const nextMachines =
          patch.providerOrder !== undefined
            ? state.data.machines.map((machine) => ({
                ...machine,
                providers: sortByProviderOrder(
                  machine.providers,
                  (entry) => entry.providerId,
                  nextOrder,
                ),
              }))
            : state.data.machines;
        const nextData: DashboardResponse = {
          ...state.data,
          knownProviders: nextKnownProviders,
          machines: nextMachines,
          preferences: {
            ...state.data.preferences,
            ...(patch.hiddenProviders !== undefined
              ? { hiddenProviders: patch.hiddenProviders }
              : {}),
            ...(patch.providerOrder !== undefined
              ? { providerOrder: patch.providerOrder }
              : {}),
            ...(patch.showComposerPill !== undefined
              ? { showComposerPill: patch.showComposerPill }
              : {}),
            ...(patch.showResetInPill !== undefined
              ? { showResetInPill: patch.showResetInPill }
              : {}),
            ...(patch.enableAntigravitySource !== undefined
              ? { enableAntigravitySource: patch.enableAntigravitySource }
              : {}),
          },
        };
        persistToStorage(pluginId, nextData);
        state = { ...state, data: nextData };
        emit();
      }
      await rpc.call("updatePreferences", patch);
      await fetchDashboard(false);
    },
    [pluginId, rpc, fetchDashboard],
  );

  const redeemReset = useCallback(
    async (providerId: string, resetId: string): Promise<RedeemResetResult> => {
      const result = await rpc.call("redeemReset", { providerId, resetId });
      if (result.ok) {
        await fetchDashboard(true);
      }
      return result;
    },
    [rpc, fetchDashboard],
  );

  return {
    data: snap.data,
    isRefreshing: snap.isRefreshing || Boolean(snap.data?.isRefreshing),
    refresh: () => fetchDashboard(true),
    reload: () => fetchDashboard(false),
    updatePreferences,
    redeemReset,
  };
}
