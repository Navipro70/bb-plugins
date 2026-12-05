// Composer banner component: renders running background agents (model, effort,
// context %, steps, live activity) and background commands (full command,
// origin, live output tail, silence/stale indicator) with inline Stop controls.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_showErrorToast,
  useComposer,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
  useSettings,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type {
  rpcContract,
  TrayAgentTask,
  TrayCommandTask,
  TraySnapshot,
} from "../../server";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  formatBytes,
  formatElapsed,
  formatHeaderTitle,
  formatQuiet,
  formatTokens,
} from "./format";
import { notifyHideNativeSetting } from "./hide-native";

const ACTIVE_POLL_MS = 2_500;
const CLOCK_TICK_MS = 1_000;

function contextToneClass(percent: number | null): string {
  if (percent === null) return "text-muted-foreground";
  if (percent >= 85) return "text-destructive";
  if (percent >= 70) return "text-amber-500";
  return "text-muted-foreground";
}

function AgentRow({
  task,
  now,
  expanded,
  stopping,
  onToggle,
  onStop,
}: {
  task: TrayAgentTask;
  now: number;
  expanded: boolean;
  stopping: boolean;
  onToggle: () => void;
  onStop: () => void;
}) {
  const modelAndEffort = [task.modelLabel ?? task.model, task.effort]
    .filter(Boolean)
    .join(" · ");
  const elapsed = formatElapsed(task.startedAt, now);
  const lastActiveAgo =
    task.lastActivityAt !== null ? formatQuiet(Math.max(0, now - task.lastActivityAt)) : null;

  return (
    <div className="bt-row border-t border-border/50 first:border-t-0">
      <div className="flex min-h-8 min-w-0 items-center gap-1.5 px-2.5 py-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="bt-row-toggle flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors"
        >
          <Icon
            name={expanded ? "ChevronDown" : "ChevronRight"}
            className="size-3 shrink-0 text-muted-foreground/70"
            aria-hidden
          />
          <Icon
            name="UserRoundPlus"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span
            className="min-w-0 shrink truncate font-medium text-foreground"
            title={task.description}
          >
            {task.description}
          </span>
          {task.stepsTotal > 0 && (
            <span
              className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] text-primary tabular-nums"
              title={
                task.currentStep
                  ? `Step ${task.stepsDone}/${task.stepsTotal}: ${task.currentStep}`
                  : `${task.stepsDone} of ${task.stepsTotal} steps done`
              }
            >
              {task.stepsDone}/{task.stepsTotal}
            </span>
          )}
          {(task.currentStep ?? task.currentAction) && (
            <span
              className="hidden min-w-0 flex-1 truncate text-muted-foreground sm:inline"
              title={task.currentStep ?? task.currentAction ?? undefined}
            >
              · {task.currentStep ?? task.currentAction}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums">
          {modelAndEffort && (
            <span
              className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-foreground/85"
              title={`Model: ${task.model ?? "unknown"}${task.effort ? ` · Reasoning: ${task.effort}` : ""}`}
            >
              {modelAndEffort}
            </span>
          )}
          {task.contextTokens !== null && (
            <span
              className={cn(
                "rounded bg-muted/50 px-1.5 py-0.5 font-mono text-[11px]",
                contextToneClass(task.contextPercent),
              )}
              title={`Context: ${formatTokens(task.contextTokens)}${task.contextWindow ? ` / ${formatTokens(task.contextWindow)}` : ""}${task.contextPercent !== null ? ` (${task.contextPercent}%)` : ""}`}
            >
              {formatTokens(task.contextTokens)}
              {task.contextPercent !== null ? ` ${task.contextPercent}%` : ""}
            </span>
          )}
          {elapsed && <span className="text-muted-foreground">{elapsed}</span>}
          {task.stoppable && (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
              <button
                type="button"
                disabled={stopping}
                onClick={(event) => {
                  event.stopPropagation();
                  onStop();
                }}
                aria-label={`Stop background agent: ${task.description}`}
                className="bt-stop-btn cursor-pointer rounded-sm text-muted-foreground transition-colors disabled:opacity-50"
              >
                {stopping ? "Stopping…" : "Stop"}
              </button>
            </>
          )}
        </div>
      </div>

      {expanded && (
        <div className="flex flex-col gap-2 border-t border-border/40 bg-muted/20 px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {task.agentName && (
              <span>
                Agent: <span className="font-mono text-foreground">{task.agentName}</span>
                {task.agentType ? ` (${task.agentType})` : ""}
              </span>
            )}
            {task.model && (
              <span>
                Model: <span className="font-mono text-foreground">{task.model}</span>
              </span>
            )}
            {task.effort && (
              <span>
                Reasoning: <span className="font-mono text-foreground">{task.effort}</span>
              </span>
            )}
            {task.contextTokens !== null && (
              <span>
                Context:{" "}
                <span className={cn("font-mono", contextToneClass(task.contextPercent))}>
                  {formatTokens(task.contextTokens)}
                  {task.contextWindow ? ` / ${formatTokens(task.contextWindow)}` : ""}
                  {task.contextPercent !== null ? ` (${task.contextPercent}%)` : ""}
                </span>
              </span>
            )}
            {task.outputTokens !== null && (
              <span>
                Out: <span className="font-mono text-foreground">{formatTokens(task.outputTokens)}</span>
                {task.thinkingTokens !== null
                  ? ` (thinking ${formatTokens(task.thinkingTokens)})`
                  : ""}
              </span>
            )}
            <span>
              Tools: <span className="font-mono text-foreground">{task.toolCount}</span>
            </span>
            {lastActiveAgo && <span>Last activity: {lastActiveAgo} ago</span>}
          </div>

          {task.steps.length > 0 && (
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-muted-foreground">
                <span className="font-medium text-foreground/85">
                  Steps ({task.stepsDone}/{task.stepsTotal})
                </span>
                <div className="h-1 w-24 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{
                      width: `${Math.round((task.stepsDone / Math.max(1, task.stepsTotal)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
              <ul className="flex flex-col gap-0.5">
                {task.steps.map((step, idx) => (
                  <li
                    key={`${idx}-${step.content}`}
                    className={cn(
                      "flex items-start gap-1.5",
                      step.status === "completed" && "text-muted-foreground line-through opacity-75",
                      step.status === "in_progress" && "font-medium text-foreground",
                      step.status === "pending" && "text-muted-foreground",
                    )}
                  >
                    <span className="mt-0.5 shrink-0" aria-hidden>
                      {step.status === "completed"
                        ? "✓"
                        : step.status === "in_progress"
                          ? "●"
                          : "○"}
                    </span>
                    <span className="min-w-0 break-words">
                      {step.status === "in_progress" && step.activeForm
                        ? step.activeForm
                        : step.content}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {task.recentActivity.length > 0 && (
            <div className="flex flex-col gap-0.5">
              <span className="font-medium text-foreground/85">Recent activity</span>
              <ul className="flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
                {task.recentActivity.map((entry, idx) => (
                  <li key={`${idx}-${entry.tool}-${entry.summary}`} className="flex min-w-0 gap-1.5">
                    <span className="shrink-0 text-foreground/80">{entry.tool}</span>
                    <span className="min-w-0 flex-1 truncate">{entry.summary}</span>
                    {entry.at !== null && (
                      <span className="shrink-0 tabular-nums opacity-70">
                        {formatQuiet(Math.max(0, now - entry.at))} ago
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {task.steps.length === 0 && task.recentActivity.length === 0 && (
            <p className="text-muted-foreground">Starting up — waiting for first tool call…</p>
          )}
        </div>
      )}
    </div>
  );
}

function CommandRow({
  task,
  now,
  expanded,
  stopping,
  onToggle,
  onStop,
}: {
  task: TrayCommandTask;
  now: number;
  expanded: boolean;
  stopping: boolean;
  onToggle: () => void;
  onStop: () => void;
}) {
  const elapsed = formatElapsed(task.startedAt, now);
  const referenceTs = task.lastOutputAt ?? task.startedAt;
  const liveSilentMs = referenceTs !== null ? Math.max(0, now - referenceTs) : task.silentMs;
  const quietLabel = formatQuiet(liveSilentMs);

  const handleCopyCommand = async () => {
    if (!task.command) return;
    const copied = await experimental_copyToClipboard({ text: task.command });
    if (copied) toast.success("Command copied");
    else toast.error("Failed to copy command");
  };

  return (
    <div className="bt-row border-t border-border/50 first:border-t-0">
      <div className="flex min-h-8 min-w-0 items-center gap-1.5 px-2.5 py-1">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="bt-row-toggle flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors"
        >
          <Icon
            name={expanded ? "ChevronDown" : "ChevronRight"}
            className="size-3 shrink-0 text-muted-foreground/70"
            aria-hidden
          />
          <Icon name="Terminal" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span
            className="min-w-0 shrink truncate font-medium text-foreground"
            title={task.command ?? task.description}
          >
            {task.description}
          </span>
          {task.command && task.command !== task.description && (
            <span
              className="hidden min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground sm:inline"
              title={task.command}
            >
              · {task.command}
            </span>
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums">
          {task.killedMarker ? (
            <span className="rounded bg-destructive/15 px-1.5 py-0.5 font-mono text-[11px] text-destructive">
              killed
            </span>
          ) : task.isStale && quietLabel ? (
            <span
              className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px] text-amber-500"
              title={`No new output for ${quietLabel} — may be waiting or stuck`}
            >
              quiet {quietLabel}
            </span>
          ) : null}
          {elapsed && <span className="text-muted-foreground">{elapsed}</span>}
          {task.stoppable && (
            <>
              <span aria-hidden className="text-muted-foreground/50">
                ·
              </span>
              <button
                type="button"
                disabled={stopping}
                onClick={(event) => {
                  event.stopPropagation();
                  onStop();
                }}
                aria-label={`Stop background command: ${task.description}`}
                className="bt-stop-btn cursor-pointer rounded-sm text-muted-foreground transition-colors disabled:opacity-50"
              >
                {stopping ? "Stopping…" : "Stop"}
              </button>
            </>
          )}
        </div>
      </div>

      {expanded && (
        <div className="flex flex-col gap-2 border-t border-border/40 bg-muted/20 px-4 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {task.startedBy && (
              <span>
                Origin: <span className="text-foreground">{task.startedBy}</span>
              </span>
            )}
            {quietLabel && (
              <span className={task.isStale ? "font-medium text-amber-500" : undefined}>
                {task.lastOutputAt !== null
                  ? `Last output: ${quietLabel} ago`
                  : `No output yet (${quietLabel})`}
              </span>
            )}
            {task.outputBytes !== null && (
              <span>Output size: {formatBytes(task.outputBytes)}</span>
            )}
          </div>

          {task.command && (
            <div className="flex items-start gap-2 rounded-md border border-border/60 bg-background/70 px-2 py-1.5">
              <code className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground">
                {task.command}
              </code>
              <button
                type="button"
                onClick={() => void handleCopyCommand()}
                className="bt-copy-btn shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors"
                title="Copy full command"
              >
                Copy
              </button>
            </div>
          )}

          {task.outputTail.length > 0 ? (
            <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-background/60 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
              {task.outputTail.join("\n")}
            </pre>
          ) : (
            <p className="text-muted-foreground">No output written yet.</p>
          )}
        </div>
      )}
    </div>
  );
}

function ThreadBackgroundTray({ threadId }: { threadId: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const { values: settingsValues } = useSettings();
  const connectionState = useRealtimeConnectionState();

  const [snapshot, setSnapshot] = useState<TraySnapshot | null>(null);
  const [trayOpen, setTrayOpen] = useState(true);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());
  const [stoppingIds, setStoppingIds] = useState<Set<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const reqVersion = useRef(0);
  const hadConnected = useRef(false);

  // Keep the content script's hide-native CSS synced whenever Settings changes.
  const hideNativeSetting = settingsValues?.hideNativeTray;
  useEffect(() => {
    if (typeof hideNativeSetting === "boolean") {
      notifyHideNativeSetting(hideNativeSetting);
    }
  }, [hideNativeSetting]);

  const fetchSnapshot = useCallback(async () => {
    const version = ++reqVersion.current;
    try {
      const next = await rpc.call("threadSnapshot", { threadId });
      if (version === reqVersion.current) {
        setSnapshot(next);
        notifyHideNativeSetting(next.hideNativeTray);
      }
    } catch {
      // Keep the last snapshot on transient fetch error; next tick reconciles.
    }
  }, [rpc, threadId]);

  // Reset per-thread local state and load once when switching threads.
  useEffect(() => {
    setSnapshot(null);
    setExpandedRows(new Set());
    setStoppingIds(new Set());
    void fetchSnapshot();
  }, [threadId, fetchSnapshot]);

  // Reconcile after realtime reconnects.
  useEffect(() => {
    if (connectionState === "connected") {
      if (hadConnected.current) void fetchSnapshot();
      hadConnected.current = true;
    }
  }, [connectionState, fetchSnapshot]);

  const tasks = snapshot?.tasks ?? [];
  const hasTasks = tasks.length > 0;

  // Poll while at least one background task is running (for live context/output/silence).
  useEffect(() => {
    if (!hasTasks) return;
    const timer = window.setInterval(() => {
      void fetchSnapshot();
    }, ACTIVE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [hasTasks, fetchSnapshot]);

  // Instant refresh on server realtime signal for this thread.
  useRealtime("thread-updated", (payload) => {
    if (
      payload &&
      typeof payload === "object" &&
      (payload as { threadId?: unknown }).threadId === threadId
    ) {
      void fetchSnapshot();
    }
  });

  useRealtime("settings-changed", (payload) => {
    if (payload && typeof payload === "object") {
      const hide = (payload as { hideNativeTray?: unknown }).hideNativeTray;
      if (typeof hide === "boolean") notifyHideNativeSetting(hide);
    }
    if (hasTasks) void fetchSnapshot();
  });

  // Tick elapsed timers once per second only while tasks are visible.
  useEffect(() => {
    if (!hasTasks) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, [hasTasks]);

  const toggleRow = (itemId: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const handleStop = async (itemId: string) => {
    setStoppingIds((prev) => new Set(prev).add(itemId));
    try {
      await rpc.call("stopTask", { threadId, itemId });
      await fetchSnapshot();
    } catch (error) {
      experimental_showErrorToast({
        error,
        fallbackMessage: "Failed to stop background task.",
      });
    } finally {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(itemId);
        return next;
      });
    }
  };

  if (tasks.length === 0) return null;

  const agentCount = tasks.filter((t) => t.kind === "agent").length;
  const commandCount = tasks.length - agentCount;
  const staleCommands = tasks.filter((t): t is TrayCommandTask => t.kind === "command" && t.isStale);
  const headerTitle = formatHeaderTitle(agentCount, commandCount);
  const headerIcon = agentCount > 0 ? "UserRoundPlus" : "Terminal";
  const oldestStaleMs =
    staleCommands.length > 0
      ? Math.max(
          ...staleCommands.map((c) => {
            const ref = c.lastOutputAt ?? c.startedAt;
            return ref !== null ? Math.max(0, now - ref) : (c.silentMs ?? 0);
          }),
        )
      : null;

  return (
    <section
      data-bt-card="true"
      aria-label="Background tray"
      className="bt-card w-full overflow-hidden rounded-xl border border-border/80 bg-card/85 text-xs text-foreground shadow-xs"
    >
      <button
        type="button"
        onClick={() => setTrayOpen((open) => !open)}
        aria-expanded={trayOpen}
        className="bt-header flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 px-3 py-1.5 text-left transition-colors"
      >
        <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden />
        <Icon name={headerIcon} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{headerTitle}</span>
        {staleCommands.length > 0 && oldestStaleMs !== null && (
          <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px] text-amber-500">
            {staleCommands.length} quiet {formatQuiet(oldestStaleMs)}
          </span>
        )}
        <Icon
          name={trayOpen ? "ChevronUp" : "ChevronDown"}
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
      </button>

      {trayOpen && (
        <div className="border-t border-border/60">
          {tasks.map((task) =>
            task.kind === "agent" ? (
              <AgentRow
                key={task.itemId}
                task={task}
                now={now}
                expanded={expandedRows.has(task.itemId)}
                stopping={stoppingIds.has(task.itemId)}
                onToggle={() => toggleRow(task.itemId)}
                onStop={() => void handleStop(task.itemId)}
              />
            ) : (
              <CommandRow
                key={task.itemId}
                task={task}
                now={now}
                expanded={expandedRows.has(task.itemId)}
                stopping={stoppingIds.has(task.itemId)}
                onToggle={() => toggleRow(task.itemId)}
                onStop={() => void handleStop(task.itemId)}
              />
            ),
          )}
        </div>
      )}
    </section>
  );
}

export function BackgroundTrayBanner() {
  const { scope } = useComposer();
  if (scope.kind !== "thread") return null;
  return <ThreadBackgroundTray threadId={scope.threadId} />;
}
