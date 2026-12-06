// The shared MCP library: one definition per server name, kept on the host
// in the plugin's data directory (mode 0600: definitions carry credentials).
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clean, mirrorOf, record, type Harness, type McpDef } from "./defs";
import type { ConfigRead } from "./config";

export interface LibraryEntry {
  name: string;
  def: McpDef;
  origin: Harness;
  updatedAt: string;
}

export interface LibraryFile {
  version: 1;
  entries: Record<string, LibraryEntry>;
}

const empty = (): LibraryFile => ({ version: 1, entries: {} });

export class Library {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly dir: string) {}

  private get path() {
    return join(this.dir, "library.json");
  }

  async read(): Promise<LibraryFile> {
    try {
      const parsed = JSON.parse(await readFile(this.path, "utf8")) as unknown;
      const entries = record(record(parsed)?.entries);
      if (!entries) return empty();
      const out = empty();
      for (const [name, raw] of Object.entries(entries)) {
        const entry = record(raw);
        const def = record(entry?.def) as McpDef | null;
        if (entry && def && typeof entry.origin === "string")
          out.entries[name] = {
            name,
            def: clean(def),
            origin: entry.origin as Harness,
            updatedAt: String(entry.updatedAt ?? ""),
          };
      }
      return out;
    } catch {
      return empty();
    }
  }

  private async write(file: LibraryFile) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(file, null, 2) + "\n", { mode: 0o600 });
    await rename(tmp, this.path);
  }

  /** Runs read-modify-write steps one at a time. */
  update<T>(change: (file: LibraryFile) => T | Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const file = await this.read();
      const result = await change(file);
      await this.write(file);
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  /**
   * Adds every server found in a harness, and refreshes an entry from its
   * origin harness while that harness still has it. A server removed from
   * one harness stays in the library, so it can be installed again.
   */
  capture(reads: ConfigRead[]): Promise<LibraryFile> {
    return this.update((file) => {
      const now = new Date().toISOString();
      const loaded = reads.filter((read) => read.status === "loaded");
      // A Codex wrapper that only mirrors Claude Code's entry is not a
      // definition of its own: real definitions win, wrappers fill gaps.
      for (const mirrors of [false, true])
        for (const read of loaded)
          for (const entry of read.entries) {
            if (!entry.def) continue;
            if ((mirrorOf(entry.def) === entry.name) !== mirrors) continue;
            const current = file.entries[entry.name];
            const currentIsMirror =
              !!current && mirrorOf(current.def) === entry.name;
            if (!current || (currentIsMirror && !mirrors))
              file.entries[entry.name] = {
                name: entry.name,
                def: entry.def,
                origin: read.harness,
                updatedAt: now,
              };
            else if (
              !(mirrors && !currentIsMirror) &&
              current.origin === read.harness &&
              JSON.stringify(current.def) !== JSON.stringify(entry.def)
            )
              file.entries[entry.name] = {
                ...current,
                def: entry.def,
                updatedAt: now,
              };
          }
      return file;
    });
  }
}
