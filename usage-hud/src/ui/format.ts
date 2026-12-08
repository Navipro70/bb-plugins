import type { UsageWindow } from "../contract";

export type UsageTone = "normal" | "warning" | "critical";

export function getTone(usedPercent: number): UsageTone {
  if (usedPercent >= 95) return "critical";
  if (usedPercent >= 80) return "warning";
  return "normal";
}

export function barToneClass(usedPercent: number): string {
  const tone = getTone(usedPercent);
  if (tone === "critical") return "bg-destructive";
  if (tone === "warning") return "bg-amber-500";
  return "bg-primary";
}

export function textToneClass(usedPercent: number): string {
  const tone = getTone(usedPercent);
  if (tone === "critical") return "text-destructive";
  if (tone === "warning") return "text-amber-500";
  return "text-foreground";
}

export function strokeToneClass(usedPercent: number): string {
  const tone = getTone(usedPercent);
  if (tone === "critical") return "stroke-destructive";
  if (tone === "warning") return "stroke-amber-500";
  return "stroke-primary";
}

export function filterActiveWindows(
  windows: UsageWindow[],
  nowMs = Date.now(),
): UsageWindow[] {
  return windows.filter(
    (w) => w.resetsAt === null || Date.parse(w.resetsAt) > nowMs,
  );
}

/**
 * Compact countdown for tight surfaces (`21m`, `3h 53m`, `6d 19h`).
 */
export function formatShortCountdown(
  resetsAt: string | null,
  nowMs = Date.now(),
): string | null {
  if (!resetsAt) return null;
  const target = Date.parse(resetsAt);
  if (!Number.isFinite(target)) return null;
  const diff = target - nowMs;
  if (diff <= 0) return "now";
  const totalMinutes = Math.max(1, Math.round(diff / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const totalHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (totalHours < 24) {
    return mins > 0 ? `${totalHours}h ${mins}m` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

/**
 * Human-readable reset sentence for popovers and settings.
 */
export function formatLongCountdown(
  resetsAt: string | null,
  nowMs = Date.now(),
): string | null {
  if (!resetsAt) return null;
  const target = new Date(resetsAt);
  const ms = target.getTime();
  if (Number.isNaN(ms)) return null;
  const diff = ms - nowMs;
  if (diff <= 0) return "Resetting now";
  const mins = Math.round(diff / 60_000);
  if (mins < 60) return `Resets in ${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const rem = mins % 60;
    return rem > 0 ? `Resets in ${hours} hr ${rem} min` : `Resets in ${hours} hr`;
  }
  const withinWeek = diff < 7 * 24 * 60 * 60_000;
  return `Resets ${target.toLocaleString(undefined, {
    weekday: withinWeek ? "short" : undefined,
    month: withinWeek ? undefined : "short",
    day: withinWeek ? undefined : "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

/**
 * Compact window label matching BB's sidebar usage card (`5h`, `7d`, `5h · Gemini`).
 */
export function formatCompactWindowLabel(w: UsageWindow): string {
  const prefix =
    w.kind === "five-hour"
      ? "5h"
      : w.kind === "weekly"
        ? "7d"
        : w.kind === "daily"
          ? "1d"
          : null;
  if (prefix) {
    if (w.model) {
      const compactModel = w.model.replace(/\s*&\s*/g, "/");
      const m = compactModel.charAt(0).toUpperCase() + compactModel.slice(1);
      return `${prefix} · ${m}`;
    }
    return prefix;
  }
  return w.label;
}

export function formatShortPillPrefix(w: UsageWindow): string {
  if (w.kind === "five-hour") return "5h";
  if (w.kind === "weekly") return "7d";
  if (w.kind === "daily") return "1d";
  return "";
}

export function formatPercent(usedPercent: number): string {
  return `${Math.max(0, Math.round(usedPercent))}%`;
}

const EXPIRING_SOON_MS = 72 * 60 * 60_000;

export function isExpiringSoon(
  expiresAt: string | null,
  nowMs = Date.now(),
): boolean {
  if (!expiresAt) return false;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return false;
  const diff = target - nowMs;
  return diff > 0 && diff <= EXPIRING_SOON_MS;
}

/**
 * Compact expiration date for sidebar reset rows (`Dec 10`, `Mar 9`).
 */
export function formatResetExpiry(expiresAt: string | null): string | null {
  if (!expiresAt) return null;
  const target = new Date(expiresAt);
  if (Number.isNaN(target.getTime())) return null;
  return target.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/**
 * Full expiration date for confirmation dialogs and tooltips (`Dec 10, 2026`).
 */
export function formatResetExpiryLong(expiresAt: string | null): string | null {
  if (!expiresAt) return null;
  const target = new Date(expiresAt);
  if (Number.isNaN(target.getTime())) return null;
  return target.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
