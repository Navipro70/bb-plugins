import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ResetCredit, UsageMeasurement, UsageWindow } from "./contract";

const execFileAsync = promisify(execFile);

const MIN_VALID_RESET_MS = Date.UTC(2000, 0, 1);

const agyBucketSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  window: z.string().min(1),
  remaining_fraction: z.number(),
  reset_time: z.string().nullable().optional(),
});

const agyGroupSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  buckets: z.array(agyBucketSchema),
});

const agyBankedResetItemSchema = z.object({
  reset_id: z.string().optional(),
  resetId: z.string().optional(),
  display_label: z.string().optional(),
  displayLabel: z.string().optional(),
  expire_time: z.string().nullable().optional(),
  expireTime: z.string().nullable().optional(),
  claimable: z.boolean().optional(),
  ineligible_reason: z.string().nullable().optional(),
  ineligibleReason: z.string().nullable().optional(),
  remaining_count: z.number().int().nonnegative().optional(),
  remainingCount: z.number().int().nonnegative().optional(),
  bucket_ids: z.array(z.string()).optional(),
  bucketIds: z.array(z.string()).optional(),
});

const agyBankedResetSummarySchema = z.object({
  total_remaining: z.number().int().nonnegative().optional(),
  claimable_count: z.number().int().nonnegative().optional(),
  expires_in: z.string().nullable().optional(),
});

