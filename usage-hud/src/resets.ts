import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { RedeemResetResult, ResetCredit } from "./contract";

const execFileAsync = promisify(execFile);

const CLAUDE_GRANT_ID_RE = /^[a-z0-9_-]{1,40}$/;
const CLAUDE_API_BASE = "https://api.anthropic.com";
const CLAUDE_OAUTH_BETA = "oauth-2025-04-20";
const CODEX_API_BASE = "https://chatgpt.com/backend-api";
const RESET_CACHE_TTL_MS = 15 * 60_000;
const CLAUDE_FORCE_MIN_AGE_MS = 2 * 60_000;
const RATE_LIMIT_BACKOFF_MS = 2 * 60_000;
const EMPTY_CACHE_BACKOFF_MS = 45_000;
const FORCE_MIN_RETRY_GAP_MS = 15_000;
const REQUEST_TIMEOUT_MS = 12_000;

const CLAUDE_CLEAR_LABELS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "7d",
  seven_day_overage_included: "Fable",
  seven_day_omelette: "Fable",
  seven_day_opus: "Opus",
  seven_day_sonnet: "Sonnet",
  seven_day_cowork: "Cowork",
  seven_day_oauth_apps: "OAuth apps",
};

const claudeGrantSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional().nullable(),
  resets_total: z.number().int().nonnegative().optional().nullable(),
  resets_left: z.number().int().nonnegative().default(0),
  starts_at: z.string().nullable().optional(),
  ends_at: z.string().nullable().optional(),
  clears: z.array(z.string()).default([]),
  paused: z.boolean().default(false),
  usable_now: z.boolean().default(false),
  use_requires_limit: z.boolean().default(false),
  type: z.enum(["session", "weekly", "full"]).nullable().optional(),
  gives_back_weekly: z.boolean().default(false),
  unavailable_reason: z.string().nullable().optional(),
});

const claudeCedarEmberSchema = z.object({
  eligible: z.boolean().default(false),
  ineligible_reason: z.string().nullable().optional(),
  at_limit: z.boolean().default(false),
  grants: z.array(claudeGrantSchema).default([]),
  next_grant_id: z.string().nullable().optional(),
  weekly_resets_at: z.string().nullable().optional(),
  cooldown_until: z.string().nullable().optional(),
});

const claudeClaimResponseSchema = z.object({
  result: z.string(),
  reason: z.string().nullable().optional(),
  resets_left: z.number().int().nonnegative().nullable().optional(),
  cleared: z.array(z.string()).optional(),
  weekly_resets_at: z.string().nullable().optional(),
});

const codexCreditItemSchema = z.object({
  id: z.string().min(1),
  reset_type: z.string().default("codex_rate_limits"),
  is_supported_by_plan: z.boolean().default(true),
  status: z.string().default("available"),
  granted_at: z.string().nullable().optional(),
  expires_at: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});

const codexCreditsResponseSchema = z.object({
  available_count: z.number().int().nonnegative().default(0),
  credits: z.array(codexCreditItemSchema).default([]),
});

const codexUsageSummarySchema = z.object({
  rate_limit_reset_credits: z
    .object({
      available_count: z.number().int().nonnegative().optional(),
      applicable_available_count: z.number().int().nonnegative().optional(),
    })
    .nullable()
    .optional(),
});

export interface ClaudeCredentials {
  accessToken: string;
  organizationUuid: string | null;
  email: string | null;
}

export interface CodexCredentials {
  accessToken: string;
  accountId: string | null;
  email: string | null;
}

export interface ProviderResetsSnapshot {
  email: string | null;
  resets: ResetCredit[];
}

export function mapClaudeClearLabel(code: string): string {
  return CLAUDE_CLEAR_LABELS[code] ?? code.replace(/_/g, " ");
}

