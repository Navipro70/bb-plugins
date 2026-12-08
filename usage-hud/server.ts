import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  usageFetchMethod,
  usageHudRpcContract,
  usageListMethod,
  usageSourceRpcContract,
  type UsageHudPreferences,
} from "./src/contract";
import {
  parseProviderIdList,
  serializeProviderIdList,
} from "./src/provider-order";
import { UsageStore } from "./src/usage-store";

export { usageHudRpcContract, usageSourceRpcContract } from "./src/contract";

export default async function usageHudPlugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    hiddenProviders: {
      type: "string",
      label: "Hidden providers",
      description:
        "Comma-separated provider IDs hidden from the sidebar usage card and composer pill (for example: codex).",
      default: "",
      experimental_schema: z.string().max(1024),
    },
    providerOrder: {
      type: "string",
      label: "Provider display order",
      description:
        "Comma-separated provider IDs controlling tab and section order in Usage HUD.",
      default: "",
      experimental_schema: z.string().max(1024),
    },
    showComposerPill: {
      type: "boolean",
      label: "Show 5-hour limit in composer",
      description:
        "Display the active provider and model's 5-hour quota ring beside the composer controls.",
      default: true,
    },
    showResetInPill: {
      type: "boolean",
      label: "Show reset countdown in composer",
      description:
        "Include the time remaining until reset next to the percentage in the composer pill.",
      default: true,
    },
    enableAntigravitySource: {
      type: "boolean",
      label: "Collect local Antigravity usage",
      description:
        "Read 5-hour and weekly Gemini and Claude/GPT quotas via `agy usage --json` without accessing macOS Keychain.",
      default: true,
    },
  });

  const getPreferences = async (): Promise<UsageHudPreferences> => {
    const raw = await settings.get();
    return {
      hiddenProviders: parseProviderIdList(raw.hiddenProviders),
      providerOrder: parseProviderIdList(raw.providerOrder),
      showComposerPill: raw.showComposerPill,
      showResetInPill: raw.showResetInPill,
      enableAntigravitySource: raw.enableAntigravitySource,
    };
  };

  const store = new UsageStore(bb, getPreferences);
  bb.onDispose(() => store.dispose());

  // Publish Antigravity quotas through BB's standard provider-usage.v1 contract.
  bb.rpc.register(
    usageSourceRpcContract,
    {
      [usageListMethod]: async () => store.listOwnResources(),
      [usageFetchMethod]: async ({ resourceId, refresh }, ctx) =>
        store.getOwnResource(resourceId, refresh, ctx.experimental_signal),
    },
    {
      experimental_discoverable: true,
      experimental_description:
        "Local Antigravity 5-hour and weekly quota windows collected through `agy usage --json`.",
    },
  );

  // Expose Usage HUD's dashboard, composer pill, and preference endpoints.
  bb.rpc.register(usageHudRpcContract, {
    getDashboard: async ({ force }) => store.getDashboard(force),
    getComposerUsage: async (input) => store.getComposerUsage(input),
    updatePreferences: async (patch) => {
      const updates: Partial<{
        hiddenProviders: string;
        providerOrder: string;
        showComposerPill: boolean;
        showResetInPill: boolean;
        enableAntigravitySource: boolean;
      }> = {};
      if (patch.hiddenProviders !== undefined) {
        updates.hiddenProviders = serializeProviderIdList(
          patch.hiddenProviders,
        );
      }
      if (patch.providerOrder !== undefined) {
        updates.providerOrder = serializeProviderIdList(patch.providerOrder);
      }
      if (patch.showComposerPill !== undefined) {
        updates.showComposerPill = patch.showComposerPill;
      }
      if (patch.showResetInPill !== undefined) {
        updates.showResetInPill = patch.showResetInPill;
      }
      if (patch.enableAntigravitySource !== undefined) {
        updates.enableAntigravitySource = patch.enableAntigravitySource;
      }
      if (Object.keys(updates).length > 0) {
        await settings.experimental_set(updates);
      }
      const needsUsageRefresh =
        patch.enableAntigravitySource !== undefined ||
        patch.hiddenProviders !== undefined;
      if (needsUsageRefresh) {
        store.markAllStale();
      }
      bb.rpc.experimental_invalidate(["dashboard"]);
      bb.realtime.publish("usage-changed", {});
      return getPreferences();
    },
    redeemReset: async ({ providerId, resetId }) =>
      store.redeemReset(providerId, resetId),
  });

  settings.onChange(() => {
    store.markAllStale();
    bb.rpc.experimental_invalidate(["dashboard"]);
    bb.realtime.publish("usage-changed", {});
  });

  const onTurnFinished = () => {
    store.markAllStale();
    bb.rpc.experimental_invalidate(["dashboard"]);
    bb.realtime.publish("usage-changed", {});
  };
  bb.events.on("thread.idle", onTurnFinished);
  bb.events.on("thread.failed", onTurnFinished);

  // CLI: `bb usage-hud [status|hide <provider>|show <provider>]`
  bb.cli.register({
    name: "usage-hud",
    summary: "Inspect provider usage limits and toggle visible providers",
    commands: [
      {
        name: "status",
        summary: "Show current usage limits and visible/hidden providers",
        usage: "bb usage-hud status [--refresh] [--json]",
      },
      {
        name: "hide",
        summary: "Hide a provider from Usage HUD",
        usage: "bb usage-hud hide <providerId>",
      },
      {
        name: "show",
        summary: "Show a previously hidden provider in Usage HUD",
        usage: "bb usage-hud show <providerId>",
      },
      {
        name: "order",
        summary: "Set custom provider display order (or 'reset' to clear)",
        usage: "bb usage-hud order <id1,id2,...|reset>",
      },
    ],
    run: async (argv) => {
      const sub = argv[0] ?? "status";
      if (sub === "hide") {
        const id = (argv[1] ?? "").trim();
        if (!id) {
          return {
            exitCode: 1,
            stderr: "Usage: bb usage-hud hide <providerId>\n",
          };
        }
        const prefs = await getPreferences();
        const next = Array.from(new Set([...prefs.hiddenProviders, id]));
        await settings.experimental_set({
          hiddenProviders: serializeProviderIdList(next),
        });
        return { exitCode: 0, stdout: `Hidden providers: ${next.join(", ")}\n` };
      }

      if (sub === "show") {
        const id = (argv[1] ?? "").trim();
        if (!id) {
          return {
            exitCode: 1,
            stderr: "Usage: bb usage-hud show <providerId>\n",
          };
        }
        const prefs = await getPreferences();
        const next = prefs.hiddenProviders.filter((p) => p !== id);
        await settings.experimental_set({
          hiddenProviders: serializeProviderIdList(next),
        });
        return {
          exitCode: 0,
          stdout:
            next.length > 0
              ? `Hidden providers: ${next.join(", ")}\n`
              : "All providers are visible.\n",
        };
      }

      if (sub === "order") {
        const arg = argv.slice(1).join(",").trim();
        if (!arg) {
          const prefs = await getPreferences();
          return {
            exitCode: 0,
            stdout:
              prefs.providerOrder.length > 0
                ? `Provider order: ${prefs.providerOrder.join(", ")}\n`
                : "Provider order: default\n",
          };
        }
        const next = arg === "reset" ? [] : parseProviderIdList(arg);
        await settings.experimental_set({
          providerOrder: serializeProviderIdList(next),
        });
        return {
          exitCode: 0,
          stdout:
            next.length > 0
              ? `Provider order: ${next.join(", ")}\n`
              : "Provider order reset to default.\n",
        };
      }

      if (sub !== "status" && !sub.startsWith("-")) {
        return {
          exitCode: 1,
          stderr: `Unknown subcommand: ${sub}\nUsage: bb usage-hud [status|hide <providerId>|show <providerId>|order <ids|reset>]\n`,
        };
      }

      const refresh = argv.includes("--refresh");
      const asJson = argv.includes("--json");
      const data = await store.getDashboard(refresh);
      if (asJson) {
        return { exitCode: 0, stdout: `${JSON.stringify(data, null, 2)}\n` };
      }
      const hidden = new Set(data.preferences.hiddenProviders);
      const lines: string[] = [];
      for (const machine of data.machines) {
        const visible = machine.providers.filter(
          (p) => !hidden.has(p.providerId),
        );
        if (visible.length === 0) continue;
        lines.push(`${machine.displayName}:`);
        for (const p of visible) {
          const header = [
            p.displayName,
            p.accountLabel,
            p.usage?.planLabel ? `[${p.usage.planLabel}]` : null,
          ]
            .filter(Boolean)
            .join(" · ");
          if (!p.usage) {
            lines.push(`  ${header}: unavailable`);
            continue;
          }
          if (p.usage.status !== "ok") {
            lines.push(`  ${header}: ${p.usage.status}`);
            continue;
          }
          lines.push(`  ${header}:`);
          for (const w of p.usage.windows) {
            lines.push(
              `    ${w.label}: ${Math.round(w.usedPercent)}%${w.resetsAt ? ` (resets ${w.resetsAt})` : ""}`,
            );
          }
          for (const r of p.resets) {
            const countPrefix = r.remainingCount > 1 ? `${r.remainingCount}x ` : "";
            const exp = r.expiresAt ? ` · exp ${r.expiresAt.slice(0, 10)}` : "";
            const status = r.usableNow
              ? "usable"
              : r.unavailableReason ?? "unavailable";
            lines.push(`    Reset: ${countPrefix}${r.label}${exp} [${status}]`);
          }
        }
      }
      if (data.preferences.providerOrder.length > 0) {
        lines.push(
          `Provider order: ${data.preferences.providerOrder.join(", ")}`,
        );
      }
      if (data.preferences.hiddenProviders.length > 0) {
        lines.push(
          `Hidden providers: ${data.preferences.hiddenProviders.join(", ")}`,
        );
      }
      return {
        exitCode: 0,
        stdout: `${lines.length > 0 ? lines.join("\n") : "No usage sources available."}\n`,
      };
    },
  });
}
