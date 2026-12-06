import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const harnessSchema = z.enum([
  "claude",
  "codex",
  "antigravity",
  "gemini",
  "cursor",
]);
const name = z.string().min(1).max(120);

const summarySchema = z.object({
  transport: z.enum(["stdio", "http", "sse"]),
  target: z.string(),
  envKeys: z.array(z.string()),
  headerKeys: z.array(z.string()),
  fingerprint: z.string(),
  mirrorOf: z.string().nullable(),
});
export type Summary = z.infer<typeof summarySchema>;

const statusSchema = z.object({
  state: z.enum(["connected", "auth", "failed", "disabled", "unknown"]),
  message: z.string(),
});

export const scanSchema = z.object({
  scannedAt: z.string(),
  reads: z.array(
    z.object({
      harness: harnessSchema,
      path: z.string(),
      status: z.enum(["loaded", "missing", "error"]),
      issue: z.string().nullable(),
      entries: z.array(
        z.object({
          name: z.string(),
          summary: summarySchema.nullable(),
          disabled: z.boolean(),
        }),
      ),
    }),
  ),
  library: z.array(
    z.object({
      name: z.string(),
      origin: harnessSchema,
      summary: summarySchema,
      updatedAt: z.string(),
    }),
  ),
});
export type Scan = z.infer<typeof scanSchema>;

const checkSchema = z.object({
  statuses: z.record(z.string(), statusSchema),
  externals: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["plugin", "connector", "local"]),
      status: statusSchema,
    }),
  ),
  error: z.string().nullable(),
});
export type Check = z.infer<typeof checkSchema>;

const loginSchema = z.object({
  taskId: z.string().nullable(),
  state: z.enum(["waiting", "complete", "failed", "manual"]),
  message: z.string(),
  url: z.string().nullable(),
});
export type Login = z.infer<typeof loginSchema>;

const target = z.object({ harness: harnessSchema, name }).strict();
const toggle = z
  .object({ harness: harnessSchema, name, enabled: z.boolean() })
  .strict();
const strMap = z.record(z.string(), z.string());
export const defSchema = z
  .object({
    transport: z.enum(["stdio", "http", "sse"]),
    command: z.string().min(1).max(4096).optional(),
    args: z.array(z.string().max(8192)).max(200).optional(),
    env: strMap.optional(),
    cwd: z.string().max(4096).optional(),
    url: z.string().url().max(8192).optional(),
    headers: strMap.optional(),
  })
  .strict()
  .refine((d) => (d.transport === "stdio" ? !!d.command : !!d.url), {
    message: "A stdio server needs a command; a remote one needs a URL.",
  });
const harnesses = z
  .object({ harnesses: z.array(harnessSchema).max(5) })
  .strict();
const task = z.object({ taskId: z.string().uuid() }).strict();

export const hostContract = defineRpcContract({
  scan: { input: harnesses, output: scanSchema, experimental_retryable: true },
  check: {
    input: harnesses,
    output: z.record(z.string(), checkSchema),
  },
  install: { input: target, output: z.null() },
  remove: { input: target, output: z.null() },
  replace: { input: target, output: z.null() },
  adopt: { input: target, output: z.null() },
  forget: { input: z.object({ name }).strict(), output: z.null() },
  setEnabled: { input: toggle, output: z.null() },
  /** Puts a definition into the library; `replace` overwrites one of that name. */
  define: {
    input: z
      .object({
        name,
        def: defSchema,
        origin: harnessSchema,
        replace: z.boolean(),
      })
      .strict(),
    output: z.object({ changed: z.boolean() }),
  },
  login: { input: target, output: loginSchema },
  poll: { input: task, output: loginSchema },
  cancel: { input: task, output: loginSchema },
});

const providerSchema = z.object({
  providerId: z.string(),
  displayName: z.string(),
  harness: harnessSchema.nullable(),
  logoUrl: z.string().nullable(),
  glyph: z.string().nullable(),
  iconTint: z.object({ light: z.string(), dark: z.string() }).nullable(),
});
export type Provider = z.infer<typeof providerSchema>;

export const snapshotSchema = z.object({
  providers: z.array(providerSchema),
  scan: scanSchema.nullable(),
  checks: z.record(z.string(), checkSchema),
  checking: z.array(harnessSchema),
  checkedAt: z.string().nullable(),
  error: z.string().nullable(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

const outcome = z.object({
  done: z.array(z.string()),
  failed: z.array(z.object({ item: z.string(), error: z.string() })),
});
export type Outcome = z.infer<typeof outcome>;

export const rpcContract = defineRpcContract({
  snapshot: { input: z.null(), output: snapshotSchema },
  refresh: { input: z.null(), output: snapshotSchema },
  recheck: {
    input: z.object({ harness: harnessSchema }).strict(),
    output: z.null(),
  },
  install: { input: target, output: outcome },
  remove: { input: target, output: outcome },
  replace: { input: target, output: outcome },
  adopt: { input: target, output: outcome },
  installEverywhere: { input: z.object({ name }).strict(), output: outcome },
  installAllMissing: {
    input: z.object({ harness: harnessSchema }).strict(),
    output: outcome,
  },
  removeEverywhere: { input: z.object({ name }).strict(), output: outcome },
  setEnabled: { input: toggle, output: outcome },
  setEnabledEverywhere: {
    input: z.object({ name, enabled: z.boolean() }).strict(),
    output: outcome,
  },
  /** Reads a pasted snippet and installs each server into `harnesses`. */
  add: {
    input: z
      .object({
        text: z.string().min(1).max(65536),
        name: name.optional(),
        harnesses: z.array(harnessSchema).max(5).optional(),
        replace: z.boolean().optional(),
      })
      .strict(),
    output: outcome.extend({ names: z.array(z.string()) }),
  },
  login: { input: target, output: loginSchema },
  poll: { input: task, output: loginSchema },
  cancel: { input: task, output: loginSchema },
});

export const CHANGED = "mcp-sync-changed";