function normalizeIsoTimestamp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function humanizeClaudeUnavailableReason(
  reason: string | null | undefined,
  useRequiresLimit: boolean,
  atLimit: boolean,
  inCooldown: boolean,
): string | null {
  if (inCooldown) return "In cooldown";
  if (useRequiresLimit && !atLimit) return "Available at limit";
  if (!reason) return "Unavailable right now";
  const r = reason.toLowerCase();
  if (r.includes("limit")) return "Available at limit";
  if (r.includes("cooldown")) return "In cooldown";
  if (r.includes("paused")) return "Temporarily paused";
  if (r === "unavailable") return "Unavailable right now";
  return reason.replace(/_/g, " ");
}

function classifyClaudeGrantLabel(grant: z.infer<typeof claudeGrantSchema>): {
  label: string;
  note: string | null;
} {
  if (grant.gives_back_weekly) {
    return {
      label: "Fable reset",
      note: "Frees up only what Fable used this week.",
    };
  }
  if (grant.type === "session") {
    return { label: "5h reset", note: null };
  }
  if (grant.type === "weekly") {
    return { label: "Weekly reset", note: null };
  }
  if (grant.type === "full") {
    return { label: "Full reset", note: null };
  }
  const hasFiveHour = grant.clears.includes("five_hour");
  const hasOther = grant.clears.some((c) => c !== "five_hour");
  if (hasFiveHour && !hasOther) return { label: "5h reset", note: null };
  if (hasOther && !hasFiveHour) return { label: "Weekly reset", note: null };
  return { label: "Full reset", note: null };
}

/**
 * Parse the `cedar_ember` section of Claude Code's `/api/oauth/usage` response.
 */
export function parseClaudeCedarEmber(
  rawCedarEmber: unknown,
  organizationUuid: string | null,
  nowMs = Date.now(),
): ResetCredit[] {
  const parsed = claudeCedarEmberSchema.safeParse(rawCedarEmber);
  if (!parsed.success || !parsed.data.eligible) {
    return [];
  }
  const data = parsed.data;
  const cooldownMs = data.cooldown_until ? Date.parse(data.cooldown_until) : NaN;
  const inCooldown = Number.isFinite(cooldownMs) && cooldownMs > nowMs;

  const activeGrants = data.grants.filter((g) => {
    if (g.paused) return false;
    if (g.resets_left <= 0 && !g.usable_now) return false;
    if (g.ends_at) {
      const endsMs = Date.parse(g.ends_at);
      if (Number.isFinite(endsMs) && endsMs <= nowMs) return false;
    }
    return true;
  });

  const credits: ResetCredit[] = activeGrants.map((grant) => {
    const { label, note } = classifyClaudeGrantLabel(grant);
    const expiresAt = normalizeIsoTimestamp(grant.ends_at);
    const clears = Array.from(new Set(grant.clears.map(mapClaudeClearLabel)));
    const validId = CLAUDE_GRANT_ID_RE.test(grant.id);
    const canRedeem = Boolean(organizationUuid && validId);
    const usableNow = Boolean(grant.usable_now) && !inCooldown;

    let unavailableReason: string | null = null;
    if (!canRedeem) {
      unavailableReason = "Sign in to Claude Code to use";
    } else if (!usableNow) {
      unavailableReason = humanizeClaudeUnavailableReason(
        grant.unavailable_reason,
        grant.use_requires_limit,
        data.at_limit,
        inCooldown,
      );
    }

    return {
      id: `claude:${grant.id}`,
      providerId: "claude-code",
      label,
      description: grant.label?.trim() || null,
      remainingCount: Math.max(1, grant.resets_left),
      totalCount:
        grant.resets_total && grant.resets_total > 0 ? grant.resets_total : null,
      expiresAt,
      clears,
      note,
      usableNow,
      canRedeem,
      unavailableReason,
      redeemKind: canRedeem ? "claude" : null,
      redeemTargetId: canRedeem ? grant.id : null,
    };
  });

  credits.sort((a, b) => {
    if (a.usableNow !== b.usableNow) return a.usableNow ? -1 : 1;
    const expA = a.expiresAt ? Date.parse(a.expiresAt) : Number.MAX_SAFE_INTEGER;
    const expB = b.expiresAt ? Date.parse(b.expiresAt) : Number.MAX_SAFE_INTEGER;
    return expA - expB;
  });

  return credits;
}

