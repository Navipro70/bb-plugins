import {
  experimental_getHostPathDirname as getHostPathDirname,
  experimental_joinHostPath as joinHostPath,
} from "@get-bb/plugin-sdk";

export interface ResolvedFileTarget {
  path: string;
  rootPath: string;
  hostId: string | null;
}

export function isAbsoluteHostPath(filePath: string): boolean {
  return (
    filePath.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(filePath) ||
    filePath.startsWith("\\\\")
  );
}

export function hostFileTarget(
  filePath: string,
  hostId: string | null,
): ResolvedFileTarget | null {
  const rootPath = getHostPathDirname(filePath);
  if (rootPath === null) return null;
  return { path: filePath, rootPath, hostId };
}

export function workspaceFileTarget(
  rootPath: string,
  relativePath: string,
  hostId: string | null,
): ResolvedFileTarget | null {
  const fullPath = joinHostPath({ rootPath, relativePath });
  if (fullPath === null) return null;
  return { path: fullPath, rootPath, hostId };
}

export function dedupeTargets(
  targets: readonly (ResolvedFileTarget | null)[],
): ResolvedFileTarget[] {
  const seen = new Set<string>();
  const unique: ResolvedFileTarget[] = [];
  for (const target of targets) {
    if (target === null) continue;
    const key = `${target.hostId ?? ""}::${target.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(target);
  }
  return unique;
}
