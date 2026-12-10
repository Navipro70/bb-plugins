// Pure display formatters for Background Tray UI.

export function formatElapsed(startedAt: number | null, now: number): string {
  if (startedAt === null) return "";
  const totalSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

export function formatQuiet(ms: number | null): string {
  if (ms === null) return "";
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

export function formatTokens(tokens: number | null): string {
  if (tokens === null) return "";
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return millions >= 10 ? `${Math.round(millions)}M` : `${millions.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const DEFAULT_MAX_HEIGHT_PERCENT = 50;
export const MIN_MAX_HEIGHT_PERCENT = 20;
export const MAX_MAX_HEIGHT_PERCENT = 80;

export function clampMaxHeightPercent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_MAX_HEIGHT_PERCENT;
  }
  return Math.min(MAX_MAX_HEIGHT_PERCENT, Math.max(MIN_MAX_HEIGHT_PERCENT, Math.round(value)));
}

export function formatHeaderTitle(agentCount: number, commandCount: number): string {
  if (agentCount > 0 && commandCount > 0) {
    const a = `${agentCount} ${agentCount === 1 ? "agent" : "agents"}`;
    const c = `${commandCount} ${commandCount === 1 ? "command" : "commands"}`;
    return `Running ${a} · ${c}`;
  }
  if (agentCount > 0) {
    return `Running ${agentCount} background ${agentCount === 1 ? "agent" : "agents"}`;
  }
  return `Running ${commandCount} background ${commandCount === 1 ? "command" : "commands"}`;
}
