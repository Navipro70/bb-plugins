// Pure view model: merges the library, each harness's config and the latest
// status checks into rows the page draws.
import type { Harness } from "../defs";
import type { Provider, Scan, Snapshot, Summary } from "../contract";

export type CellState =
  | "connected"
  | "auth"
  | "failed"
  | "disabled"
  | "unknown"
  | "checking"
  | "missing";

export interface Cell {
  harness: Harness;
  state: CellState;
  message: string;
  summary: Summary | null;
  /** Installed, but started differently from the shared setup. */
  differs: boolean;
  /** Kept in the repository (Claude Code's `.mcp.json`). */
  shared: boolean;
}

export interface Row {
  name: string;
  library: Scan["library"][number] | null;
  cells: Partial<Record<Harness, Cell>>;
  missing: Harness[];
  installedCount: number;
  /** Installed somewhere, but disabled wherever it is installed. */
  disabledEverywhere: boolean;
}

export function activeProviders(
  snapshot: Snapshot | null,
): Array<Provider & { harness: Harness }> {
  return (snapshot?.providers ?? []).filter(
    (p): p is Provider & { harness: Harness } => p.harness !== null,
  );
}

export function buildRows(snapshot: Snapshot | null): Row[] {
  if (!snapshot?.scan) return [];
  const harnesses = activeProviders(snapshot).map((p) => p.harness);
  const library = new Map(snapshot.scan.library.map((l) => [l.name, l]));
  const names = new Set<string>(library.keys());
  for (const read of snapshot.scan.reads)
    for (const entry of read.entries) names.add(entry.name);
  const rows: Row[] = [];
  for (const name of names) {
    const lib = library.get(name) ?? null;
    const cells: Partial<Record<Harness, Cell>> = {};
    const missing: Harness[] = [];
    for (const harness of harnesses) {
      const read = snapshot.scan.reads.find((r) => r.harness === harness);
      const entry = read?.entries.find((e) => e.name === name);
      if (!entry) {
        missing.push(harness);
        cells[harness] = {
          harness,
          state: "missing",
          message: "Not installed",
          summary: null,
          differs: false,
          shared: false,
        };
        continue;
      }
      const check = snapshot.checks[harness];
      const status = check?.statuses[name];
      const checking = snapshot.checking.includes(harness);
      let state: CellState;
      let message: string;
      if (entry.disabled) {
        state = "disabled";
        message = entry.pending
          ? "Not approved yet: Claude Code skips it until you enable it"
          : "Disabled";
      } else if (checking && !status) {
        state = "checking";
        message = "Checking…";
      } else if (status) {
        state = status.state;
        message = status.message;
      } else {
        state = "unknown";
        message = "Not checked yet";
      }
      cells[harness] = {
        harness,
        state,
        message,
        summary: entry.summary,
        shared: !!entry.shared,
        // A wrapper that launches Claude Code's own entry is the same server.
        differs:
          !!lib &&
          !!entry.summary &&
          entry.summary.fingerprint !== lib.summary.fingerprint &&
          entry.summary.mirrorOf !== name &&
          lib.summary.mirrorOf !== name,
      };
    }
    rows.push({
      name,
      library: lib,
      cells,
      missing: lib ? missing : [],
      installedCount: harnesses.length - missing.length,
      disabledEverywhere: harnessesDisabled(snapshot, name),
    });
  }
  return rows.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

/** True when every harness that has the server keeps it disabled. */
export function harnessesDisabled(snapshot: Snapshot, name: string): boolean {
  const entries = (snapshot.scan?.reads ?? []).flatMap((r) =>
    r.entries.filter((e) => e.name === name),
  );
  return entries.length > 0 && entries.every((e) => e.disabled);
}

export interface ProviderGroups {
  working: Row[];
  attention: Row[];
  checking: Row[];
  disabled: Row[];
  missing: Row[];
}

export function groupForProvider(
  rows: Row[],
  harness: Harness,
): ProviderGroups {
  const groups: ProviderGroups = {
    working: [],
    attention: [],
    checking: [],
    disabled: [],
    missing: [],
  };
  for (const row of rows) {
    const cell = row.cells[harness];
    if (!cell) continue;
    if (cell.state === "missing") {
      if (row.library) groups.missing.push(row);
    } else if (cell.state === "connected") groups.working.push(row);
    else if (cell.state === "checking") groups.checking.push(row);
    else if (cell.state === "disabled") groups.disabled.push(row);
    else groups.attention.push(row);
  }
  return groups;
}

export function matches(row: Row, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    row.name.toLowerCase().includes(q) ||
    (row.library?.summary.target.toLowerCase().includes(q) ?? false)
  );
}

/** Ranks unhealthy states first for the per-provider attention list. */
export const STATE_ORDER: Record<CellState, number> = {
  auth: 0,
  failed: 1,
  unknown: 2,
  disabled: 3,
  checking: 4,
  connected: 5,
  missing: 6,
};
