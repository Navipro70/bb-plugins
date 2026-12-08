import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import plugin, { MAX_EDITABLE_BYTES, rpcContract } from "./server.js";
import {
  dedupeTargets,
  hostFileTarget,
  isAbsoluteHostPath,
  workspaceFileTarget,
} from "./lib/targets.js";

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

type RpcHandlers = {
  probe: (input: {
    path: string;
    threadId: string | null;
    projectId: string | null;
    contentSha256: string;
  }) => Promise<unknown>;
  read: (input: {
    target: { path: string; rootPath: string; hostId: string | null };
  }) => Promise<unknown>;
  write: (input: {
    target: { path: string; rootPath: string; hostId: string | null };
    content: string;
    expectedSha256: string | null;
  }) => Promise<unknown>;
  open: (input: {
    path: string;
    source: {
      kind: "workspace" | "host" | "thread-storage";
      threadId: string | null;
      environmentId: string | null;
      projectId: string | null;
      experimental_hostId?: string;
    };
  }) => Promise<unknown>;
  format: (input: {
    target: { path: string; rootPath: string; hostId: string | null };
    content: string;
  }) => Promise<unknown>;
};

function setup(overrides?: {
  read?: ReturnType<typeof vi.fn>;
  write?: ReturnType<typeof vi.fn>;
  threadGet?: ReturnType<typeof vi.fn>;
  envGet?: ReturnType<typeof vi.fn>;
  storageLocation?: ReturnType<typeof vi.fn>;
  projectGet?: ReturnType<typeof vi.fn>;
  hostCall?: ReturnType<typeof vi.fn>;
  settings?: { formatOnSave: boolean; lintOnSave: boolean };
}) {
  let handlers!: RpcHandlers;
  const read = overrides?.read ?? vi.fn();
  const write = overrides?.write ?? vi.fn();
  const threadGet =
    overrides?.threadGet ??
    vi.fn().mockRejectedValue(new Error("thread not found"));
  const envGet =
    overrides?.envGet ?? vi.fn().mockRejectedValue(new Error("env not found"));
  const storageLocation =
    overrides?.storageLocation ??
    vi.fn().mockRejectedValue(new Error("storage not found"));
  const projectGet =
    overrides?.projectGet ??
    vi.fn().mockRejectedValue(new Error("project not found"));

  const hostCall = overrides?.hostCall ?? vi.fn();
  const settingsValues = overrides?.settings ?? { formatOnSave: true, lintOnSave: true };

  const bb = {
    log: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    settings: { define: vi.fn(() => ({ get: async () => settingsValues })) },
    hosts: { experimental_client: vi.fn(() => ({ call: hostCall })) },
    rpc: {
      register: vi.fn((_contract: typeof rpcContract, h: RpcHandlers) => {
        handlers = h;
      }),
    },
    sdk: {
      files: { read, write },
      threads: { get: threadGet, storageLocation },
      environments: { get: envGet },
      projects: { get: projectGet },
      system: { config: vi.fn().mockResolvedValue({ primaryHostId: "host_local" }) },
    },
  };

  plugin(bb as never);
  return { handlers, read, write, threadGet, envGet, storageLocation, hostCall };
}

describe("targets", () => {
  it("recognizes POSIX and Windows absolute paths", () => {
    expect(isAbsoluteHostPath("/Users/alice/.config/app/.env")).toBe(true);
    expect(isAbsoluteHostPath("C:\\repo\\.env")).toBe(true);
    expect(isAbsoluteHostPath(".env")).toBe(false);
    expect(isAbsoluteHostPath("Dockerfile")).toBe(false);
  });

  it("builds and deduplicates host and workspace targets", () => {
    const a = hostFileTarget("/tmp/.env", null);
    const b = hostFileTarget("/tmp/.env", null);
    const c = workspaceFileTarget("/repo", ".env.local", "host_1");
    expect(a).toEqual({ path: "/tmp/.env", rootPath: "/tmp", hostId: null });
    expect(c).toEqual({
      path: "/repo/.env.local",
      rootPath: "/repo",
      hostId: "host_1",
    });
    expect(dedupeTargets([a, b, null, c])).toHaveLength(2);
  });
});