function compactCodexResetLabel(rawTitle: string | null | undefined): string {
  const title = (rawTitle ?? "").trim();
  if (!title) return "Full reset";
  const stripped = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
  return stripped || title;
}

/**
 * Parse Codex `/wham/rate-limit-reset-credits` (and optional `/wham/usage`
 * applicability summary) into grouped, earliest-expiring-first ResetCredits.
 */
export function parseCodexResetCredits(
  rawCredits: unknown,
  rawUsage?: unknown,
  nowMs = Date.now(),
): ResetCredit[] {
  const parsed = codexCreditsResponseSchema.safeParse(rawCredits);
  if (!parsed.success) return [];

  const usageParsed = rawUsage
    ? codexUsageSummarySchema.safeParse(rawUsage)
    : null;
  const applicableCount =
    usageParsed?.success
      ? usageParsed.data.rate_limit_reset_credits?.applicable_available_count
      : undefined;

  const available = parsed.data.credits.filter((c) => {
    if (c.status.toLowerCase() !== "available") return false;
    if (c.expires_at) {
      const exp = Date.parse(c.expires_at);
      if (Number.isFinite(exp) && exp <= nowMs) return false;
    }
    return true;
  });

  if (available.length === 0) return [];

  // Group identical credit kinds together so multiple banked monthly passes
  // show as one crisp `2× Full reset` row targeting the soonest-expiring pass.
  const groups = new Map<
    string,
    Array<z.infer<typeof codexCreditItemSchema>>
  >();
  for (const item of available) {
    const key = `${item.reset_type}::${(item.title ?? "").trim()}`;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }

  const out: ResetCredit[] = [];
  for (const items of groups.values()) {
    items.sort((a, b) => {
      const expA = a.expires_at
        ? Date.parse(a.expires_at)
        : Number.MAX_SAFE_INTEGER;
      const expB = b.expires_at
        ? Date.parse(b.expires_at)
        : Number.MAX_SAFE_INTEGER;
      return expA - expB;
    });

    const next = items[0]!;
    const supported = items.some((c) => c.is_supported_by_plan);
    const target = items.find((c) => c.is_supported_by_plan) ?? next;
    const label = compactCodexResetLabel(next.title);
    const fullTitle = (next.title ?? "").trim();
    const descParts = [
      fullTitle && fullTitle !== label ? fullTitle : null,
      next.description?.trim() || null,
    ].filter(Boolean);

    const usableNow =
      supported && (applicableCount === undefined || applicableCount > 0);
    let unavailableReason: string | null = null;
    if (!supported) {
      unavailableReason = "Not supported on current plan";
    } else if (applicableCount === 0) {
      unavailableReason = "Available when rate-limited";
    }

    const clears =
      next.reset_type === "codex_rate_limits"
        ? ["Codex limits"]
        : [next.reset_type.replace(/_/g, " ")];

    out.push({
      id: `codex:${target.id}`,
      providerId: "codex",
      label,
      description: descParts.length > 0 ? descParts.join(" — ") : null,
      remainingCount: items.length,
      totalCount: null,
      expiresAt: normalizeIsoTimestamp(target.expires_at),
      clears,
      note:
        items.length > 1
          ? "Uses the soonest-expiring credit first."
          : null,
      usableNow,
      canRedeem: supported,
      unavailableReason,
      redeemKind: supported ? "codex" : null,
      redeemTargetId: supported ? target.id : null,
    });
  }

  out.sort((a, b) => {
    if (a.usableNow !== b.usableNow) return a.usableNow ? -1 : 1;
    const expA = a.expiresAt ? Date.parse(a.expiresAt) : Number.MAX_SAFE_INTEGER;
    const expB = b.expiresAt ? Date.parse(b.expiresAt) : Number.MAX_SAFE_INTEGER;
    return expA - expB;
  });

  return out;
}

let cachedClaudeUserAgent: string | null = null;

