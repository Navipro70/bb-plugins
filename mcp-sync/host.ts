import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./src/contract";
import { LoginJobs } from "./src/auth";
import {
  HARNESS_LABELS,
  installServer,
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

export default experimental_defineHostEntry({
  contract: hostContract,
  dispose: () => logins.dispose(),
  handlers: {
    scan: async ({ harnesses }, context) => {
      const lib = libraryFor(context.experimental_paths.dataDir);
      const reads = await Promise.all(
        harnesses.map((harness) => readConfig(harness)),
      );
      const file = await lib.capture(reads);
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
          })),
        })),
        library: Object.values(file.entries)
          .map((entry) => ({
            name: entry.name,
            origin: entry.origin,
            summary: summarize(entry.def),
            updatedAt: entry.updatedAt,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
    check: async ({ harnesses }, context) => {
      const reads = await Promise.all(
        harnesses.map((harness) => readConfig(harness)),
      );
      return checkHarnesses(
        reads.map((read) => ({ harness: read.harness, entries: read.entries })),
        context.signal,
      );
    },
    install: ({ harness, name }, context) =>
      serial(async () => {
        const lib = libraryFor(context.experimental_paths.dataDir);
        await installServer(harness, name, await libraryDef(lib, name));
        return null;
      }),
    remove: ({ harness, name }) =>
      serial(async () => {
        await removeServer(harness, name);
        return null;
      }),
    replace: ({ harness, name }, context) =>
      serial(async () => {
        const lib = libraryFor(context.experimental_paths.dataDir);
        const def = await libraryDef(lib, name);
        await removeServer(harness, name);
        await installServer(harness, name, def);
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
    setEnabled: ({ harness, name, enabled }) =>
      serial(async () => {
        await setServerEnabled(harness, name, enabled);
        return null;
      }),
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
    login: async ({ harness, name }) => logins.start(harness, name),
    poll: async ({ taskId }) => logins.poll(taskId),
    cancel: async ({ taskId }) => logins.stop(taskId),
  },
});
