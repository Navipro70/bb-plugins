import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

// Standard BB provider-usage.v1 wire contract so built-in `bb settings usage`
// and any other usage consumer automatically discover our Antigravity source.
export const usagePlanSchema = z.object({
  id: z.string().min(1),
  multiplier: z.number().int().positive().nullable(),
});

const accountFields = {
  plan: usagePlanSchema.nullable().default(null),
  accountEmail: z.string().nullable(),
  planLabel: z.string().nullable(),
};

export const usageWindowKindSchema = z.enum([
  "five-hour",
  "daily",
  "weekly",
  "custom",
]);

export const usageWindowSchema = z.object({
  kind: usageWindowKindSchema.default("custom"),
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number().nonnegative(),
  resetsAt: z.string().nullable(),
  model: z.string().nullable(),
  cost: z
    .object({
      usedUsdCents: z.number().nonnegative(),
      limitUsdCents: z.number().positive(),
    })
    .nullable(),
});

export const usageStateSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    ...accountFields,
    windows: z.array(usageWindowSchema),
  }),
  z.object({ status: z.literal("not_installed"), ...accountFields }),
  z.object({ status: z.literal("unauthenticated"), ...accountFields }),
  z.object({ status: z.literal("expired"), ...accountFields }),
  z.object({
    status: z.literal("error"),
    ...accountFields,
    message: z.string(),
  }),
]);

export const usageAccountKeySchema = z
  .string()
  .min(1)
  .nullable()
  .default(null);

export const usageResourceSchema = z.object({
  accountKey: usageAccountKeySchema,
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1),
  scope: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("shared") }),
    z.object({
      kind: z.literal("host"),
      hostId: z.string().min(1),
      hostName: z.string().min(1),
    }),
  ]),
});

export const usageResourceListSchema = z.object({
  label: z.string().min(1).optional(),
  resources: z.array(usageResourceSchema),
});

export const usageMeasurementSchema = z.object({
  accountKey: usageAccountKeySchema,
  observedAt: z.number().int().nonnegative().nullable(),
  usage: usageStateSchema,
});

export const usageListMethod = "provider-usage.v1.listResources";
export const usageFetchMethod = "provider-usage.v1.getResource";

export const usageSourceRpcContract = defineRpcContract({
  [usageListMethod]: {
    input: z.object({}),
    output: usageResourceListSchema,
    experimental_description:
      "Cheap complete inventory of resources owned by this source. Reads local metadata only; never refreshes quota or contacts providers.",
  },
  [usageFetchMethod]: {
    input: z.object({
      resourceId: z.string().min(1),
      refresh: z.boolean(),
    }),
    output: usageMeasurementSchema,
    experimental_description:
      "Returns actual usage for one listed resource. False permits cached observations; true requests a fresh collection attempt.",
  },
});

export type UsageWindow = z.infer<typeof usageWindowSchema>;
export type UsageState = z.infer<typeof usageStateSchema>;
export type UsageResource = z.infer<typeof usageResourceSchema>;
export type UsageResourceList = z.infer<typeof usageResourceListSchema>;
export type UsageMeasurement = z.infer<typeof usageMeasurementSchema>;

// Usage HUD's own frontend RPC contract.
export const iconTintSchema = z
  .object({
    light: z.string(),
    dark: z.string(),
  })
  .nullable();

export const providerIconSchema = z
  .union([z.string(), z.object({ glyph: z.string() })])
  .nullable();

export const resetCreditSchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  label: z.string().min(1),
  description: z.string().nullable(),
  remainingCount: z.number().int().min(1),
  totalCount: z.number().int().min(1).nullable(),
  expiresAt: z.string().nullable(),
  clears: z.array(z.string()),
  note: z.string().nullable(),
  usableNow: z.boolean(),
  canRedeem: z.boolean(),
  unavailableReason: z.string().nullable(),
  redeemKind: z.enum(["claude", "codex"]).nullable(),
  redeemTargetId: z.string().nullable(),
});

