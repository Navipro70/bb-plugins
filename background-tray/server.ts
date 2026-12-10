// bb-plugin-background-tray — backend entry.
//
// Correlates BB's running background tasks (`experimental_backgroundTasks`)
// with thread event history and host-side Claude Code subagent transcripts /
// command output files, exposing live snapshots to the composer tray, CLI,
// and agent tools.
import {
  cliCommand,
  defineCli,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  hostContract,
  rpcContract,
  type HostAgentInspect,
  type HostCommandInspect,
  type HostInspectResult,
  type HostTaskRequest,
  type StatusNote,
  type TrayAgentTask,
  type TrayCommandTask,
  type TraySettings,
  type TraySnapshot,
  type TrayTask,
} from "./src/contract.js";
import {
  estimateContextWindow,
  extractCommandPurpose,
  extractHumanStatusLine,
  extractModelHintFromDetail,
  extractOutputFilePath,
  formatModelLabel,
  isAgentTaskType,
  parseProgressStepsArray,
  summarizeSteps,
} from "./src/parse.js";
import type { StepItem } from "./src/contract.js";

export { rpcContract };
export type {
  StatusNote,
  TrayAgentTask,
  TrayCommandTask,
  TraySettings,
  TraySnapshot,
  TrayTask,
};

const RELEVANT_EVENT_TYPES = [
  "item/started",
  "item/completed",
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
  "item/delegation/progress",
  "item/delegation/completed",
] as const;

const MAX_EVENT_CACHE_THREADS = 48;
const MAX_BACKFILL_PAGES = 10;
const EVENT_PAGE_LIMIT = 100;
const REALTIME_DEBOUNCE_MS = 700;
const CONTEXT_WINDOW_CACHE_MS = 60_000;
const MAX_STATUS_HISTORY = 4;
const MAX_CONTEXT_NOTES = 40;
const DIRECT_REPORT_TTL_MS = 6 * 60 * 60_000;
const PROGRESS_TOOL_RE = /(?:^|__|\.|\/)background_tray_progress$/;

const STEP_INSTRUCTIONS_TEXT = [
  "Background Tray progress & command conventions:",
  "- When launching a non-trivial subagent, put a numbered list of 3-6 steps under a `Steps` heading in its prompt, and tell it to report them with the `background_tray_progress` tool: once at the start, then each time a step finishes (finished steps `completed`, the current one `in_progress`). The tool may be deferred: in Claude Code the subagent loads it with ToolSearch `select:mcp__bb-bridge__background_tray_progress`. Do not ask for `TodoWrite`: subagents here do not have it.",
  "- Inside a subagent with a multi-step task, call `background_tray_progress` with your 3-6 steps at the start and again after each step (load it through tool search first if it is deferred), so the user sees live progress.",
  "- When starting a background command, give it a clear description explaining what it does and why it is running.",
  "- Before finishing a turn or when a background command appears stuck, use `background_tray_list` (or `bb background-tray list`) to inspect active background commands and stop obsolete or hung ones cleanly with `background_tray_stop`. Never stop dev servers the user asked to keep running.",
].join("\n");

interface DelegationRecord {
  id: string;
  label: string;
  detail: string | null;
  modelHint: string | null;
  outputFile: string | null;
  startedAt: number | null;
}

interface CommandRecord {
  id: string;
  seq: number;
  command: string;
  cwd: string | null;
  parentToolCallId: string | null;
  outputFile: string | null;
  startedAt: number | null;
  purposeFromReasoning: string | null;
  purposeFromMessage: string | null;
}

interface BackgroundTaskRecord {
  itemId: string;
  seq: number;
  familyId: string | null;
  taskType: string;
  description: string;
  parentToolCallId: string | null;
  outputFile: string | null;
  startedAt: number | null;
}

interface ProgressReport {
  steps: StepItem[];
  note: string | null;
  at: number;
}

interface DirectProgressReport extends ProgressReport {
  task: string | null;
}

interface ChildStatusRecord {
  progress: ProgressReport | null;
  toolCount: number;
  statusHistory: StatusNote[];
  latestThinking: string | null;
  lastAt: number | null;
}

interface ContextNote {
  seq: number;
  kind: "message" | "reasoning";
  text: string;
}

interface ThreadEventIndex {
  lastSeq: number;
  initialized: boolean;
  providerThreadId: string | null;
  delegations: Map<string, DelegationRecord>;
  commands: Map<string, CommandRecord>;
  backgroundTasks: Map<string, BackgroundTaskRecord>;
  childStatus: Map<string, ChildStatusRecord>;
  /** Recent root-level reasoning and agentMessage notes for command purpose lookup. */
  rootNotes: ContextNote[];
  /** Latest background_tray_progress call made by the root agent itself. */
  rootProgressAt: number | null;
}