describe("fallback-editor server RPC", () => {
  it("marks an existing absolute host dotfile as editable when SHA-256 matches", async () => {
    const content = "OPENROUTER_API_KEY=demo\n";
    const digest = sha256(content);
    const read = vi.fn().mockResolvedValue({
      content,
      contentEncoding: "utf8",
      sizeBytes: content.length,
      sha256: digest,
    });

    const { handlers } = setup({ read });
    const res = await handlers.probe({
      path: "/Users/alice/.config/jev-mcp/.env",
      threadId: null,
      projectId: null,
      contentSha256: digest,
    });

    expect(res).toEqual({
      editable: true,
      target: {
        path: "/Users/alice/.config/jev-mcp/.env",
        rootPath: "/Users/alice/.config/jev-mcp",
        hostId: null,
      },
      sha256: digest,
    });
  });

  it("returns readonly when disk SHA-256 does not match (e.g. git snapshot)", async () => {
    const read = vi.fn().mockResolvedValue({
      content: "current disk version",
      contentEncoding: "utf8",
      sizeBytes: 20,
      sha256: sha256("current disk version"),
    });

    const { handlers } = setup({ read });
    const res = await handlers.probe({
      path: "/Users/alice/.config/jev-mcp/.env",
      threadId: null,
      projectId: null,
      contentSha256: sha256("old git snapshot"),
    });

    expect(res).toEqual({ editable: false });
  });

  it("returns readonly for binary or oversized files", async () => {
    const content = "abc";
    const digest = sha256(content);
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        content,
        contentEncoding: "base64",
        sizeBytes: 3,
        sha256: digest,
      })
      .mockResolvedValueOnce({
        content,
        contentEncoding: "utf8",
        sizeBytes: MAX_EDITABLE_BYTES + 1,
        sha256: digest,
      });

    const { handlers } = setup({ read });
    expect(
      await handlers.probe({
        path: "/tmp/file",
        threadId: null,
        projectId: null,
        contentSha256: digest,
      }),
    ).toEqual({ editable: false });
    expect(
      await handlers.probe({
        path: "/tmp/big",
        threadId: null,
        projectId: null,
        contentSha256: digest,
      }),
    ).toEqual({ editable: false });
  });

  it("resolves relative workspace files through the thread environment", async () => {
    const content = "FROM node:22\n";
    const digest = sha256(content);
    const { handlers } = setup({
      threadGet: vi
        .fn()
        .mockResolvedValue({ environmentId: "env_1", projectId: "proj_1" }),
      envGet: vi
        .fn()
        .mockResolvedValue({ path: "/work/app", hostId: "host_1" }),
      read: vi.fn().mockResolvedValue({
        content,
        contentEncoding: "utf8",
        sizeBytes: content.length,
        sha256: digest,
      }),
    });

    const res = await handlers.probe({
      path: "Dockerfile",
      threadId: "thr_1",
      projectId: null,
      contentSha256: digest,
    });

    expect(res).toEqual({
      editable: true,
      target: {
        path: "/work/app/Dockerfile",
        rootPath: "/work/app",
        hostId: "host_1",
      },
      sha256: digest,
    });
  });

  it("writes with CAS expectedSha256 and surfaces conflicts", async () => {
    const write = vi
      .fn()
      .mockResolvedValueOnce({ outcome: "written", sha256: "new_hash" })
      .mockResolvedValueOnce({ outcome: "conflict", currentSha256: "disk_hash" });

    const { handlers } = setup({ write });
    const target = { path: "/tmp/.env", rootPath: "/tmp", hostId: null };

    expect(
      await handlers.write({
        target,
        content: "A=1\n",
        expectedSha256: "old_hash",
      }),
    ).toEqual({ outcome: "written", sha256: "new_hash" });

    expect(
      await handlers.write({
        target,
        content: "A=2\n",
        expectedSha256: "stale_hash",
      }),
    ).toEqual({ outcome: "conflict", currentSha256: "disk_hash" });
  });
});

describe("code editor opener and format RPC", () => {
  const text = "const a = 1;\n";

  it("opens a workspace file of an environment", async () => {
    const read = vi.fn().mockResolvedValue({
      content: text,
      contentEncoding: "utf8",
      sizeBytes: text.length,
      sha256: sha256(text),
    });
    const envGet = vi.fn().mockResolvedValue({ path: "/repo", hostId: "host_1" });
    const { handlers } = setup({ read, envGet });
    const res = await handlers.open({
      path: "src/a.ts",
      source: { kind: "workspace", threadId: "thr_1", environmentId: "env_1", projectId: null },
    });
    expect(res).toEqual({
      kind: "text",
      content: text,
      sha256: sha256(text),
      target: { path: "/repo/src/a.ts", rootPath: "/repo", hostId: "host_1" },
    });
    expect(read).toHaveBeenCalledWith({ path: "/repo/src/a.ts", rootPath: "/repo", hostId: "host_1" });
  });

  it("refuses a workspace path that escapes the workspace", async () => {
    const envGet = vi.fn().mockResolvedValue({ path: "/repo", hostId: "host_1" });
    const { handlers } = setup({ envGet });
    await expect(
      handlers.open({
        path: "../etc/passwd",
        source: { kind: "workspace", threadId: null, environmentId: "env_1", projectId: null },
      }),
    ).rejects.toThrow();
  });

  it("runs the formatter on the primary host when the target has none", async () => {
    const hostCall = vi.fn().mockResolvedValue({
      content: "const a = 1;\n",
      applied: ["prettier"],
      diagnostics: [],
      warnings: [],
    });
    const { handlers } = setup({ hostCall });
    const res = await handlers.format({
      target: { path: "/tmp/a.ts", rootPath: "/tmp", hostId: null },
      content: "const a=1\n",
    });
    expect(res).toMatchObject({ status: "formatted", applied: ["prettier"] });
    expect(hostCall).toHaveBeenCalledWith(
      "format",
      { path: "/tmp/a.ts", content: "const a=1\n", format: true, lint: true },
      expect.objectContaining({ hostId: "host_local" }),
    );
  });

  it("skips the host when both settings are off", async () => {
    const hostCall = vi.fn();
    const { handlers } = setup({ hostCall, settings: { formatOnSave: false, lintOnSave: false } });
    const res = await handlers.format({
      target: { path: "/tmp/a.ts", rootPath: "/tmp", hostId: "host_1" },
      content: "x",
    });
    expect(res).toEqual({ status: "disabled" });
    expect(hostCall).not.toHaveBeenCalled();
  });

  it("reports a failed host call instead of throwing, so the save goes on", async () => {
    const hostCall = vi.fn().mockRejectedValue(new Error("worker crashed"));
    const { handlers } = setup({ hostCall });
    const res = await handlers.format({
      target: { path: "/tmp/a.ts", rootPath: "/tmp", hostId: "host_1" },
      content: "x",
    });
    expect(res).toEqual({ status: "failed", reason: "worker crashed" });
  });
});