export const redeemResetResultSchema = z.object({
  ok: z.boolean(),
  result: z.string(),
  message: z.string(),
  cleared: z.array(z.string()),
  remainingCount: z.number().int().nonnegative().nullable(),
});

export const providerEntrySchema = z.object({
  id: z.string(),
  providerId: z.string(),
  displayName: z.string(),
  logoUrl: z.string().nullable(),
  icon: providerIconSchema,
  iconTint: iconTintSchema,
  accountLabel: z.string().nullable(),
  signInHint: z.string(),
  expiredHint: z.string(),
  observedAt: z.number().nullable(),
  refreshError: z.string().nullable(),
  usage: usageStateSchema.nullable(),
  resets: z.array(resetCreditSchema).default([]),
});

export const machineGroupSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  kind: z.enum(["host", "source"]),
  status: z.string(),
  error: z.string().nullable(),
  providers: z.array(providerEntrySchema),
});

export const knownProviderSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  logoUrl: z.string().nullable(),
  icon: providerIconSchema,
  iconTint: iconTintSchema,
});

export const preferencesSchema = z.object({
  hiddenProviders: z.array(z.string()),
  providerOrder: z.array(z.string()).default([]),
  showComposerPill: z.boolean(),
  showResetInPill: z.boolean(),
  enableAntigravitySource: z.boolean(),
});

export const dashboardResponseSchema = z.object({
  machines: z.array(machineGroupSchema),
  knownProviders: z.array(knownProviderSchema),
  preferences: preferencesSchema,
  isRefreshing: z.boolean(),
  updatedAt: z.number(),
});

export const composerUsageResponseSchema = z.object({
  visible: z.boolean(),
  hidden: z.boolean(),
  providerId: z.string(),
  displayName: z.string(),
  logoUrl: z.string().nullable(),
  icon: providerIconSchema,
  iconTint: iconTintSchema,
  accountLabel: z.string().nullable(),
  planLabel: z.string().nullable(),
  familyLabel: z.string().nullable(),
  status: z.enum([
    "ok",
    "not_installed",
    "unauthenticated",
    "expired",
    "error",
    "unavailable",
  ]),
  errorMessage: z.string().nullable(),
  activeWindow: usageWindowSchema.nullable(),
  windows: z.array(usageWindowSchema),
  observedAt: z.number().nullable(),
  showResetInPill: z.boolean(),
});

export type ResetCredit = z.infer<typeof resetCreditSchema>;
export type RedeemResetResult = z.infer<typeof redeemResetResultSchema>;
export type ProviderEntry = z.infer<typeof providerEntrySchema>;
export type MachineGroup = z.infer<typeof machineGroupSchema>;
export type KnownProvider = z.infer<typeof knownProviderSchema>;
export type UsageHudPreferences = z.infer<typeof preferencesSchema>;
export type DashboardResponse = z.infer<typeof dashboardResponseSchema>;
export type ComposerUsageResponse = z.infer<typeof composerUsageResponseSchema>;

export const usageHudRpcContract = defineRpcContract({
  getDashboard: {
    input: z.object({
      force: z.boolean().default(false),
    }),
    output: dashboardResponseSchema,
    tags: () => ["dashboard"],
  },
  getComposerUsage: {
    input: z.object({
      providerId: z.string().min(1),
      model: z.string().nullable().optional(),
      projectId: z.string().nullable().optional(),
      hostId: z.string().nullable().optional(),
      force: z.boolean().default(false),
    }),
    output: composerUsageResponseSchema,
    tags: (input) => ["dashboard", `provider:${input.providerId}`],
  },
  updatePreferences: {
    input: z.object({
      hiddenProviders: z.array(z.string()).optional(),
      providerOrder: z.array(z.string()).optional(),
      showComposerPill: z.boolean().optional(),
      showResetInPill: z.boolean().optional(),
      enableAntigravitySource: z.boolean().optional(),
    }),
    output: preferencesSchema,
  },
  redeemReset: {
    input: z.object({
      providerId: z.string().min(1),
      resetId: z.string().min(1),
    }),
    output: redeemResetResultSchema,
  },
});
