import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { formatOutputSchema, hostContract } from "./contract.js";
import {
  dedupeTargets,
  hostFileTarget,
  isAbsoluteHostPath,
  workspaceFileTarget,
  type ResolvedFileTarget,
} from "./lib/targets.js";

export const MAX_EDITABLE_BYTES = 8 * 1024 * 1024;

const targetSchema = z
  .object({
    path: z.string().min(1),
    rootPath: z.string().min(1),
    hostId: z.string().nullable(),
  })
  .strict();

const openerSourceSchema = z
  .object({
    kind: z.enum(["workspace", "host", "thread-storage"]),
    threadId: z.string().nullable(),
    environmentId: z.string().nullable(),
    projectId: z.string().nullable(),
    experimental_hostId: z.string().optional(),
  })
  .strict();

const textFileSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    content: z.string(),
    sha256: z.string(),
  }),
  z.object({
    kind: z.literal("unsupported"),
    reason: z.string(),
  }),
]);

export const rpcContract = defineRpcContract({
  /** sourceCodeRenderer: find the live file behind previewed content. */
  probe: {
    input: z
      .object({
        path: z.string().min(1),
        threadId: z.string().nullable(),
        projectId: z.string().nullable(),
        contentSha256: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict(),
    output: z.discriminatedUnion("editable", [
      z.object({
        editable: z.literal(true),
        target: targetSchema,
        sha256: z.string(),
      }),
      z.object({
        editable: z.literal(false),
      }),
    ]),
  },
  /** fileOpener: resolve a panel tab's file and read it. */
  open: {
    input: z.object({ path: z.string().min(1), source: openerSourceSchema }).strict(),
    output: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("text"),
        target: targetSchema,
        content: z.string(),
        sha256: z.string(),
      }),
      z.object({
        kind: z.literal("unsupported"),
        reason: z.string(),
      }),
    ]),
  },
  read: {
    input: z.object({ target: targetSchema }).strict(),
    output: textFileSchema,
  },
  /** The file's current hash, to notice edits made outside the editor. */
  sha: {
    input: z.object({ target: targetSchema }).strict(),
    output: z.object({ sha256: z.string().nullable() }),
  },
  write: {
    input: z
      .object({
        target: targetSchema,
        content: z.string(),
        expectedSha256: z.string().nullable(),
      })
      .strict(),
    output: z.discriminatedUnion("outcome", [
      z.object({
        outcome: z.literal("written"),
        sha256: z.string(),
      }),
      z.object({
        outcome: z.literal("conflict"),
        currentSha256: z.string().nullable(),
      }),
    ]),
  },
  /** Run the project's formatters/linters over the buffer, on the file's host. */
  format: {
    input: z.object({ target: targetSchema, content: z.string() }).strict(),
    output: z.discriminatedUnion("status", [
      formatOutputSchema.extend({ status: z.literal("formatted") }),
      z.object({ status: z.literal("disabled") }),
      z.object({ status: z.literal("failed"), reason: z.string() }),
    ]),
  },
});

function toSdkTarget(target: ResolvedFileTarget) {
  return {
    path: target.path,
    rootPath: target.rootPath,
    ...(target.hostId !== null ? { hostId: target.hostId } : {}),
  };
}