function getClaudeCliUserAgent(): string {
  if (cachedClaudeUserAgent) return cachedClaudeUserAgent;
  let version = "2.1.337";
  try {
    const dir = join(homedir(), ".local", "share", "claude", "versions");
    const entries = readdirSync(dir).filter((name) => /^\d+\.\d+\.\d+/.test(name));
    if (entries.length > 0) {
      entries.sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
      );
      version = entries[entries.length - 1]!;
    }
  } catch {
    // use fallback version
  }
  cachedClaudeUserAgent = `claude-cli/${version} (external, cli)`;
  return cachedClaudeUserAgent;
}

function readJsonFileSafe(path: string): unknown | null {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function extractJwtEmail(token: string): string | null {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return null;
    const payload = JSON.parse(
      Buffer.from(parts[1]!, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const profile = payload["https://api.openai.com/profile"];
    if (
      profile &&
      typeof profile === "object" &&
      typeof (profile as Record<string, unknown>).email === "string"
    ) {
      return (profile as Record<string, unknown>).email as string;
    }
    if (typeof payload.email === "string") return payload.email;
  } catch {
    // ignore invalid JWT
  }
  return null;
}

export async function readClaudeCredentials(): Promise<ClaudeCredentials | null> {
  const home = homedir();
  const claudeConfig = readJsonFileSafe(join(home, ".claude.json")) as {
    oauthAccount?: { organizationUuid?: string; emailAddress?: string };
  } | null;
  const organizationUuid =
    typeof claudeConfig?.oauthAccount?.organizationUuid === "string"
      ? claudeConfig.oauthAccount.organizationUuid
      : null;
  const email =
    typeof claudeConfig?.oauthAccount?.emailAddress === "string"
      ? claudeConfig.oauthAccount.emailAddress
      : null;

  const extractToken = (raw: unknown): string | null => {
    if (!raw || typeof raw !== "object") return null;
    const oauth = (raw as { claudeAiOauth?: { accessToken?: unknown } })
      .claudeAiOauth;
    if (oauth && typeof oauth.accessToken === "string" && oauth.accessToken) {
      return oauth.accessToken;
    }
    return null;
  };

  // Prefer macOS Keychain (same entry Claude Code CLI writes), fallback to file.
  if (process.platform === "darwin") {
    try {
      const account = process.env.USER || userInfo().username;
      const { stdout } = await execFileAsync(
        "/usr/bin/security",
        [
          "find-generic-password",
          "-a",
          account,
          "-w",
          "-s",
          "Claude Code-credentials",
        ],
        { timeout: 4_000, maxBuffer: 256 * 1024 },
      );
      const token = extractToken(JSON.parse(stdout.trim()));
      if (token) {
        return { accessToken: token, organizationUuid, email };
      }
    } catch {
      // fall through to credentials file
    }
  }

  const fileCreds = readJsonFileSafe(join(home, ".claude", ".credentials.json"));
  const fileToken = extractToken(fileCreds);
  if (fileToken) {
    return { accessToken: fileToken, organizationUuid, email };
  }
  return null;
}

export function readCodexCredentials(): CodexCredentials | null {
  const home = homedir();
  const raw = readJsonFileSafe(join(home, ".codex", "auth.json")) as {
    tokens?: {
      access_token?: unknown;
      account_id?: unknown;
      id_token?: unknown;
    };
  } | null;
  const accessToken =
    typeof raw?.tokens?.access_token === "string" && raw.tokens.access_token
      ? raw.tokens.access_token
      : null;
  if (!accessToken) return null;

  const accountId =
    typeof raw?.tokens?.account_id === "string" && raw.tokens.account_id
      ? raw.tokens.account_id
      : null;
  const idToken =
    typeof raw?.tokens?.id_token === "string" ? raw.tokens.id_token : null;
  const email =
    (idToken ? extractJwtEmail(idToken) : null) ?? extractJwtEmail(accessToken);

  return { accessToken, accountId, email };
}

export async function redeemClaudeReset(
  grantId: string,
  creds: ClaudeCredentials,
  fetchFn: typeof fetch = fetch,
): Promise<RedeemResetResult> {
  if (!creds.organizationUuid) {
    return {
      ok: false,
      result: "auth_error",
      message: "Claude organization ID not found. Sign in to Claude Code first.",
      cleared: [],
      remainingCount: null,
    };
  }
  if (!CLAUDE_GRANT_ID_RE.test(grantId)) {
    return {
      ok: false,
      result: "error",
      message: "Invalid Claude reset grant ID.",
      cleared: [],
      remainingCount: null,
    };
  }

  try {
    const res = await fetchFn(
      `${CLAUDE_API_BASE}/api/organizations/${encodeURIComponent(creds.organizationUuid)}/reset_rate_limits`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          "anthropic-beta": CLAUDE_OAUTH_BETA,
          "User-Agent": getClaudeCliUserAgent(),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          program: "cedar_ember",
          grant_id: grantId,
          request_id: randomUUID(),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (res.status === 429) {
      return {
        ok: false,
        result: "rate_limited",
        message: "Rate limited by Anthropic. Try again in a moment.",
        cleared: [],
        remainingCount: null,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        result: "auth_error",
        message: "Claude session expired. Sign in to Claude Code and try again.",
        cleared: [],
        remainingCount: null,
      };
    }

    const body = await res.json().catch(() => null);
    const parsed = claudeClaimResponseSchema.safeParse(body);
    if (!res.ok || !parsed.success) {
      const detail =
        body && typeof body === "object" && "error" in body
          ? String(
              (body as { error?: { message?: unknown } }).error?.message ??
                `HTTP ${res.status}`,
            )
          : `Unexpected response (HTTP ${res.status})`;
      return {
        ok: false,
        result: "error",
        message: detail,
        cleared: [],
        remainingCount: null,
      };
    }

    const data = parsed.data;
    const cleared = (data.cleared ?? []).map(mapClaudeClearLabel);
    const remainingCount = data.resets_left ?? null;

    if (data.result === "reset") {
      const clearedText =
        cleared.length > 0 ? `Cleared ${cleared.join(", ")}.` : "Limits reset.";
      return {
        ok: true,
        result: "reset",
        message: clearedText,
        cleared,
        remainingCount,
      };
    }

    const reasonMap: Record<string, string> = {
      already_used: "This reset credit was already used.",
      not_limited: "You are not currently at a limit that can use this reset.",
      cooldown: "Reset is on cooldown. Try again later.",
      ineligible: "Account is not eligible for this reset.",
      unavailable: "This reset is currently unavailable.",
    };

    return {
      ok: false,
      result: data.result,
      message: data.reason || reasonMap[data.result] || `Reset failed (${data.result}).`,
      cleared,
      remainingCount,
    };
  } catch (err) {
    return {
      ok: false,
      result: "error",
      message: err instanceof Error ? err.message : "Failed to contact Anthropic.",
      cleared: [],
      remainingCount: null,
    };
  }
}

export async function redeemCodexReset(
  creditId: string,
  creds: CodexCredentials,
  fetchFn: typeof fetch = fetch,
): Promise<RedeemResetResult> {
  if (!creditId.trim()) {
    return {
      ok: false,
      result: "error",
      message: "Invalid Codex reset credit ID.",
      cleared: [],
      remainingCount: null,
    };
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${creds.accessToken}`,
    "User-Agent": "codex-cli",
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (creds.accountId) {
    headers["ChatGPT-Account-Id"] = creds.accountId;
  }

  try {
    const res = await fetchFn(
      `${CODEX_API_BASE}/wham/rate-limit-reset-credits/consume`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          credit_id: creditId,
          redeem_request_id: randomUUID(),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    const body = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    if (res.status === 429) {
      return {
        ok: false,
        result: "rate_limited",
        message: "Rate limited by Codex. Try again shortly.",
        cleared: [],
        remainingCount: null,
      };
    }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        result: "auth_error",
        message: "Codex session expired. Sign in to Codex and try again.",
        cleared: [],
        remainingCount: null,
      };
    }
    if (!res.ok) {
      let detail = `Codex rejected the reset request (HTTP ${res.status}).`;
      if (typeof body?.detail === "string" && body.detail) {
        detail = body.detail;
      } else if (
        body?.error &&
        typeof body.error === "object" &&
        typeof (body.error as { message?: unknown }).message === "string" &&
        (body.error as { message: string }).message
      ) {
        detail = (body.error as { message: string }).message;
      }
      return {
        ok: false,
        result: "error",
        message: detail,
        cleared: [],
        remainingCount: null,
      };
    }

    const windowsReset = Array.isArray(body?.windows_reset)
      ? body.windows_reset.filter((v): v is string => typeof v === "string")
      : [];

    return {
      ok: true,
      result: "reset",
      message:
        windowsReset.length > 0
          ? `Reset ${windowsReset.join(", ")}.`
          : "Codex rate limits reset.",
      cleared: windowsReset,
      remainingCount: null,
    };
  } catch (err) {
    return {
      ok: false,
      result: "error",
      message: err instanceof Error ? err.message : "Failed to contact Codex.",
      cleared: [],
      remainingCount: null,
    };
  }
}

interface ResetCacheEntry {
  snapshot: ProviderResetsSnapshot;
  loadedAt: number;
  lastAttemptAt: number;
  backoffUntil: number;
}

/**
 * Manages cached, rate-limit-safe retrieval and redemption of provider limit
 * reset credits for Claude Code and Codex.
 */
export class ResetStore {
  private readonly cache = new Map<string, ResetCacheEntry>();
  private readonly inFlight = new Map<string, Promise<ProviderResetsSnapshot>>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly fetchFn: typeof fetch;
  private onSnapshotChanged?: () => void;

  constructor(fetchFn: typeof fetch = fetch, onSnapshotChanged?: () => void) {
    this.fetchFn = fetchFn;
    this.onSnapshotChanged = onSnapshotChanged;
  }

  dispose(): void {
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.retryTimers.clear();
  }

  private scheduleRetry(providerId: string, delayMs: number): void {
    if (this.retryTimers.has(providerId)) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(providerId);
      this.getProviderResets(providerId, false).catch(() => {});
    }, delayMs);
    this.retryTimers.set(providerId, timer);
  }

  private clearRetry(providerId: string): void {
    const existing = this.retryTimers.get(providerId);
    if (existing) {
      clearTimeout(existing);
      this.retryTimers.delete(providerId);
    }
  }

  hydrate(entries: Record<string, ProviderResetsSnapshot>): void {
    for (const [providerId, snapshot] of Object.entries(entries)) {
      if (!this.cache.has(providerId)) {
        this.cache.set(providerId, {
          snapshot,
          loadedAt: 0,
          lastAttemptAt: 0,
          backoffUntil: 0,
        });
      }
    }
  }

  exportSnapshots(): Record<string, ProviderResetsSnapshot> {
    const out: Record<string, ProviderResetsSnapshot> = {};
    for (const [providerId, entry] of this.cache.entries()) {
      out[providerId] = entry.snapshot;
    }
    return out;
  }

  invalidate(providerId?: string): void {
    if (providerId) {
      const existing = this.cache.get(providerId);
      if (existing) {
        existing.loadedAt = 0;
        existing.backoffUntil = 0;
      }
      return;
    }
    for (const entry of this.cache.values()) {
      entry.loadedAt = 0;
    }
  }

  getCached(providerId: string): ProviderResetsSnapshot | null {
    return this.cache.get(providerId)?.snapshot ?? null;
  }

  needsRefresh(providerId: string, nowMs = Date.now()): boolean {
    if (providerId !== "claude-code" && providerId !== "codex") {
      return false;
    }
    if (this.inFlight.has(providerId)) return false;
    const cached = this.cache.get(providerId);
    if (!cached) return true;
    if (nowMs < cached.backoffUntil) return false;
    return nowMs - cached.loadedAt >= RESET_CACHE_TTL_MS;
  }

  async getProviderResets(
    providerId: string,
    force: boolean,
  ): Promise<ProviderResetsSnapshot> {
    if (providerId !== "claude-code" && providerId !== "codex") {
      return { email: null, resets: [] };
    }

    const now = Date.now();
    const cached = this.cache.get(providerId);
    if (cached && now < cached.backoffUntil) {
      const canBypassForForce =
        force &&
        cached.snapshot.resets.length === 0 &&
        now - cached.lastAttemptAt >= FORCE_MIN_RETRY_GAP_MS;
      if (!canBypassForForce) {
        return cached.snapshot;
      }
    }
    // Claude shares `/api/oauth/usage` with BB's built-in provider plugin and
    // hits 429 quickly if polled back-to-back. Keep recently loaded resets on
    // manual refresh unless the cache is empty or older than 2 minutes.
    if (
      providerId === "claude-code" &&
      cached &&
      cached.snapshot.resets.length > 0 &&
      cached.loadedAt > 0
    ) {
      const minAge = force ? CLAUDE_FORCE_MIN_AGE_MS : RESET_CACHE_TTL_MS;
      if (now - cached.loadedAt < minAge) {
        return cached.snapshot;
      }
    } else if (!force && cached && now - cached.loadedAt < RESET_CACHE_TTL_MS) {
      return cached.snapshot;
    }

    const existingFlight = this.inFlight.get(providerId);
    if (existingFlight) {
      return existingFlight;
    }

    const promise = (
      providerId === "claude-code"
        ? this.fetchClaudeResets()
        : this.fetchCodexResets()
    ).finally(() => {
      if (this.inFlight.get(providerId) === promise) {
        this.inFlight.delete(providerId);
      }
    });

    this.inFlight.set(providerId, promise);
    return promise;
  }

  private async fetchClaudeResets(): Promise<ProviderResetsSnapshot> {
    const existing = this.cache.get("claude-code");
    const creds = await readClaudeCredentials();
    if (!creds) {
      const empty = { email: null, resets: [] };
      const now = Date.now();
      this.cache.set("claude-code", {
        snapshot: empty,
        loadedAt: now,
        lastAttemptAt: now,
        backoffUntil: 0,
      });
      return empty;
    }

    const runRequest = () =>
      this.fetchFn(
        `${CLAUDE_API_BASE}/api/oauth/usage?cedar_ember=1&skip_spend=1`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${creds.accessToken}`,
            "anthropic-beta": CLAUDE_OAUTH_BETA,
            "User-Agent": getClaudeCliUserAgent(),
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );

    try {
      let res = await runRequest();

      // Anthropic's `/api/oauth/usage` can briefly 429 when BB's built-in
      // provider-claude-code polls the same endpoint. Retry once briefly if
      // no long Retry-After was sent.
      if (res.status === 429) {
        const retryAfterSec = Number.parseInt(
          res.headers.get("retry-after") ?? "",
          10,
        );
        if (!Number.isFinite(retryAfterSec) || retryAfterSec <= 5) {
          const waitMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? retryAfterSec * 1000
              : 1_500;
          await new Promise((resolve) => setTimeout(resolve, waitMs));
          res = await runRequest();
        }
      }

      if (res.status === 429) {
        const now = Date.now();
        const retryAfterSec = Number.parseInt(
          res.headers.get("retry-after") ?? "",
          10,
        );
        const fallback = existing?.snapshot ?? {
          email: creds.email,
          resets: [],
        };
        const minBackoff =
          fallback.resets.length > 0
            ? RATE_LIMIT_BACKOFF_MS
            : EMPTY_CACHE_BACKOFF_MS;
        const backoffMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.max(retryAfterSec * 1000, minBackoff)
            : minBackoff;
        this.cache.set("claude-code", {
          snapshot: fallback,
          loadedAt: existing?.loadedAt ?? 0,
          lastAttemptAt: now,
          backoffUntil: now + backoffMs,
        });
        if (fallback.resets.length === 0) {
          this.scheduleRetry("claude-code", backoffMs + 1_000);
        }
        return fallback;
      }

      if (!res.ok) {
        return existing?.snapshot ?? { email: creds.email, resets: [] };
      }

      const body = (await res.json().catch(() => null)) as {
        cedar_ember?: unknown;
      } | null;
      const resets = parseClaudeCedarEmber(
        body?.cedar_ember,
        creds.organizationUuid,
      );
      const snapshot: ProviderResetsSnapshot = { email: creds.email, resets };
      const now = Date.now();
      this.clearRetry("claude-code");
      this.cache.set("claude-code", {
        snapshot,
        loadedAt: now,
        lastAttemptAt: now,
        backoffUntil: 0,
      });
      this.onSnapshotChanged?.();
      return snapshot;
    } catch {
      return existing?.snapshot ?? { email: creds.email, resets: [] };
    }
  }

  private async fetchCodexResets(): Promise<ProviderResetsSnapshot> {
    const existing = this.cache.get("codex");
    const creds = readCodexCredentials();
    if (!creds) {
      const empty = { email: null, resets: [] };
      const now = Date.now();
      this.cache.set("codex", {
        snapshot: empty,
        loadedAt: now,
        lastAttemptAt: now,
        backoffUntil: 0,
      });
      return empty;
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${creds.accessToken}`,
      "User-Agent": "codex-cli",
      Accept: "application/json",
    };
    if (creds.accountId) {
      headers["ChatGPT-Account-Id"] = creds.accountId;
    }

    try {
      const [creditsRes, usageRes] = await Promise.all([
        this.fetchFn(`${CODEX_API_BASE}/wham/rate-limit-reset-credits`, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }),
        this.fetchFn(`${CODEX_API_BASE}/wham/usage`, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        }).catch(() => null),
      ]);

      if (creditsRes.status === 429) {
        const now = Date.now();
        const fallback = existing?.snapshot ?? {
          email: creds.email,
          resets: [],
        };
        const backoffMs =
          fallback.resets.length > 0
            ? RATE_LIMIT_BACKOFF_MS
            : EMPTY_CACHE_BACKOFF_MS;
        this.cache.set("codex", {
          snapshot: fallback,
          loadedAt: existing?.loadedAt ?? 0,
          lastAttemptAt: now,
          backoffUntil: now + backoffMs,
        });
        return fallback;
      }

      if (!creditsRes.ok) {
        return existing?.snapshot ?? { email: creds.email, resets: [] };
      }

      const creditsBody = await creditsRes.json().catch(() => null);
      const usageBody =
        usageRes && usageRes.ok ? await usageRes.json().catch(() => null) : null;
      const resets = parseCodexResetCredits(creditsBody, usageBody);
      const snapshot: ProviderResetsSnapshot = { email: creds.email, resets };
      const now = Date.now();
      this.cache.set("codex", {
        snapshot,
        loadedAt: now,
        lastAttemptAt: now,
        backoffUntil: 0,
      });
      this.onSnapshotChanged?.();
      return snapshot;
    } catch {
      return existing?.snapshot ?? { email: creds.email, resets: [] };
    }
  }

  async redeem(
    providerId: string,
    resetId: string,
  ): Promise<RedeemResetResult> {
    // Refresh cached reset list if missing so we resolve the exact target ID.
    let cached = this.getCached(providerId);
    if (!cached) {
      cached = await this.getProviderResets(providerId, false);
    }
    const credit = cached.resets.find((r) => r.id === resetId);
    if (!credit || !credit.canRedeem || !credit.redeemTargetId) {
      return {
        ok: false,
        result: "unavailable",
        message: "This reset credit is no longer available.",
        cleared: [],
        remainingCount: null,
      };
    }

    if (credit.redeemKind === "claude") {
      const creds = await readClaudeCredentials();
      if (!creds) {
        return {
          ok: false,
          result: "auth_error",
          message: "Claude credentials not found. Sign in to Claude Code first.",
          cleared: [],
          remainingCount: null,
        };
      }
      const result = await redeemClaudeReset(
        credit.redeemTargetId,
        creds,
        this.fetchFn,
      );
      this.invalidate("claude-code");
      return result;
    }

    if (credit.redeemKind === "codex") {
      const creds = readCodexCredentials();
      if (!creds) {
        return {
          ok: false,
          result: "auth_error",
          message: "Codex credentials not found. Sign in to Codex first.",
          cleared: [],
          remainingCount: null,
        };
      }
      const result = await redeemCodexReset(
        credit.redeemTargetId,
        creds,
        this.fetchFn,
      );
      this.invalidate("codex");
      return result;
    }

    return {
      ok: false,
      result: "unsupported",
      message: "Direct reset redemption is not supported for this provider.",
      cleared: [],
      remainingCount: null,
    };
  }
}
