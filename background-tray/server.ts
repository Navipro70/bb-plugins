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
  type ActivityEntry,
  type HostAgentInspect,
  type HostCommandInspect,
  type HostInspectResult,
  type HostTaskRequest,
  type TrayAgentTask,
  type TrayCommandTask,
  type TraySettings,
  type TraySnapshot,
  type TrayTask,
} from "./src/contract.js";
import {
  estimateContextWindow,
  extractModelHintFromDetail,
  extractOutputFilePath,
  formatModelLabel,
  isAgentTaskType,
  summarizeSteps,
  summarizeToolUse,
} from "./src/parse.js";

export { rpcContract };
export type {
  ActivityEntry,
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
const MAX_RECENT_ACTIVITY = 6;

const STEP_INSTRUCTIONS_TEXT = [
  "Background Tray progress & cleanup conventions:",
  "- When launching a non-trivial subagent, include a brief numbered step list (3-6 steps) in its prompt and instruct it to track those steps with TodoWrite (or TaskCreate/TaskUpdate) as it progresses.",
  "- Inside a subagent, keep your current step marked `in_progress` and finished steps `completed` via TodoWrite / TaskCreate so progress stays visible.",
  "- Before finishing a turn or if a background command appears stuck, use `background_tray_list` (or `bb background-tray list`) to inspect active background commands (full command, silence time, latest output) and stop obsolete or hung ones cleanly with `background_tray_stop`. Never stop dev servers the user asked to keep running.",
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
  command: string;
  cwd: string | null;
  parentToolCallId: string | null;
  outputFile: string | null;
  startedAt: number | null;
}

interface BackgroundTaskRecord {
  itemId: string;
  familyId: string | null;
  taskType: string;
  description: string;
  parentToolCallId: string | null;
  outputFile: string | null;
  startedAt: number | null;
}

interface ChildActivityRecord {
  toolCount: number;
  recent: ActivityEntry[];
  lastAt: number | null;
}

interface ThreadEventIndex {
  lastSeq: number;
  initialized: boolean;
  providerThreadId: string | null;
  delegations: Map<string, DelegationRecord>;
  commands: Map<string, CommandRecord>;
  backgroundTasks: Map<string, BackgroundTaskRecord>;
  childActivity: Map<string, ChildActivityRecord>;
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
    childActivity: new Map(),
  };
}

function summarizeTimelineItem(item: Record<string, unknown>): ActivityEntry | null {
  const type = strOrNull(item.type);
  if (!type) return null;
  if (type === "commandExecution") {
    const cmd = strOrNull(item.command);
    return {
      tool: "Bash",
      summary: cmd ? summarizeToolUse("Bash", { command: cmd }) : "Shell command",
      at: null,
    };
  }
  if (type === "toolCall" || type === "mcpToolCall") {
    const tool = strOrNull(item.tool) ?? strOrNull(item.name) ?? "Tool";
    const summary = summarizeToolUse(tool, item.arguments ?? item.input);
    return { tool, summary, at: null };
  }
  if (type === "fileChange") {
    const path = strOrNull(item.path) ?? strOrNull(item.filePath);
    return {
      tool: "Edit",
      summary: path ? summarizeToolUse("Edit", { file_path: path }) : "Edit file",
      at: null,
    };
  }
  if (type === "reasoning") {
    const content = Array.isArray(item.content) ? item.content.find((x) => typeof x === "string") : null;
    if (typeof content === "string" && content.trim() !== "") {
      const oneLine = content.replace(/\s+/g, " ").trim();
      return {
        tool: "Thinking",
        summary: oneLine.length <= 72 ? oneLine : `${oneLine.slice(0, 71)}…`,
        at: null,
      };
    }
  }
  return null;
}

function ingestEventRow(index: ThreadEventIndex, row: { seq: number; createdAt: number; type: string; data: unknown }): void {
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
    const parentToolCallId = strOrNull(item.parentToolCallId) ?? existing?.parentToolCallId ?? null;
    index.commands.set(itemId, {
      id: itemId,
      command: strOrNull(item.command) ?? existing?.command ?? "",
      cwd: strOrNull(item.cwd) ?? existing?.cwd ?? null,
      parentToolCallId,
      outputFile,
      startedAt: existing?.startedAt ?? (row.type === "item/started" ? row.createdAt : null),
    });
    // Also record as child activity if spawned by a subagent.
    if (parentToolCallId && row.type === "item/started") {
      recordChildActivity(index, parentToolCallId, item, row.createdAt);
    }
    return;
  }

  if (itemType === "backgroundTask") {
    const existing = index.backgroundTasks.get(itemId);
    const presentation = asRecord(item.presentation);
    const parentToolCallId = strOrNull(item.parentToolCallId) ?? existing?.parentToolCallId ?? null;
    const outputFile =
      strOrNull(item.outputFile) ??
      extractOutputFilePath(strOrNull(item.summary)) ??
      existing?.outputFile ??
      null;
    index.backgroundTasks.set(itemId, {
      itemId,
      familyId: strOrNull(item.familyId) ?? existing?.familyId ?? null,
      taskType: strOrNull(item.taskType) ?? existing?.taskType ?? "local_bash",
      description:
        strOrNull(item.description) ??
        strOrNull(presentation?.title) ??
        existing?.description ??
        itemId,
      parentToolCallId,
      outputFile,
      startedAt: existing?.startedAt ?? (row.type === "item/started" ? row.createdAt : null),
    });
    return;
  }

  const parentToolCallId = strOrNull(item.parentToolCallId);
  if (parentToolCallId && (row.type === "item/started" || row.type === "item/completed")) {
    recordChildActivity(index, parentToolCallId, item, row.createdAt);
  }
}