async function resolveCandidates(
  bb: BbPluginApi,
  filePath: string,
  threadId: string | null,
  projectId: string | null,
): Promise<ResolvedFileTarget[]> {
  const candidates: (ResolvedFileTarget | null)[] = [];

  let threadHostId: string | null = null;
  let threadWorkspacePath: string | null = null;
  let resolvedProjectId = projectId;

  if (threadId !== null) {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      if (resolvedProjectId === null && thread.projectId) {
        resolvedProjectId = thread.projectId;
      }
      if (thread.environmentId) {
        try {
          const env = await bb.sdk.environments.get({
            environmentId: thread.environmentId,
          });
          threadHostId = env.hostId ?? null;
          threadWorkspacePath = env.path ?? null;
        } catch {
          // Environment may be unavailable; continue with remaining candidates.
        }
      }
    } catch {
      // Thread lookup failed; continue with remaining candidates.
    }
  }

  if (isAbsoluteHostPath(filePath)) {
    if (threadHostId !== null) {
      candidates.push(hostFileTarget(filePath, threadHostId));
    }
    candidates.push(hostFileTarget(filePath, null));
    return dedupeTargets(candidates);
  }

  if (threadWorkspacePath !== null) {
    candidates.push(
      workspaceFileTarget(threadWorkspacePath, filePath, threadHostId),
    );
  }

  if (threadId !== null) {
    try {
      const storage = await bb.sdk.threads.storageLocation({ threadId });
      if (storage.storageRootPath) {
        candidates.push(
          workspaceFileTarget(
            storage.storageRootPath,
            filePath,
            storage.hostId ?? null,
          ),
        );
      }
    } catch {
      // Thread storage unavailable.
    }
  }

  if (resolvedProjectId !== null) {
    try {
      const project = await bb.sdk.projects.get({
        projectId: resolvedProjectId,
      });
      const checkout =
        project.sources.find((source) => source.isDefault) ??
        project.sources[0];
      if (checkout?.path) {
        candidates.push(
          workspaceFileTarget(checkout.path, filePath, checkout.hostId ?? null),
        );
      }
    } catch {
      // Project lookup failed.
    }
  }

  return dedupeTargets(candidates);
}

/** A panel tab's file, resolved the way BB's own Monaco opener does it. */
export async function resolveOpenerTarget(
  bb: BbPluginApi,
  source: z.infer<typeof openerSourceSchema>,
  filePath: string,
): Promise<ResolvedFileTarget> {
  const fail = (message: string): never => {
    throw new Error(message);
  };
  if (source.kind === "thread-storage") {
    if (source.threadId === null) fail("This thread-storage file has no thread");
    const { hostId, storageRootPath } = await bb.sdk.threads.storageLocation({
      threadId: source.threadId!,
    });
    return (
      workspaceFileTarget(storageRootPath, filePath, hostId ?? null) ??
      fail("Thread-storage paths must stay inside thread storage")
    );
  }
  if (source.kind === "host") {
    let hostId = source.experimental_hostId ?? null;
    if (hostId === null && source.environmentId !== null) {
      const environment = await bb.sdk.environments.get({
        environmentId: source.environmentId,
      });
      hostId = environment.hostId ?? null;
    }
    return hostFileTarget(filePath, hostId) ?? fail("Host file paths must be absolute");
  }
  if (source.environmentId !== null) {
    const environment = await bb.sdk.environments.get({
      environmentId: source.environmentId,
    });
    if (!environment.path) fail("This environment has no workspace path");
    return (
      workspaceFileTarget(environment.path!, filePath, environment.hostId ?? null) ??
      fail("Workspace paths must stay inside the workspace")
    );
  }
  if (source.projectId === null) fail("This file has no environment or project");
  const project = await bb.sdk.projects.get({ projectId: source.projectId! });
  const checkout =
    source.experimental_hostId === undefined
      ? (project.sources.find((entry) => entry.isDefault) ?? project.sources[0])
      : project.sources.find((entry) => entry.hostId === source.experimental_hostId);
  if (!checkout?.path) fail("This project has no matching source checkout");
  return (
    workspaceFileTarget(checkout!.path, filePath, checkout!.hostId ?? null) ??
    fail("Workspace paths must stay inside the workspace")
  );
}

