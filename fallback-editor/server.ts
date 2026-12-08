import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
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

export const rpcContract = defineRpcContract({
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
  read: {
    input: z.object({ target: targetSchema }).strict(),
    output: z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("text"),
        content: z.string(),
        sha256: z.string(),
      }),
      z.object({
        kind: z.literal("unsupported"),
        reason: z.string(),
      }),
    ]),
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

export default function plugin(bb: BbPluginApi) {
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

    async read({ target }) {
      const file = await bb.sdk.files.read(toSdkTarget(target));
      if (file.contentEncoding !== "utf8") {
        return {
          kind: "unsupported" as const,
          reason: "This file is not UTF-8 text.",
        };
      }
      if (file.sizeBytes > MAX_EDITABLE_BYTES) {
        return {
          kind: "unsupported" as const,
          reason: `This file is too large to edit (${Math.round(file.sizeBytes / 1024 / 1024)} MB).`,
        };
      }
      return {
        kind: "text" as const,
        content: file.content,
        sha256: file.sha256,
      };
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
  });
}