const agyUsagePayloadSchema = z.object({
  status: z.string().optional(),
  command: z
    .object({
      name: z.string().optional(),
      data: z
        .object({
          description: z.string().optional(),
          groups: z.array(agyGroupSchema),
          banked_resets: z
            .union([
              z.array(agyBankedResetItemSchema),
              agyBankedResetSummarySchema,
            ])
            .nullable()
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

export const ANTIGRAVITY_PROVIDER_IDS = new Set([
  "acp-antigravity",
  "antigravity",
  "antigravity-plus",
  "antigravity-pro",
  "antigravity-cli",
  "agy",
]);

export function isAntigravityProvider(providerId: string): boolean {
  return (
    ANTIGRAVITY_PROVIDER_IDS.has(providerId) ||
    providerId.includes("antigravity")
  );
}

/**
 * Normalize a reset timestamp from `agy usage --json`.
 * Unused buckets return `1970-01-01T00:00:00Z`, which must become `null`
 * so consumers do not drop the window as already expired.
 */
export function normalizeResetTime(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_VALID_RESET_MS) {
    return null;
  }
  return new Date(parsed).toISOString();
}

function shortGroupName(groupName: string): string {
  const lower = groupName.toLowerCase();
  if (lower.includes("gemini")) return "Gemini";
  if (lower.includes("claude") || lower.includes("gpt") || lower.includes("3p")) {
    return "Claude & GPT";
  }
  return groupName.replace(/\s+models$/i, "").trim() || groupName;
}

function mapBucketKind(
  window: string,
  bucketName: string,
): UsageWindow["kind"] {
  const w = window.toLowerCase();
  const n = bucketName.toLowerCase();
  if (w === "5h" || w.includes("five") || n.includes("five hour")) {
    return "five-hour";
  }
  if (w === "daily" || w === "1d" || n.includes("daily")) {
    return "daily";
  }
  if (w === "weekly" || w === "7d" || n.includes("weekly")) {
    return "weekly";
  }
  return "custom";
}

function extractJsonObject(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return JSON.parse(trimmed.slice(start, end + 1));
  }
  throw new Error("No JSON payload in agy usage output.");
}

function parseAgyBankedResets(
  raw: z.infer<typeof agyUsagePayloadSchema>["command"],
): ResetCredit[] {
  const banked = raw?.data?.banked_resets;
  if (!banked) return [];

  if (Array.isArray(banked)) {
    const out: ResetCredit[] = [];
    for (const item of banked) {
      const remaining = item.remaining_count ?? item.remainingCount ?? 1;
      if (remaining <= 0) continue;
      const id = item.reset_id ?? item.resetId ?? `agy-banked-${out.length}`;
      const label = (item.display_label ?? item.displayLabel ?? "Banked reset").trim();
      const expiresAt = normalizeResetTime(item.expire_time ?? item.expireTime);
      const claimable = Boolean(item.claimable);
      const rawReason = item.ineligible_reason ?? item.ineligibleReason ?? null;
      const bucketIds = item.bucket_ids ?? item.bucketIds ?? [];
      out.push({
        id: `agy:${id}`,
        providerId: "acp-antigravity",
        label,
        description: null,
        remainingCount: remaining,
        totalCount: null,
        expiresAt,
        clears: bucketIds,
        note: "Redeem in Antigravity CLI via /usage",
        usableNow: claimable,
        canRedeem: false,
        unavailableReason: claimable
          ? "Redeem via agy /usage"
          : rawReason || "Not claimable right now",
        redeemKind: null,
        redeemTargetId: null,
      });
    }
    return out;
  }

  const total = banked.total_remaining ?? 0;
  if (total <= 0) return [];
  const claimableCount = banked.claimable_count ?? 0;
  return [
    {
      id: "agy:banked-summary",
      providerId: "acp-antigravity",
      label: "Banked reset",
      description: banked.expires_in ? `Expires in ${banked.expires_in}` : null,
      remainingCount: total,
      totalCount: null,
      expiresAt: null,
      clears: [],
      note: "Redeem in Antigravity CLI via /usage",
      usableNow: claimableCount > 0,
      canRedeem: false,
      unavailableReason:
        claimableCount > 0
          ? "Redeem via agy /usage"
          : "Not claimable right now",
      redeemKind: null,
      redeemTargetId: null,
    },
  ];
}

export function parseAgyUsageOutput(stdout: string): {
  windows: UsageWindow[];
  resets: ResetCredit[];
} {
  const raw = extractJsonObject(stdout);
  const parsed = agyUsagePayloadSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.command?.data) {
    throw new Error("Unexpected JSON shape from agy usage.");
  }

  const windows: UsageWindow[] = [];
  for (const group of parsed.data.command.data.groups) {
    const family = shortGroupName(group.name);
    // Order 5h before weekly within each family so short-term limits appear first.
    const sortedBuckets = [...group.buckets].sort((a, b) => {
      const rank = (kind: UsageWindow["kind"]) =>
        kind === "five-hour" ? 0 : kind === "daily" ? 1 : kind === "weekly" ? 2 : 3;
      return (
        rank(mapBucketKind(a.window, a.name)) -
        rank(mapBucketKind(b.window, b.name))
      );
    });

    for (const bucket of sortedBuckets) {
      const kind = mapBucketKind(bucket.window, bucket.name);
      const remaining = Number.isFinite(bucket.remaining_fraction)
        ? Math.max(0, Math.min(1, bucket.remaining_fraction))
        : 1;
      const usedPercent = Math.max(
        0,
        Math.min(100, Math.round((1 - remaining) * 100)),
      );
      const resetsAt = normalizeResetTime(bucket.reset_time);
      const prefix =
        kind === "five-hour"
          ? "Five-hour limit"
          : kind === "weekly"
            ? "Weekly"
            : kind === "daily"
              ? "Daily limit"
              : bucket.name;
      windows.push({
        id: bucket.id,
        kind,
        label: `${prefix} · ${family}`,
        usedPercent,
        resetsAt,
        model: family,
        cost: null,
      });
    }
  }

  const resets = parseAgyBankedResets(parsed.data.command);
  return { windows, resets };
}

export function parseAgyUsageJson(stdout: string): UsageWindow[] {
  return parseAgyUsageOutput(stdout).windows;
}

export function findAgyBinary(): string | null {
  const home = homedir();
  const candidates = [
    process.env.AGY_BIN,
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
    join(home, ".local/bin/agy"),
    join(home, ".gemini/antigravity-cli/bin/agy"),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep searching
    }
  }
  return "agy";
}

function buildAugmentedPath(): string {
  const home = homedir();
  const extra = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local/bin"),
    join(home, ".gemini/antigravity-cli/bin"),
  ];
  const existing = (process.env.PATH ?? "").split(":").filter(Boolean);
  return Array.from(new Set([...extra, ...existing])).join(":");
}

export interface AntigravityCollection {
  measurement: UsageMeasurement;
  resets: ResetCredit[];
}

export async function collectAntigravityUsageWithResets(
  signal?: AbortSignal,
): Promise<AntigravityCollection> {
  const binary = findAgyBinary() ?? "agy";
  try {
    const { stdout, stderr } = await execFileAsync(
      binary,
      ["usage", "--json"],
      {
        timeout: 25_000,
        maxBuffer: 1024 * 1024,
        signal,
        env: {
          ...process.env,
          PATH: buildAugmentedPath(),
          NO_COLOR: "1",
          TERM: "dumb",
        },
      },
    );

    const combined = `${stdout}\n${stderr}`.toLowerCase();
    if (
      !stdout.trim() &&
      (combined.includes("login") ||
        combined.includes("sign in") ||
        combined.includes("unauthenticated"))
    ) {
      return {
        measurement: {
          accountKey: null,
          observedAt: null,
          usage: {
            status: "unauthenticated",
            plan: null,
            accountEmail: null,
            planLabel: null,
          },
        },
        resets: [],
      };
    }

    const { windows, resets } = parseAgyUsageOutput(stdout);
    return {
      measurement: {
        accountKey: null,
        observedAt: Date.now(),
        usage: {
          status: "ok",
          plan: null,
          accountEmail: null,
          planLabel: null,
          windows,
        },
      },
      resets,
    };
  } catch (err: unknown) {
    const error = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
    };
    if (error?.code === "ENOENT") {
      return {
        measurement: {
          accountKey: null,
          observedAt: null,
          usage: {
            status: "not_installed",
            plan: null,
            accountEmail: null,
            planLabel: null,
          },
        },
        resets: [],
      };
    }
    const text = `${error?.stderr ?? ""}\n${error?.stdout ?? ""}\n${error?.message ?? ""}`.toLowerCase();
    if (
      text.includes("unauthenticated") ||
      text.includes("not signed in") ||
      text.includes("login") ||
      text.includes("no credentials")
    ) {
      return {
        measurement: {
          accountKey: null,
          observedAt: null,
          usage: {
            status: "unauthenticated",
            plan: null,
            accountEmail: null,
            planLabel: null,
          },
        },
        resets: [],
      };
    }
    if (text.includes("expired") || text.includes("token")) {
      return {
        measurement: {
          accountKey: null,
          observedAt: null,
          usage: {
            status: "expired",
            plan: null,
            accountEmail: null,
            planLabel: null,
          },
        },
        resets: [],
      };
    }
    const detail =
      (error?.stderr ?? "").trim().split("\n")[0] ||
      error?.message ||
      "Could not collect Antigravity usage.";
    return {
      measurement: {
        accountKey: null,
        observedAt: null,
        usage: {
          status: "error",
          plan: null,
          accountEmail: null,
          planLabel: null,
          message: detail.slice(0, 180),
        },
      },
      resets: [],
    };
  }
}