async function readText(
  bb: BbPluginApi,
  target: ResolvedFileTarget,
): Promise<z.infer<typeof textFileSchema>> {
  const file = await bb.sdk.files.read(toSdkTarget(target));
  if (file.contentEncoding !== "utf8") {
    return { kind: "unsupported", reason: "This file is not UTF-8 text." };
  }
  if (file.sizeBytes > MAX_EDITABLE_BYTES) {
    return {
      kind: "unsupported",
      reason: `This file is too large to edit (${Math.round(file.sizeBytes / 1024 / 1024)} MB).`,
    };
  }
  return { kind: "text", content: file.content, sha256: file.sha256 };
}

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    formatOnSave: {
      type: "boolean",
      label: "Format on save",
      description:
        "On Cmd/Ctrl+S, run the formatter the project already uses (biome, dprint or prettier for JS/TS/CSS/JSON/Markdown/YAML; ruff or black for Python; gofmt, rustfmt, swiftformat, shfmt, stylua, clang-format, terraform fmt) before writing. Files no formatter covers follow .editorconfig whitespace rules.",
      default: true,
    },
    lintOnSave: {
      type: "boolean",
      label: "Apply linter fixes on save",
      description:
        "Also run the project's linter autofix (ESLint, Biome check, ruff check) on save and show the problems it leaves in the editor gutter.",
      default: true,
    },
  });

  const host = bb.hosts.experimental_client({ contract: hostContract });

  let primaryHostId: string | null = null;
  async function hostIdFor(target: ResolvedFileTarget): Promise<string> {
    if (target.hostId !== null) return target.hostId;
    if (primaryHostId === null) {
      const config = await bb.sdk.system.config();
      primaryHostId = config.primaryHostId ?? null;
    }
    if (primaryHostId === null) throw new Error("BB has no primary host to run formatters on");
    return primaryHostId;
  }

  bb.rpc.register(rpcContract, {
    async probe({ path: filePath, threadId, projectId, contentSha256 }) {
      const candidates = await resolveCandidates(
        bb,
        filePath,
        threadId,
        projectId,
      );

      for (const candidate of candidates) {
        try {
          const file = await bb.sdk.files.read(toSdkTarget(candidate));
          if (file.contentEncoding !== "utf8") continue;
          if (file.sizeBytes > MAX_EDITABLE_BYTES) continue;
          if (file.sha256 !== contentSha256) continue;
          return {
            editable: true as const,
            target: candidate,
            sha256: file.sha256,
          };
        } catch {
          // Candidate does not exist or is unreadable; try the next one.
        }
      }

      return { editable: false as const };
    },

    async open({ path: filePath, source }) {
      const target = await resolveOpenerTarget(bb, source, filePath);
      const file = await readText(bb, target);
      return file.kind === "text" ? { ...file, target } : file;
    },

    read: ({ target }) => readText(bb, target),

    async sha({ target }) {
      try {
        const file = await bb.sdk.files.read(toSdkTarget(target));
        return { sha256: file.sha256 };
      } catch {
        return { sha256: null };
      }
    },

    async write({ target, content, expectedSha256 }) {
      const result = await bb.sdk.files.write({
        ...toSdkTarget(target),
        content,
        contentEncoding: "utf8",
        expectedSha256,
      });
      return result.outcome === "written"
        ? { outcome: "written" as const, sha256: result.sha256 }
        : {
            outcome: "conflict" as const,
            currentSha256: result.currentSha256,
          };
    },

    async format({ target, content }) {
      const { formatOnSave, lintOnSave } = await settings.get();
      if (!formatOnSave && !lintOnSave) return { status: "disabled" as const };
      try {
        const hostId = await hostIdFor(target);
        const result = await host.call(
          "format",
          {
            path: target.path,
            content,
            format: Boolean(formatOnSave),
            lint: Boolean(lintOnSave),
          },
          { hostId, timeoutMs: 45_000 },
        );
        if (result.applied.length > 0 || result.warnings.length > 0) {
          bb.log.info(
            `format ${target.path}: ${result.applied.join(", ") || "no tools"}${result.warnings.length ? ` (warnings: ${result.warnings.join("; ")})` : ""}`,
          );
        }
        return { status: "formatted" as const, ...result };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        bb.log.warn(`format ${target.path} failed: ${reason}`);
        return { status: "failed" as const, reason };
      }
    },
  });
}
