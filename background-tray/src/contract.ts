// Shared schemas and RPC contracts between server.ts, host.ts, and app.tsx.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const stepStatusSchema = z.enum(["completed", "in_progress", "pending"]);
export type StepStatus = z.infer<typeof stepStatusSchema>;

// live: the agent reported its steps (background_tray_progress, TodoWrite,
// TaskCreate/TaskUpdate). inferred: steps from the brief, with progress guessed
// from the subagent's activity. brief: steps from the brief, no progress yet.
export const stepsSourceSchema = z.enum(["live", "inferred", "brief", "none"]);
export type StepsSource = z.infer<typeof stepsSourceSchema>;

export const stepItemSchema = z.object({
  content: z.string(),
  activeForm: z.string().nullable(),
  status: stepStatusSchema,
});
export type StepItem = z.infer<typeof stepItemSchema>;

export const statusNoteSchema = z.object({
  text: z.string(),
  at: z.number().nullable(),
});
export type StatusNote = z.infer<typeof statusNoteSchema>;

// ----------------------------------------------------------------- host RPC

export const hostTaskRequestSchema = z
  .object({
    itemId: z.string(),
    taskType: z.string(),
    familyId: z.string().nullable(),
    providerThreadId: z.string().nullable(),
    workspacePath: z.string().nullable(),
    outputFile: z.string().nullable(),
  })
  .strict();
export type HostTaskRequest = z.infer<typeof hostTaskRequestSchema>;

export const hostAgentInspectSchema = z
  .object({
    kind: z.literal("agent"),
    itemId: z.string(),
    model: z.string().nullable(),
    modelAlias: z.string().nullable(),
    effort: z.string().nullable(),
    agentType: z.string().nullable(),
    agentName: z.string().nullable(),
    contextTokens: z.number().int().nullable(),
    outputTokens: z.number().int().nullable(),
    thinkingTokens: z.number().int().nullable(),
    toolCount: z.number().int(),
    steps: z.array(stepItemSchema),
    stepsSource: stepsSourceSchema,
    currentStatus: z.string().nullable(),
    statusHistory: z.array(statusNoteSchema),
    lastActivityAt: z.number().nullable(),
    finished: z.boolean().nullable(),
  })
  .strict();
export type HostAgentInspect = z.infer<typeof hostAgentInspectSchema>;

export const hostCommandInspectSchema = z
  .object({
    kind: z.literal("command"),
    itemId: z.string(),
    outputTail: z.array(z.string()),
    outputBytes: z.number().int().nullable(),
    lastOutputAt: z.number().nullable(),
    killedMarker: z.boolean(),
  })
  .strict();
export type HostCommandInspect = z.infer<typeof hostCommandInspectSchema>;

export const hostInspectResultSchema = z.discriminatedUnion("kind", [
  hostAgentInspectSchema,
  hostCommandInspectSchema,
]);
export type HostInspectResult = z.infer<typeof hostInspectResultSchema>;

export const hostContract = defineRpcContract({
  inspect: {
    input: z.object({ tasks: z.array(hostTaskRequestSchema) }).strict(),
    output: z.object({ results: z.array(hostInspectResultSchema) }).strict(),
    experimental_retryable: true,
  },
});

// ----------------------------------------------------------------- app RPC

export const trayAgentTaskSchema = z.object({
  kind: z.literal("agent"),
  itemId: z.string(),
  description: z.string(),
  taskType: z.string(),
  taskStatus: z.string(),
  stoppable: z.boolean(),
  startedAt: z.number().nullable(),
  model: z.string().nullable(),
  modelLabel: z.string().nullable(),
  effort: z.string().nullable(),
  agentType: z.string().nullable(),
  agentName: z.string().nullable(),
  contextTokens: z.number().int().nullable(),
  contextWindow: z.number().int().nullable(),
  contextPercent: z.number().int().nullable(),
  outputTokens: z.number().int().nullable(),
  thinkingTokens: z.number().int().nullable(),
  steps: z.array(stepItemSchema),
  stepsSource: stepsSourceSchema,
  stepsDone: z.number().int(),
  stepsTotal: z.number().int(),
  currentStep: z.string().nullable(),
  currentStatus: z.string().nullable(),
  statusHistory: z.array(statusNoteSchema),
  toolCount: z.number().int(),
  lastActivityAt: z.number().nullable(),
});
export type TrayAgentTask = z.infer<typeof trayAgentTaskSchema>;

export const trayCommandTaskSchema = z.object({
  kind: z.literal("command"),
  itemId: z.string(),
  description: z.string(),
  purpose: z.string().nullable(),
  taskType: z.string(),
  taskStatus: z.string(),
  stoppable: z.boolean(),
  startedAt: z.number().nullable(),
  command: z.string().nullable(),
  cwd: z.string().nullable(),
  startedBy: z.string().nullable(),
  outputFile: z.string().nullable(),
  outputTail: z.array(z.string()),
  outputBytes: z.number().int().nullable(),
  lastOutputAt: z.number().nullable(),
  silentMs: z.number().int().nullable(),
  isStale: z.boolean(),
  killedMarker: z.boolean(),
});
export type TrayCommandTask = z.infer<typeof trayCommandTaskSchema>;

export const trayTaskSchema = z.discriminatedUnion("kind", [
  trayAgentTaskSchema,
  trayCommandTaskSchema,
]);
export type TrayTask = z.infer<typeof trayTaskSchema>;

export const traySettingsSchema = z.object({
  hideNativeTray: z.boolean(),
  staleMinutes: z.number().int(),
  stepInstructions: z.boolean(),
  maxHeightPercent: z.number().int().min(20).max(80),
});
export type TraySettings = z.infer<typeof traySettingsSchema>;

export const traySnapshotSchema = z.object({
  threadId: z.string(),
  fetchedAt: z.number(),
  staleThresholdMs: z.number().int(),
  hideNativeTray: z.boolean(),
  maxHeightPercent: z.number().int().min(20).max(80),
  tasks: z.array(trayTaskSchema),
});
export type TraySnapshot = z.infer<typeof traySnapshotSchema>;

export const rpcContract = defineRpcContract({
  threadSnapshot: {
    input: z.object({ threadId: z.string().min(1) }).strict(),
    output: traySnapshotSchema,
    tags: ({ threadId }) => [`thread:${threadId}`],
  },
  stopTask: {
    input: z
      .object({
        threadId: z.string().min(1),
        itemId: z.string().min(1),
      })
      .strict(),
    output: z.object({ ok: z.boolean(), detail: z.string() }).strict(),
  },
  settings: {
    input: z.null(),
    output: traySettingsSchema,
    tags: () => ["settings"],
  },
});