export async function collectAntigravityUsage(
  signal?: AbortSignal,
): Promise<UsageMeasurement> {
  const { measurement } = await collectAntigravityUsageWithResets(signal);
  return measurement;
}

/**
 * Determine whether an Antigravity model ID belongs to the 3rd-party
 * Claude & GPT quota group rather than the Gemini group.
 */
export function isAntigravityThirdPartyModel(
  model: string | null | undefined,
): boolean {
  if (!model) return false;
  return /\b(claude|opus|sonnet|haiku|gpt|o1|o3|o4)\b/i.test(
    model.replace(/[-_.]/g, " "),
  );
}

/**
 * Pick the most relevant 5-hour (or fallback) quota window for the active
 * composer provider and model selection.
 */
export function selectComposerWindow(
  windows: UsageWindow[],
  providerId: string,
  model: string | null | undefined,
  nowMs = Date.now(),
): { window: UsageWindow | null; familyLabel: string | null } {
  const active = windows.filter(
    (w) => w.resetsAt === null || Date.parse(w.resetsAt) > nowMs,
  );
  const pool = active.length > 0 ? active : windows;
  if (pool.length === 0) {
    return { window: null, familyLabel: null };
  }

  if (isAntigravityProvider(providerId)) {
    const wantsThirdParty = isAntigravityThirdPartyModel(model);
    const familyLabel = wantsThirdParty ? "Claude & GPT" : "Gemini";
    const matchesFamily = (w: UsageWindow) => {
      const hay = `${w.id} ${w.label} ${w.model ?? ""}`.toLowerCase();
      return wantsThirdParty
        ? hay.includes("3p") || hay.includes("claude") || hay.includes("gpt")
        : hay.includes("gemini");
    };
    const familyWindows = pool.filter(matchesFamily);
    const chosen =
      familyWindows.find((w) => w.kind === "five-hour") ??
      familyWindows[0] ??
      pool.find((w) => w.kind === "five-hour") ??
      pool[0] ??
      null;
    return { window: chosen, familyLabel };
  }

  // Prefer general (model-agnostic) 5-hour window first, e.g. Claude Code 5h.
  const generalFiveHour = pool.find(
    (w) => w.kind === "five-hour" && w.model === null,
  );
  if (generalFiveHour) {
    return { window: generalFiveHour, familyLabel: null };
  }

  // Otherwise any 5-hour window.
  const anyFiveHour = pool.find((w) => w.kind === "five-hour");
  if (anyFiveHour) {
    return { window: anyFiveHour, familyLabel: anyFiveHour.model };
  }

  // Fallback for providers like Codex Free that report a custom session window.
  const general = pool.find((w) => w.model === null) ?? pool[0] ?? null;
  return { window: general, familyLabel: general?.model ?? null };
}
