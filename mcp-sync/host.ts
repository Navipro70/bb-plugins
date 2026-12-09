import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./src/contract";
import { LoginJobs } from "./src/auth";
import {
  checkProject,
  HARNESS_LABELS,
  installServer,
  PROJECT_HARNESSES,
  readConfig,
  removeServer,
  setServerEnabled,
} from "./src/config";
import { clean, fingerprint, summarize, type Harness, type McpDef } from "./src/defs";
import { Library } from "./src/library";
import { checkHarnesses } from "./src/status";

const logins = new LoginJobs();
let library: Library | null = null;

function libraryFor(dataDir: string) {
  library ??= new Library(dataDir);
  return library;
}

// Host calls run one at a time per change so two installs never race on a file.
let writes: Promise<unknown> = Promise.resolve();
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = writes.then(work);
  writes = next.catch(() => {});
  return next;
}

async function libraryDef(lib: Library, name: string) {
  const entry = (await lib.read()).entries[name];
  if (!entry) throw new Error(`${name} is not in the MCP library. Refresh.`);
  return entry.def;
}

const projectHarnesses = (harnesses: Harness[]) =>
  harnesses.filter((h) => PROJECT_HARNESSES.includes(h));

/**
 * A project's own definition of a server: the first provider's copy in
 * Claude Code, Codex, Gemini CLI, Cursor order.
 */
async function projectDefs(project: string) {
  const reads = await Promise.all(
    PROJECT_HARNESSES.map((h) => readConfig(h, process.env, project)),
  );
  const defs = new Map<string, { def: McpDef; origin: Harness }>();
  for (const read of reads)
    for (const entry of read.entries)
      if (entry.def && !defs.has(entry.name))
        defs.set(entry.name, { def: entry.def, origin: read.harness });
  return defs;
}

/** What to install into a project: its own copy, else the shared library's. */
async function defForProject(lib: Library, project: string, name: string) {
  return (await projectDefs(project)).get(name)?.def ?? libraryDef(lib, name);
}

const checked = (project: string | undefined) =>
  project ? checkProject(project) : Promise.resolve(undefined);

export default experimental_defineHostEntry({
  contract: hostContract,
  dispose: () => logins.dispose(),
  handlers: {
    scan: async ({ harnesses, project }, context) => {
      const lib = libraryFor(context.experimental_paths.dataDir);
      const root = await checked(project);
      const reads = await Promise.all(
        (root ? projectHarnesses(harnesses) : harnesses).map((harness) =>
          readConfig(harness, process.env, root),
        ),
      );
      // A project's servers stay out of the shared library; its own first
      // copy of each server stands in for it.
      const library = root
        ? [...(await projectDefs(root))].map(([name, { def, origin }]) => ({
            name,
            def,
            origin,
            updatedAt: "",
          }))
        : Object.values((await lib.capture(reads)).entries);
      return {
        scannedAt: new Date().toISOString(),
        reads: reads.map((read) => ({
          harness: read.harness,
          path: read.path,
          status: read.status,
          issue: read.issue,
          entries: read.entries.map((entry) => ({
            name: entry.name,
            summary: entry.def ? summarize(entry.def) : null,
            disabled: entry.disabled,
            ...(entry.shared ? { shared: true } : {}),
            ...(entry.pending ? { pending: true } : {}),
          })),
        })),
        library: library
          .map((entry) => ({
            name: entry.name,
            origin: entry.origin,
            summary: summarize(entry.def),
            updatedAt: entry.updatedAt,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
    check: async ({ harnesses, project }, context) => {
      const root = await checked(project);
      const reads = await Promise.all(
        (root ? projectHarnesses(harnesses) : harnesses).map((harness) =>
          readConfig(harness, process.env, root),
        ),
      );
      return checkHarnesses(
        reads.map((read) => ({ harness: read.harness, entries: read.entries })),
        context.signal,
        root,
      );
    },
    install: ({ harness, name, project, def, shared }, context) =>
      serial(async () => {
        const lib = libraryFor(context.experimental_paths.dataDir);
        const root = await checked(project);
        const source = def
          ? clean(def as McpDef)
          : root
            ? await defForProject(lib, root, name)
            : await libraryDef(lib, name);
        await installServer(harness, name, source, process.env, root, shared);
        return null;
      }),
    remove: ({ harness, name, project }) =>
      serial(async () => {
        await removeServer(harness, name, process.env, await checked(project));
        return null;
      }),
    replace: ({ harness, name, project }, context) =>
      serial(async () => {
        const lib = libraryFor(context.experimental_paths.dataDir);
        const root = await checked(project);
        const def = root
          ? await defForProject(lib, root, name)
          : await libraryDef(lib, name);
        const shared = root
          ? (await readConfig(harness, process.env, root)).entries.find(
              (e) => e.name === name,
            )?.shared
          : false;
        await removeServer(harness, name, process.env, root);
        await installServer(harness, name, def, process.env, root, shared);
        return null;
      }),
    adopt: ({ harness, name }, context) =>
      serial(async () => {
        const lib = libraryFor(context.experimental_paths.dataDir);
        const read = await readConfig(harness);
        const entry = read.entries.find((e) => e.name === name);
        if (!entry?.def)
          throw new Error(
            `${name} is not installed in ${HARNESS_LABELS[harness as Harness]}.`,
          );
        await lib.update((file) => {
          file.entries[name] = {
            name,
            def: entry.def!,
            origin: harness,
            updatedAt: new Date().toISOString(),
          };
        });
        return null;
      }),
    forget: ({ name }, context) =>
      serial(async () => {
        await libraryFor(context.experimental_paths.dataDir).update((file) => {
          delete file.entries[name];
        });
        return null;
      }),
    setEnabled: ({ harness, name, enabled, project }) =>
      serial(async () => {
        await setServerEnabled(
          harness,
          name,
          enabled,
          process.env,
          await checked(project),
        );
        return null;
      }),
    counts: async ({ paths, harnesses }) => {
      const out: Record<string, number> = {};
      for (const path of paths) {
        const root = await checkProject(path).catch(() => null);
        if (!root) continue;
        const reads = await Promise.all(
          projectHarnesses(harnesses).map((h) => readConfig(h, process.env, root)),
        );
        out[path] = new Set(reads.flatMap((r) => r.entries.map((e) => e.name))).size;
      }
      return out;
    },
    define: ({ name, def, origin, replace }, context) =>
      serial(async () => {
        const next = clean(def as McpDef);
        return libraryFor(context.experimental_paths.dataDir).update((file) => {
          const current = file.entries[name];
          if (current && fingerprint(current.def) === fingerprint(next))
            return { changed: false };
          if (current && !replace)
            throw new Error(
              `${name} is already in the library with a different setup. Add it again with replace on, or pick another name.`,
            );
          file.entries[name] = {
            name,
            def: next,
            origin,
            updatedAt: new Date().toISOString(),
          };
          return { changed: true };
        });
      }),
    login: async ({ harness, name, project }) =>
      logins.start(harness, name, await checked(project)),
    poll: async ({ taskId }) => logins.poll(taskId),
    cancel: async ({ taskId }) => logins.stop(taskId),
  },
});