interface EnvironmentMeta {
  hostId: string | null;
  workspacePath: string | null;
  fetchedAt: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function createThreadEventIndex(): ThreadEventIndex {
  return {
    lastSeq: 0,
    initialized: false,
    providerThreadId: null,
    delegations: new Map(),
    commands: new Map(),
    backgroundTasks: new Map(),
    childStatus: new Map(),
    rootNotes: [],
    rootProgressAt: null,
  };
}

function pushRootNote(index: ThreadEventIndex, note: ContextNote): void {
  const existing = index.rootNotes.find((n) => n.seq === note.seq && n.kind === note.kind);
  if (existing) {
    existing.text = note.text;
    return;
  }
  index.rootNotes.push(note);
  if (index.rootNotes.length > MAX_CONTEXT_NOTES) {
    index.rootNotes.shift();
  }
}

function resolveCommandPurpose(
  index: ThreadEventIndex,
  cmd: CommandRecord | undefined,
  description: string,
): string | null {
  if (!cmd) return null;
  if (cmd.purposeFromMessage) return cmd.purposeFromMessage;

  // Look for a root agentMessage shortly after or before the command (same turn).
  let bestMessage: { dist: number; text: string } | null = null;
  let bestReasoning: { dist: number; text: string } | null = null;

  for (const note of index.rootNotes) {
    const delta = note.seq - cmd.seq;
    if (note.kind === "message" && delta >= -12 && delta <= 40) {
      const dist = Math.abs(delta);
      if (!bestMessage || dist < bestMessage.dist) {
        bestMessage = { dist, text: note.text };
      }
    } else if (note.kind === "reasoning" && delta <= 0 && delta >= -25) {
      const dist = Math.abs(delta);
      if (!bestReasoning || dist < bestReasoning.dist) {
        bestReasoning = { dist, text: note.text };
      }
    }
  }

  const fromMessage = bestMessage
    ? extractCommandPurpose(bestMessage.text, description)
    : null;
  if (fromMessage) return fromMessage;

  if (cmd.purposeFromReasoning) return cmd.purposeFromReasoning;
  return bestReasoning ? extractCommandPurpose(bestReasoning.text, description) : null;
}

/** Steps from a background_tray_progress tool-call item, from any provider. */
function readProgressCall(item: Record<string, unknown>, createdAt: number): ProgressReport | null {
  const itemType = strOrNull(item.type);
  if (itemType !== "toolCall" && itemType !== "mcpToolCall") return null;
  const tool = strOrNull(item.tool) ?? strOrNull(item.name);
  if (!tool || !PROGRESS_TOOL_RE.test(tool)) return null;
  const args = asRecord(item.arguments) ?? asRecord(item.input);
  const steps = parseProgressStepsArray(args?.steps);
  if (!steps) return null;
  return { steps, note: strOrNull(args?.note), at: createdAt };
}

function recordChildStatus(
  index: ThreadEventIndex,
  parentToolCallId: string,
  item: Record<string, unknown>,
  rowType: string,
  createdAt: number,
): void {
  const itemType = strOrNull(item.type);
  if (!itemType) return;

  let record = index.childStatus.get(parentToolCallId);
  if (!record) {
    record = { progress: null, toolCount: 0, statusHistory: [], latestThinking: null, lastAt: null };
    index.childStatus.set(parentToolCallId, record);
  }
  record.lastAt = createdAt;

  const progress = readProgressCall(item, createdAt);
  if (progress && rowType === "item/started") {
    record.progress = progress;
    record.toolCount += 1;
    return;
  }

  if (
    rowType === "item/started" &&
    (itemType === "commandExecution" ||
      itemType === "toolCall" ||
      itemType === "mcpToolCall" ||
      itemType === "fileChange")
  ) {
    record.toolCount += 1;
    return;
  }

  if (itemType === "agentMessage" && rowType === "item/completed") {
    const line = extractHumanStatusLine(strOrNull(item.text));
    if (line) {
      const prev = record.statusHistory.at(-1);
      if (!prev || prev.text !== line) {
        record.statusHistory.push({ text: line, at: createdAt });
        if (record.statusHistory.length > MAX_STATUS_HISTORY) record.statusHistory.shift();
      }
    }
    return;
  }

  if (itemType === "reasoning" && rowType === "item/completed") {
    const content = Array.isArray(item.content)
      ? item.content.find((x): x is string => typeof x === "string" && x.trim() !== "")
      : null;
    const line = extractHumanStatusLine(content, 120);
    if (line) record.latestThinking = line;
  }
}

function ingestEventRow(
  index: ThreadEventIndex,
  row: { seq: number; createdAt: number; type: string; data: unknown },
): void {
  if (row.seq > index.lastSeq) index.lastSeq = row.seq;
  const data = asRecord(row.data);
  if (!data) return;

  const providerThreadId = strOrNull(data.providerThreadId);
  if (providerThreadId) index.providerThreadId = providerThreadId;

  const item = asRecord(data.item);
  if (!item) return;

  const itemId = strOrNull(item.id);
  const itemType = strOrNull(item.type);
  if (!itemId || !itemType) return;

  const parentToolCallId = strOrNull(item.parentToolCallId);

  if (itemType === "delegation") {
    const existing = index.delegations.get(itemId);
    const presentation = asRecord(item.presentation);
    const detail = strOrNull(presentation?.detail) ?? existing?.detail ?? null;
    const summary = strOrNull(item.summary);
    const outputFile =
      strOrNull(item.outputFile) ??
      extractOutputFilePath(summary) ??
      existing?.outputFile ??
      null;
    index.delegations.set(itemId, {
      id: itemId,
      label: strOrNull(item.label) ?? strOrNull(presentation?.title) ?? existing?.label ?? itemId,
      detail,
      modelHint: extractModelHintFromDetail(detail) ?? existing?.modelHint ?? null,
      outputFile,
      startedAt: existing?.startedAt ?? (row.type === "item/started" ? row.createdAt : null),
    });
    return;
  }

  if (itemType === "commandExecution") {
    const existing = index.commands.get(itemId);
    const aggregatedOutput = strOrNull(item.aggregatedOutput);
    const outputFile =
      extractOutputFilePath(aggregatedOutput) ??
      strOrNull(item.outputFile) ??
      existing?.outputFile ??
      null;
    const nearestReasoning =
      existing?.purposeFromReasoning ??
      (() => {
        const recent = [...index.rootNotes]
          .reverse()
          .find((n) => n.kind === "reasoning" && row.seq - n.seq >= 0 && row.seq - n.seq <= 25);
        return recent ? extractCommandPurpose(recent.text) : null;
      })();

    index.commands.set(itemId, {
      id: itemId,
      seq: existing?.seq ?? row.seq,
      command: strOrNull(item.command) ?? existing?.command ?? "",
      cwd: strOrNull(item.cwd) ?? existing?.cwd ?? null,
      parentToolCallId: parentToolCallId ?? existing?.parentToolCallId ?? null,
      outputFile,
      startedAt: existing?.startedAt ?? (row.type === "item/started" ? row.createdAt : null),
      purposeFromReasoning: nearestReasoning,
      purposeFromMessage: existing?.purposeFromMessage ?? null,
    });
    if (parentToolCallId) {
      recordChildStatus(index, parentToolCallId, item, row.type, row.createdAt);
    }
    return;
  }

  if (itemType === "backgroundTask") {
    const existing = index.backgroundTasks.get(itemId);
    const presentation = asRecord(item.presentation);
    const outputFile =
      strOrNull(item.outputFile) ??
      extractOutputFilePath(strOrNull(item.summary)) ??
      existing?.outputFile ??
      null;
    index.backgroundTasks.set(itemId, {
      itemId,
      seq: existing?.seq ?? row.seq,
      familyId: strOrNull(item.familyId) ?? existing?.familyId ?? null,
      taskType: strOrNull(item.taskType) ?? existing?.taskType ?? "local_bash",
      description:
        strOrNull(item.description) ??
        strOrNull(presentation?.title) ??
        existing?.description ??
        itemId,
      parentToolCallId: parentToolCallId ?? existing?.parentToolCallId ?? null,
      outputFile,
      startedAt: existing?.startedAt ?? (row.type === "item/started" ? row.createdAt : null),
    });
    return;
  }

  if (parentToolCallId) {
    recordChildStatus(index, parentToolCallId, item, row.type, row.createdAt);
    return;
  }

  if (readProgressCall(item, row.createdAt)) {
    index.rootProgressAt = Math.max(index.rootProgressAt ?? 0, row.createdAt);
    return;
  }

  // Root-level human context for explaining why background commands were launched.
  if (row.type === "item/completed" && itemType === "agentMessage") {
    const text = strOrNull(item.text);
    if (text) pushRootNote(index, { seq: row.seq, kind: "message", text });
  } else if (row.type === "item/completed" && itemType === "reasoning") {
    const content = Array.isArray(item.content)
      ? item.content.find((x): x is string => typeof x === "string" && x.trim() !== "")
      : null;
    if (content) pushRootNote(index, { seq: row.seq, kind: "reasoning", text: content });
  }
}

function formatDurationShort(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}

function formatTokensShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function renderCliSummary(snapshot: TraySnapshot): string {
  if (snapshot.tasks.length === 0) {
    return "No running background agents or commands in this thread.";
  }
  const now = snapshot.fetchedAt;
  const lines: string[] = [];
  for (const task of snapshot.tasks) {
    const elapsed = task.startedAt ? formatDurationShort(now - task.startedAt) : "unknown";
    if (task.kind === "agent") {
      const modelBits = [task.modelLabel ?? task.model, task.effort].filter(Boolean).join(" · ");
      const ctxBits =
        task.contextTokens !== null
          ? `${formatTokensShort(task.contextTokens)}${task.contextPercent !== null ? ` (${task.contextPercent}%)` : ""}`
          : null;
      const stepBits =
        (task.stepsSource === "live" || task.stepsSource === "inferred") && task.stepsTotal > 0
          ? `steps ${task.stepsDone}/${task.stepsTotal}${task.stepsSource === "inferred" ? " (estimated)" : ""}${task.currentStep ? ` (${task.currentStep})` : ""}`
          : task.currentStatus
            ? `status: ${task.currentStatus}`
            : task.stepsTotal > 0
              ? `plan: ${task.stepsTotal} steps`
              : null;
      const meta = [modelBits, ctxBits, stepBits, `elapsed ${elapsed}`].filter(Boolean).join(" | ");
      lines.push(`[agent] ${task.description}  (itemId: ${task.itemId}, stoppable: ${task.stoppable})`);
      if (meta) lines.push(`  ${meta}`);
    } else {
      const silent =
        task.silentMs !== null ? `quiet ${formatDurationShort(task.silentMs)}` : "no output timestamp";
      const stale = task.isStale ? " [POSSIBLY STUCK]" : "";
      lines.push(
        `[command]${stale} ${task.description}  (itemId: ${task.itemId}, elapsed ${elapsed}, ${silent}, stoppable: ${task.stoppable})`,
      );
      if (task.purpose) lines.push(`  why: ${task.purpose}`);
      if (task.command) lines.push(`  cmd: ${task.command}`);
      if (task.startedBy) lines.push(`  started by: ${task.startedBy}`);
      if (task.outputTail.length > 0) {
        lines.push("  last output:");
        for (const outLine of task.outputTail.slice(-5)) {
          lines.push(`    ${outLine}`);
        }
      }
    }
  }
  return lines.join("\n");
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    hideNativeTray: {
      type: "boolean",
      label: "Hide BB's built-in background tasks card",
      description:
        "Hide the duplicate native Running background agents / commands card above the composer while Background Tray is enabled.",
      default: true,
    },
    staleMinutes: {
      type: "number",
      label: "Quiet command threshold (minutes)",
      description:
        "Mark a running background command as possibly stuck after this many minutes without new output.",
      experimental_schema: z.number().int().min(1).max(120),
      default: 5,
    },
    stepInstructions: {
      type: "boolean",
      label: "Agent step-tracking & command-hygiene instructions",
      description:
        "Add short instructions telling lead agents and subagents to report multi-step plans with background_tray_progress and clean up stale background commands.",
      default: true,
    },
    maxHeightPercent: {
      type: "number",
      label: "Maximum tray height (% of window)",
      description:
        "Cap the expanded tray height as a percentage of the window height; overflowing agents and commands scroll inside the tray.",
      experimental_schema: z.number().int().min(20).max(80),
      default: 50,
    },
  });

  let cachedSettings: TraySettings = await settings.get();

  settings.onChange((next) => {
    cachedSettings = next;
    bb.rpc.experimental_invalidate(["settings"]);
    bb.realtime.publish("settings-changed", next);
  });

  const host = bb.hosts.experimental_client({ contract: hostContract });
  const eventCache = new Map<string, ThreadEventIndex>();
  const envCache = new Map<string, EnvironmentMeta>();
  const contextWindowCache = new Map<string, { value: number | null; at: number }>();
  const trackedActiveThreads = new Set<string>();
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Latest background_tray_progress report per thread, from the tool's own call. */
  const directReports = new Map<string, DirectProgressReport>();

  function getEventIndex(threadId: string): ThreadEventIndex {
    let index = eventCache.get(threadId);
    if (index) {
      eventCache.delete(threadId);
      eventCache.set(threadId, index);
      return index;
    }
    index = createThreadEventIndex();
    eventCache.set(threadId, index);
    while (eventCache.size > MAX_EVENT_CACHE_THREADS) {
      const oldest = eventCache.keys().next().value;
      if (oldest === undefined) break;
      eventCache.delete(oldest);
    }
    return index;
  }

  async function resolveEnvironmentMeta(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<EnvironmentMeta> {
    const cached = envCache.get(threadId);
    if (cached && Date.now() - cached.fetchedAt < CONTEXT_WINDOW_CACHE_MS) {
      return cached;
    }
    try {
      const thread = await bb.sdk.threads.get({ threadId, ...(signal ? { signal } : {}) });
      const envId = thread.environmentId ?? null;
      if (!envId) {
        const meta = { hostId: null, workspacePath: null, fetchedAt: Date.now() };
        envCache.set(threadId, meta);
        return meta;
      }
      const env = await bb.sdk.environments.get({
        environmentId: envId,
        ...(signal ? { signal } : {}),
      });
      const meta: EnvironmentMeta = {
        hostId: env.hostId,
        workspacePath: env.status === "ready" ? env.path : null,
        fetchedAt: Date.now(),
      };
      envCache.set(threadId, meta);
      return meta;
    } catch {
      return { hostId: null, workspacePath: null, fetchedAt: Date.now() };
    }
  }

  async function resolveFallbackContextWindow(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<number | null> {
    const cached = contextWindowCache.get(threadId);
    if (cached && Date.now() - cached.at < CONTEXT_WINDOW_CACHE_MS) {
      return cached.value;
    }
    try {
      const ctx = await bb.sdk.threads.context({ threadId, ...(signal ? { signal } : {}) });
      const value =
        typeof ctx.usage?.modelContextWindow === "number" && ctx.usage.modelContextWindow > 0
          ? ctx.usage.modelContextWindow
          : null;
      contextWindowCache.set(threadId, { value, at: Date.now() });
      return value;
    } catch {
      return null;
    }
  }

  async function syncThreadEvents(
    threadId: string,
    requiredItemIds: readonly string[],
    signal?: AbortSignal,
  ): Promise<ThreadEventIndex> {
    const index = getEventIndex(threadId);
    const missingAny = () => requiredItemIds.some((id) => !index.backgroundTasks.has(id));

    if (!index.initialized || missingAny()) {
      const collected: Array<{ seq: number; createdAt: number; type: string; data: unknown }> = [];
      let beforeSeq: number | undefined;
      for (let page = 0; page < MAX_BACKFILL_PAGES; page += 1) {
        const rows = await bb.sdk.threads.events.list({
          threadId,
          types: [...RELEVANT_EVENT_TYPES],
          order: "desc",
          limit: String(EVENT_PAGE_LIMIT),
          ...(beforeSeq !== undefined ? { beforeSeq: String(beforeSeq) } : {}),
          ...(signal ? { signal } : {}),
        });
        if (rows.length === 0) break;
        collected.push(...rows);
        const minSeq = rows[rows.length - 1]!.seq;
        const seenTasks = new Map<string, string | null>();
        for (const [id, rec] of index.backgroundTasks) seenTasks.set(id, rec.parentToolCallId);
        const seenParents = new Set<string>([...index.commands.keys(), ...index.delegations.keys()]);
        for (const r of collected) {
          const item = asRecord(asRecord(r.data)?.item);
          const id = strOrNull(item?.id);
          if (!id) continue;
          if (item?.type === "backgroundTask") {
            seenTasks.set(id, strOrNull(item.parentToolCallId) ?? seenTasks.get(id) ?? null);
          } else if (item?.type === "commandExecution" || item?.type === "delegation") {
            seenParents.add(id);
          }
        }
        const allFound = requiredItemIds.every((id) => {
          if (!seenTasks.has(id)) return false;
          const parentId = seenTasks.get(id);
          return !parentId || seenParents.has(parentId);
        });
        if (rows.length < EVENT_PAGE_LIMIT || allFound) break;
        beforeSeq = minSeq;
      }
      collected.sort((a, b) => a.seq - b.seq);
      for (const row of collected) {
        ingestEventRow(index, row);
      }
      index.initialized = true;
      return index;
    }

    for (let page = 0; page < 2; page += 1) {
      const rows = await bb.sdk.threads.events.list({
        threadId,
        types: [...RELEVANT_EVENT_TYPES],
        order: "asc",
        afterSeq: String(index.lastSeq),
        limit: String(EVENT_PAGE_LIMIT),
        ...(signal ? { signal } : {}),
      });
      if (rows.length === 0) break;
      for (const row of rows) {
        ingestEventRow(index, row);
      }
      if (rows.length < EVENT_PAGE_LIMIT) break;
    }
    return index;
  }

  function matchDirectReport(
    threadId: string,
    index: ThreadEventIndex,
    description: string,
    agentCount: number,
  ): DirectProgressReport | null {
    const report = directReports.get(threadId);
    if (!report) return null;
    if (Date.now() - report.at > DIRECT_REPORT_TTL_MS) {
      directReports.delete(threadId);
      return null;
    }
    if (report.task) {
      const a = report.task.trim().toLowerCase();
      const b = description.trim().toLowerCase();
      if (a && b && (a === b || a.includes(b) || b.includes(a))) return report;
      if (agentCount > 1) return null;
    }
    if (agentCount !== 1) return null;
    // A progress call the root agent made itself is not this subagent's.
    if (index.rootProgressAt !== null && index.rootProgressAt >= report.at - 5_000) return null;
    return report;
  }

  async function buildSnapshot(threadId: string, signal?: AbortSignal): Promise<TraySnapshot> {
    const currentSettings = cachedSettings;
    const staleThresholdMs = currentSettings.staleMinutes * 60_000;
    const fetchedAt = Date.now();

    const { backgroundTasks } = await bb.sdk.threads.experimental_backgroundTasks.list({
      threadId,
      ...(signal ? { signal } : {}),
    });

    if (backgroundTasks.length === 0) {
      trackedActiveThreads.delete(threadId);
      return {
        threadId,
        fetchedAt,
        staleThresholdMs,
        hideNativeTray: currentSettings.hideNativeTray,
        maxHeightPercent: currentSettings.maxHeightPercent,
        tasks: [],
      };
    }

    trackedActiveThreads.add(threadId);

    const itemIds = backgroundTasks.map((t) => t.itemId);
    const [index, envMeta, fallbackWindow] = await Promise.all([
      syncThreadEvents(threadId, itemIds, signal),
      resolveEnvironmentMeta(threadId, signal),
      resolveFallbackContextWindow(threadId, signal),
    ]);

    const hostRequests: HostTaskRequest[] = backgroundTasks.map((task) => {
      const rec = index.backgroundTasks.get(task.itemId);
      const parentId = rec?.parentToolCallId ?? null;
      const delegation = parentId ? index.delegations.get(parentId) : undefined;
      const cmdRec = parentId ? index.commands.get(parentId) : undefined;
      return {
        itemId: task.itemId,
        taskType: task.taskType,
        familyId: rec?.familyId ?? null,
        providerThreadId: index.providerThreadId,
        workspacePath: envMeta.workspacePath,
        outputFile: rec?.outputFile ?? delegation?.outputFile ?? cmdRec?.outputFile ?? null,
      };
    });

    const inspectedById = new Map<string, HostInspectResult>();
    if (envMeta.hostId && hostRequests.length > 0) {
      try {
        const hostResponse = await host.call(
          "inspect",
          { tasks: hostRequests },
          { hostId: envMeta.hostId, ...(signal ? { signal } : {}) },
        );
        for (const item of hostResponse.results) {
          inspectedById.set(item.itemId, item);
        }
      } catch (error) {
        bb.log.warn(
          `Host inspection failed for thread ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const agents: TrayAgentTask[] = [];
    const commands: TrayCommandTask[] = [];
    const agentCount = backgroundTasks.filter((t) => isAgentTaskType(t.taskType)).length;

    for (const task of backgroundTasks) {
      const rec = index.backgroundTasks.get(task.itemId);
      const parentId = rec?.parentToolCallId ?? null;
      const inspected = inspectedById.get(task.itemId);

      if (isAgentTaskType(task.taskType)) {
        const delegation = parentId ? index.delegations.get(parentId) : undefined;
        const childSt = parentId ? index.childStatus.get(parentId) : undefined;
        const hostAgent: HostAgentInspect | null =
          inspected?.kind === "agent" ? inspected : null;

        const model = hostAgent?.model ?? delegation?.modelHint ?? null;
        const modelLabel = formatModelLabel(model, hostAgent?.modelAlias);
        const contextTokens = hostAgent?.contextTokens ?? null;
        const contextWindow =
          contextTokens !== null
            ? estimateContextWindow(model ?? hostAgent?.modelAlias, fallbackWindow)
            : null;
        const contextPercent =
          contextTokens !== null && contextWindow && contextWindow > 0
            ? Math.min(100, Math.round((contextTokens / contextWindow) * 100))
            : null;

        // Step sources, most reliable first: a progress call seen in the
        // thread's events under this subagent (any provider), the subagent's
        // Claude Code transcript, the tool's own report matched by task name or
        // by being the only running agent, then the brief (inferred or bare).
        let steps: StepItem[] = hostAgent?.steps ?? [];
        let stepsSource: TrayAgentTask["stepsSource"] = hostAgent?.stepsSource ?? "none";
        const direct = matchDirectReport(threadId, index, task.description || rec?.description || "", agentCount);
        if (childSt?.progress) {
          steps = childSt.progress.steps;
          stepsSource = "live";
        } else if (stepsSource !== "live" && direct) {
          steps = direct.steps;
          stepsSource = "live";
        }
        const { stepsDone, stepsTotal, currentStep } = summarizeSteps(steps, stepsSource);

        const statusHistory =
          hostAgent && hostAgent.statusHistory.length > 0
            ? hostAgent.statusHistory
            : (childSt?.statusHistory ?? []);
        const currentStatus =
          hostAgent?.currentStatus ??
          statusHistory.at(-1)?.text ??
          childSt?.latestThinking ??
          null;

        agents.push({
          kind: "agent",
          itemId: task.itemId,
          description: task.description || rec?.description || delegation?.label || task.itemId,
          taskType: task.taskType,
          taskStatus: task.taskStatus,
          stoppable: task.stoppable,
          startedAt: rec?.startedAt ?? delegation?.startedAt ?? null,
          model,
          modelLabel,
          effort: hostAgent?.effort ?? null,
          agentType: hostAgent?.agentType ?? null,
          agentName: hostAgent?.agentName ?? null,
          contextTokens,
          contextWindow,
          contextPercent,
          outputTokens: hostAgent?.outputTokens ?? null,
          thinkingTokens: hostAgent?.thinkingTokens ?? null,
          steps,
          stepsSource,
          stepsDone,
          stepsTotal,
          currentStep,
          currentStatus,
          statusHistory,
          toolCount: Math.max(hostAgent?.toolCount ?? 0, childSt?.toolCount ?? 0),
          lastActivityAt: hostAgent?.lastActivityAt ?? childSt?.lastAt ?? null,
        });
      } else {
        const cmdRec = parentId ? index.commands.get(parentId) : undefined;
        const hostCmd: HostCommandInspect | null =
          inspected?.kind === "command" ? inspected : null;

        let startedBy: string | null = "Main agent";
        if (cmdRec?.parentToolCallId) {
          const parentDelegation = index.delegations.get(cmdRec.parentToolCallId);
          if (parentDelegation) startedBy = `Subagent: ${parentDelegation.label}`;
        }

        const description =
          task.description || rec?.description || "Background command";
        const purpose = resolveCommandPurpose(index, cmdRec, description);
        const startedAt = rec?.startedAt ?? cmdRec?.startedAt ?? null;
        const lastOutputAt = hostCmd?.lastOutputAt ?? null;
        const referenceTs = lastOutputAt ?? startedAt;
        const silentMs = referenceTs !== null ? Math.max(0, fetchedAt - referenceTs) : null;
        const isStale = silentMs !== null && silentMs >= staleThresholdMs;

        commands.push({
          kind: "command",
          itemId: task.itemId,
          description,
          purpose,
          taskType: task.taskType,
          taskStatus: task.taskStatus,
          stoppable: task.stoppable,
          startedAt,
          command: cmdRec?.command || null,
          cwd: cmdRec?.cwd ?? envMeta.workspacePath,
          startedBy,
          outputFile: rec?.outputFile ?? cmdRec?.outputFile ?? null,
          outputTail: hostCmd?.outputTail ?? [],
          outputBytes: hostCmd?.outputBytes ?? null,
          lastOutputAt,
          silentMs,
          isStale,
          killedMarker: hostCmd?.killedMarker ?? false,
        });
      }
    }

    agents.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));
    commands.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));

    const tasks: TrayTask[] = [...agents, ...commands];
    return {
      threadId,
      fetchedAt,
      staleThresholdMs,
      hideNativeTray: currentSettings.hideNativeTray,
      maxHeightPercent: currentSettings.maxHeightPercent,
      tasks,
    };
  }

  async function stopBackgroundTask(
    threadId: string,
    itemId: string,
  ): Promise<{ ok: boolean; detail: string }> {
    await bb.sdk.threads.experimental_backgroundTasks.stop({ threadId, itemId });
    bb.rpc.experimental_invalidate([`thread:${threadId}`]);
    bb.realtime.publish("thread-updated", { threadId });
    return { ok: true, detail: `Stopped background task ${itemId}.` };
  }

  // ------------------------------------------------------------------ RPC

  bb.rpc.register(rpcContract, {
    threadSnapshot({ threadId }, { experimental_signal }) {
      return buildSnapshot(threadId, experimental_signal);
    },
    stopTask({ threadId, itemId }) {
      return stopBackgroundTask(threadId, itemId);
    },
    settings() {
      return cachedSettings;
    },
  });

  bb.http.route("GET", "/settings", () => Response.json(cachedSettings));

  // ------------------------------------------------------------------ events

  function scheduleThreadRefresh(threadId: string): void {
    if (debounceTimers.has(threadId)) return;
    const timer = setTimeout(() => {
      debounceTimers.delete(threadId);
      bb.rpc.experimental_invalidate([`thread:${threadId}`]);
      bb.realtime.publish("thread-updated", { threadId });
    }, REALTIME_DEBOUNCE_MS);
    debounceTimers.set(threadId, timer);
  }

  bb.events.on("experimental_thread.events", ({ thread }) => {
    if (
      thread.activeBackgroundAgentCount > 0 ||
      thread.status === "active" ||
      trackedActiveThreads.has(thread.id)
    ) {
      scheduleThreadRefresh(thread.id);
    }
  });

  bb.events.on("thread.deleted", ({ thread }) => {
    eventCache.delete(thread.id);
    envCache.delete(thread.id);
    contextWindowCache.delete(thread.id);
    trackedActiveThreads.delete(thread.id);
  });

  // ------------------------------------------------------------------ CLI

  bb.cli.register(
    defineCli({
      name: "background-tray",
      summary: "Inspect and stop running background agents and commands in a BB thread",
      commands: {
        list: cliCommand({
          summary:
            "List running subagents and background commands with model, context, steps, purpose, and silence time",
          options: {
            thread: {
              type: "string",
              aliases: ["thread-id"],
              description: "Thread ID (defaults to the current thread)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const threadId = input.options.thread ?? ctx.threadId;
            if (!threadId) {
              throw new PluginCliError("Missing thread ID.", {
                code: "missing_thread_id",
                hint: "Pass --thread <thread-id> or run inside a BB thread.",
              });
            }
            const snapshot = await buildSnapshot(threadId, ctx.signal);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? `${JSON.stringify(snapshot, null, 2)}\n`
                : `${renderCliSummary(snapshot)}\n`,
            };
          },
        }),
        stop: cliCommand({
          summary: "Stop one running background command or subagent by itemId",
          positionals: [
            { name: "itemId", description: "Background task itemId from `list`", required: true },
          ],
          options: {
            thread: {
              type: "string",
              aliases: ["thread-id"],
              description: "Thread ID (defaults to the current thread)",
            },
            json: { type: "boolean", description: "Emit machine-readable JSON" },
          },
          async run(input, ctx) {
            const threadId = input.options.thread ?? ctx.threadId;
            if (!threadId) {
              throw new PluginCliError("Missing thread ID.", {
                code: "missing_thread_id",
                hint: "Pass --thread <thread-id> or run inside a BB thread.",
              });
            }
            const result = await stopBackgroundTask(threadId, input.positionals.itemId);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? `${JSON.stringify(result, null, 2)}\n`
                : `${result.detail}\n`,
            };
          },
        }),
      },
    }),
  );

  // ------------------------------------------------------------------ agent tools & instructions

  bb.agents.registerTool({
    name: "background_tray_progress",
    description:
      "Report your plan's step progress so the user sees a live checklist and progress bar for this subagent in Background Tray. Call it with all 3-6 steps at the start, then again after each step (finished steps `completed`, the current one `in_progress`). Works for any agent provider.",
    presentation: {
      label: {
        pending: "Updating task progress",
        completed: "Updated task progress",
      },
      suppress: true,
    },
    parameters: z
      .object({
        steps: z
          .array(
            z.object({
              title: z.string().min(1).max(160),
              status: z.enum(["completed", "in_progress", "pending"]),
              activeForm: z.string().max(160).optional(),
            }),
          )
          .min(1)
          .max(12),
        note: z.string().max(240).optional(),
        task: z
          .string()
          .max(160)
          .optional()
          .describe(
            "Optional: your task's short description as the lead agent named it, so the tray can tell parallel subagents apart.",
          ),
      })
      .strict(),
    async execute({ steps, note, task }, { threadId }) {
      directReports.set(threadId, {
        steps: steps.map((s) => ({
          content: s.title,
          activeForm: s.activeForm ?? null,
          status: s.status,
        })),
        note: note ?? null,
        task: task ?? null,
        at: Date.now(),
      });
      const done = steps.filter((s) => s.status === "completed").length;
      scheduleThreadRefresh(threadId);
      return `Progress recorded: ${done}/${steps.length} steps completed.`;
    },
  });

  bb.agents.registerTool({
    name: "background_tray_list",
    description:
      "List running background commands and subagents in this thread, including each command's description, purpose, full shell line, who started it, silence duration, stale flag, last output lines, and itemId.",
    presentation: {
      label: {
        pending: "Checking background tasks",
        completed: "Checked background tasks",
      },
      suppress: true,
    },
    parameters: z.object({}).strict(),
    async execute(_args, { threadId, signal }) {
      const snapshot = await buildSnapshot(threadId, signal);
      return renderCliSummary(snapshot);
    },
  });

  bb.agents.registerTool({
    name: "background_tray_stop",
    description:
      "Cleanly stop one running background command or subagent in this thread by itemId (obtained from background_tray_list). Do not stop dev servers the user asked to keep running.",
    presentation: {
      label: {
        pending: "Stopping background task",
        completed: "Stopped background task",
      },
    },
    parameters: z
      .object({
        itemId: z.string().min(1).describe("The itemId returned by background_tray_list"),
      })
      .strict(),
    async execute({ itemId }, { threadId }) {
      const result = await stopBackgroundTask(threadId, itemId);
      return result.detail;
    },
  });

  bb.agents.contributeInstructions(() => {
    if (!cachedSettings.stepInstructions) return null;
    return STEP_INSTRUCTIONS_TEXT;
  });

  bb.onDispose(() => {
    for (const timer of debounceTimers.values()) clearTimeout(timer);
    debounceTimers.clear();
    eventCache.clear();
    envCache.clear();
    contextWindowCache.clear();
    trackedActiveThreads.clear();
  });
}
