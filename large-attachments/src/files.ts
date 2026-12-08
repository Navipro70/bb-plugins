/** BB's per-file upload limit (36700160 bytes), checked in the client before it uploads. */
export const ATTACHMENT_LIMIT_BYTES = 35 * 1024 * 1024;

export interface SizedFile {
  readonly name: string;
  readonly size: number;
}

/** Files BB uploads itself, and files over its limit that this plugin saves instead. */
export function splitBySize<T extends SizedFile>(
  files: readonly T[],
  limit = ATTACHMENT_LIMIT_BYTES,
): { small: T[]; large: T[] } {
  const small: T[] = [];
  const large: T[] = [];
  for (const file of files) (file.size > limit ? large : small).push(file);
  return { small, large };
}

/** "47.6 MB", "1.2 GB": rounded up to one decimal, like BB's own limit message. */
export function formatSize(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1024) return `${Math.ceil(megabytes * 10) / 10} MB`;
  return `${Math.ceil((megabytes / 1024) * 10) / 10} GB`;
}

const UNSAFE_NAME = /[\u0000-\u001f\u007f/\\:]/gu;

/** A file name that stays one path segment; never empty, never "." or "..". */
export function safeFileName(name: string): string {
  const cleaned = name.replace(UNSAFE_NAME, "_").trim().slice(0, 200);
  if (cleaned === "" || /^\.+$/u.test(cleaned)) return "attachment";
  return cleaned;
}

/** yyyy-mm-dd in local time: one folder per day keeps cleanup cheap. */
export function dayFolder(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Day folders older than `keepDays`, by name, relative to `now`. */
export function expiredDayFolders(
  names: readonly string[],
  now: Date,
  keepDays: number,
): string[] {
  const cutoff = new Date(now);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - keepDays);
  const cutoffName = dayFolder(cutoff);
  return names.filter(
    (name) => /^\d{4}-\d{2}-\d{2}$/u.test(name) && name < cutoffName,
  );
}