function recordChildActivity(
  index: ThreadEventIndex,
  parentToolCallId: string,
  item: Record<string, unknown>,
  createdAt: number,
): void {
  const entry = summarizeTimelineItem(item);
  if (!entry) return;
  let record = index.childActivity.get(parentToolCallId);
  if (!record) {
    record = { toolCount: 0, recent: [], lastAt: null };
    index.childActivity.set(parentToolCallId, record);
  }
  if (entry.tool !== "Thinking") {
    record.toolCount += 1;
  }
  entry.at = createdAt;
  record.lastAt = createdAt;
  const last = record.recent.at(-1);
  if (!last || last.tool !== entry.tool || last.summary !== entry.summary) {
    record.recent.push(entry);
    if (record.recent.length > MAX_RECENT_ACTIVITY) record.recent.shift();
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
        task.stepsTotal > 0
          ? `steps ${task.stepsDone}/${task.stepsTotal}${task.currentStep ? ` (${task.currentStep})` : ""}`
          : task.currentAction
            ? `now: ${task.currentAction}`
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
        "Add short instructions telling lead agents and subagents to track multi-step work via TodoWrite/TaskCreate and clean up stale background commands.",
      default: true,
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

  function getEventIndex(threadId: string): ThreadEventIndex {
    let index = eventCache.get(threadId);
    if (index) {
      // Refresh LRU position.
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
      // Backfill newest relevant events until every active task is correlated (bounded).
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
        // Stop as soon as every active task and its parent command/delegation are seen.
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

    // Incremental forward catch-up from lastSeq.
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

    // Build host inspection batch.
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

    for (const task of backgroundTasks) {
      const rec = index.backgroundTasks.get(task.itemId);
      const parentId = rec?.parentToolCallId ?? null;
      const inspected = inspectedById.get(task.itemId);

      if (isAgentTaskType(task.taskType)) {
        const delegation = parentId ? index.delegations.get(parentId) : undefined;
        const childAct = parentId ? index.childActivity.get(parentId) : undefined;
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

        const steps = hostAgent?.steps ?? [];
        const { stepsDone, stepsTotal, currentStep } = summarizeSteps(steps);
        const recentActivity =
          hostAgent && hostAgent.recentActivity.length > 0
            ? hostAgent.recentActivity
            : (childAct?.recent ?? []);
        const latestActivity = recentActivity.at(-1) ?? null;
        const currentAction = latestActivity
          ? `${latestActivity.tool}: ${latestActivity.summary}`
          : null;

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
          stepsDone,
          stepsTotal,
          currentStep,
          currentAction,
          toolCount: Math.max(hostAgent?.toolCount ?? 0, childAct?.toolCount ?? 0),
          recentActivity,
          lastActivityAt: hostAgent?.lastActivityAt ?? childAct?.lastAt ?? null,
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

        const startedAt = rec?.startedAt ?? cmdRec?.startedAt ?? null;
        const lastOutputAt = hostCmd?.lastOutputAt ?? null;
        const referenceTs = lastOutputAt ?? startedAt;
        const silentMs = referenceTs !== null ? Math.max(0, fetchedAt - referenceTs) : null;
        const isStale = silentMs !== null && silentMs >= staleThresholdMs;

        commands.push({
          kind: "command",
          itemId: task.itemId,
          description: task.description || rec?.description || cmdRec?.command || task.itemId,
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

    // Oldest running tasks first, agents above commands.
    agents.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));
    commands.sort((a, b) => (a.startedAt ?? Infinity) - (b.startedAt ?? Infinity));

    const tasks: TrayTask[] = [...agents, ...commands];
    return {
      threadId,
      fetchedAt,
      staleThresholdMs,
      hideNativeTray: currentSettings.hideNativeTray,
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

  // Read-only settings endpoint for the content script (which has no React hooks).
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
          summary: "List running subagents and background commands with model, context, steps, and silence time",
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
    name: "background_tray_list",
    description:
      "List running background commands and subagents in this thread, including each command's full shell line, who started it, silence duration, stale flag, last output lines, and itemId.",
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
