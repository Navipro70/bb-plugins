// Large Attachments — backend entry.
//
// BB's composer refuses files over 35 MB before it uploads them. The content
// script in app.tsx sends such files here instead; this route streams each
// one to a folder on the BB machine and answers its absolute path, which the
// composer attaches as a local file: the agent gets the path, not the bytes.
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { dayFolder, expiredDayFolders, formatSize, safeFileName } from "./src/files";

const KEEP_DAYS = 30;

function bbDataDir(): string {
  return process.env.BB_DATA_DIR ?? join(homedir(), ".bb");
}

function localHostId(): string | undefined {
  const file = join(bbDataDir(), "host-id");
  if (!existsSync(file)) return undefined;
  const id = readFileSync(file, "utf8").trim();
  return id === "" ? undefined : id;
}

function errorJson(status: number, message: string): Response {
  return Response.json({ code: "invalid_request", message }, { status });
}

async function folderStats(root: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && !entry.name.endsWith(".part")) {
        files += 1;
        bytes += (await stat(path)).size;
      }
    }
  };
  await walk(root);
  return { files, bytes };
}

export default function plugin(bb: BbPluginApi) {
  const root = join(bbDataDir(), "plugin-data", "large-attachments", "files");
  const hostId = localHostId();

  async function cleanup(): Promise<number> {
    let names: string[];
    try {
      names = await readdir(root);
    } catch {
      return 0;
    }
    const expired = expiredDayFolders(names, new Date(), KEEP_DAYS);
    for (const name of expired) {
      await rm(join(root, name), { recursive: true, force: true });
    }
    if (expired.length > 0) {
      bb.log.info(`removed ${expired.length} day folder(s) older than ${KEEP_DAYS} days`);
    }
    return expired.length;
  }

  bb.background.schedule("cleanup", "17 */6 * * *", async () => {
    await cleanup();
  });

  bb.http.route("POST", "/files", async (context) => {
    const rawName = context.req.query("name");
    if (!rawName) return errorJson(400, "The file name is missing");
    const name = safeFileName(rawName);
    const mimeType = context.req.query("type") || undefined;
    const body = context.req.raw.body;
    if (!body) return errorJson(400, `${name} arrived empty`);

    const dir = join(root, dayFolder(new Date()), randomUUID().slice(0, 8));
    await mkdir(dir, { recursive: true });
    const path = join(dir, name);
    const partial = `${path}.part`;
    let sizeBytes = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.byteLength;
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(body as WebReadableStream<Uint8Array>),
        counter,
        createWriteStream(partial),
      );
      await rename(partial, path);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      bb.log.warn(`could not save ${name}: ${String(error)}`);
      return errorJson(500, `Could not save ${name}: ${String(error)}`);
    }
    if (sizeBytes === 0) {
      await rm(dir, { recursive: true, force: true });
      return errorJson(400, `${name} arrived empty`);
    }
    bb.log.info(`saved ${name} (${formatSize(sizeBytes)}) to ${path}`);
    return Response.json({ path, name, sizeBytes, mimeType, hostId });
  });

  bb.cli.register({
    name: "large-attachments",
    summary: "Show where large attachments are saved, or remove old ones",
    commands: [
      {
        name: "status",
        summary: "The folder, how many files it holds and their size",
        usage: "bb large-attachments status [--json]",
      },
      {
        name: "clean",
        summary: `Remove day folders older than ${KEEP_DAYS} days now`,
        usage: "bb large-attachments clean",
      },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const [command = "status"] = argv.filter((arg) => arg !== "--json");
      if (command === "clean") {
        const removed = await cleanup();
        return { exitCode: 0, stdout: `Removed ${removed} day folder(s).` };
      }
      if (command !== "status") {
        return {
          exitCode: command === "help" || command === "--help" ? 0 : 1,
          stdout: "Usage: bb large-attachments status [--json] | clean",
        };
      }
      const stats = await folderStats(root);
      if (json) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ folder: root, keepDays: KEEP_DAYS, hostId: hostId ?? null, ...stats }),
        };
      }
      return {
        exitCode: 0,
        stdout: [
          `Folder:  ${root}`,
          `Files:   ${stats.files} (${formatSize(stats.bytes)})`,
          `Kept:    ${KEEP_DAYS} days`,
        ].join("\n"),
      };
    },
  });
}
