// Composer banner component: renders running background agents (model, effort,
// context %, numbered plan steps with visual progress bar, human status) and
// background commands (what & why first, quiet/stale status, shell command
// tucked behind a toggle) with inline Stop controls.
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
  clampMaxHeightPercent,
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

  // An inferred plan shows progress like a live one, labelled as an estimate.
  const isInferredPlan = task.stepsSource === "inferred" && task.stepsTotal > 0;
  const isLivePlan = (task.stepsSource === "live" || isInferredPlan) && task.stepsTotal > 0;
  const isBriefPlan = task.stepsSource === "brief" && task.stepsTotal > 0;
  const progressPct = isLivePlan
    ? Math.round((task.stepsDone / Math.max(1, task.stepsTotal)) * 100)
    : 0;
  const inlineSummary = isLivePlan ? (task.currentStep ?? task.currentStatus) : task.currentStatus;

  return (
    <div className="bt-row border-t border-border/50 first:border-t-0">
      <div
        className={cn(
          "flex min-h-8 min-w-0 items-center gap-1.5 px-2.5 py-1",
          expanded && "bt-row-header-sticky border-b border-border/40",
        )}
      >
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
          {isLivePlan && (
            <span
              className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] text-primary tabular-nums"
              title={`${
                task.currentStep
                  ? `Step ${task.stepsDone}/${task.stepsTotal}: ${task.currentStep}`
                  : `${task.stepsDone} of ${task.stepsTotal} steps done`
              }${isInferredPlan ? " (estimated from activity)" : ""}`}
            >
              {task.stepsDone}/{task.stepsTotal}
            </span>
          )}
          {!isLivePlan && isBriefPlan && (
            <span
              className="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums"
              title={`${task.stepsTotal} planned steps in brief`}
            >
              {task.stepsTotal} steps
            </span>
          )}
          {inlineSummary && (
            <span
              className="hidden min-w-0 flex-1 truncate text-muted-foreground sm:inline"
              title={inlineSummary}
            >
              · {inlineSummary}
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
        <div className="flex flex-col gap-2.5 bg-muted/20 px-4 py-2.5 text-[11px]">
          {/* Plan & visual step progress */}
          {task.steps.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {isLivePlan
                    ? `Plan · ${task.stepsDone} of ${task.stepsTotal} done`
                    : `Plan from brief · ${task.stepsTotal} steps`}
                </span>
                {isInferredPlan ? (
                  <span
                    className="text-muted-foreground"
                    title="The subagent has not called background_tray_progress; progress is guessed from the files and commands it touched."
                  >
                    Estimated from activity · {progressPct}%
                  </span>
                ) : isLivePlan ? (
                  <span className="font-mono text-[11px] font-medium text-foreground/85 tabular-nums">
                    {progressPct}%
                  </span>
                ) : (
                  <span className="text-muted-foreground">Live step status not reported yet</span>
                )}
              </div>

              {isLivePlan && (
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-300",
                      progressPct >= 100 ? "bg-emerald-500" : "bg-primary",
                    )}
                    style={{ width: `${Math.max(progressPct, task.stepsDone > 0 ? 6 : 0)}%` }}
                  />
                </div>
              )}

              <ol className="flex flex-col gap-1 pt-0.5">
                {task.steps.map((step, idx) => {
                  const isDone = isLivePlan && step.status === "completed";
                  const isCurrent = isLivePlan && step.status === "in_progress";
                  const label = isCurrent && step.activeForm ? step.activeForm : step.content;

                  return (
                    <li
                      key={`${idx}-${step.content}`}
                      className={cn(
                        "flex items-center gap-2 rounded-md px-2 py-1 transition-colors",
                        isCurrent && "border border-amber-500/30 bg-amber-500/10 text-foreground",
                        isDone && "text-muted-foreground",
                        !isCurrent && !isDone && "text-foreground/80",
                      )}
                    >
                      <span
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-full text-[10px]",
                          isDone && "bg-emerald-500/15 text-emerald-500",
                          isCurrent && "bg-amber-500/20 text-amber-500",
                          !isDone && !isCurrent && "bg-muted text-muted-foreground",
                        )}
                        aria-hidden
                      >
                        {isDone ? "✓" : isCurrent ? "●" : "○"}
                      </span>

                      <span
                        className={cn(
                          "min-w-0 flex-1 break-words leading-snug",
                          isDone && "line-through opacity-75",
                          isCurrent && "font-medium text-foreground",
                        )}
                      >
                        <span className="mr-1 font-mono text-muted-foreground/70">{idx + 1}.</span>
                        {label}
                      </span>

                      {isLivePlan && (
                        <span
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium",
                            isDone && "bg-emerald-500/12 text-emerald-500",
                            isCurrent && "bg-amber-500/15 text-amber-500",
                            !isDone && !isCurrent && "text-muted-foreground/75",
                          )}
                        >
                          {isDone ? "Done" : isCurrent ? "In progress" : "Pending"}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          )}

          {/* Human progress status (when not already redundant with live step) */}
          {task.currentStatus && (!isLivePlan || task.currentStatus !== task.currentStep) && (
            <div className="flex flex-col gap-1 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5">
              <div className="flex items-center gap-1.5">
                <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />
                <span className="font-medium text-foreground/85">Current progress</span>
              </div>
              <p className="leading-relaxed text-foreground/90">{task.currentStatus}</p>
              {!isLivePlan && task.statusHistory.length > 1 && (
                <ul className="mt-0.5 flex flex-col gap-0.5 border-t border-border/40 pt-1 text-muted-foreground">
                  {task.statusHistory
                    .slice(0, -1)
                    .reverse()
                    .map((note, idx) => (
                      <li key={`${idx}-${note.text}`} className="flex min-w-0 items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate">{note.text}</span>
                        {note.at !== null && (
                          <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-70">
                            {formatQuiet(Math.max(0, now - note.at))} ago
                          </span>
                        )}
                      </li>
                    ))}
                </ul>
              )}
            </div>
          )}

          {task.steps.length === 0 && !task.currentStatus && (
            <p className="text-muted-foreground">Working — waiting for first progress update…</p>
          )}

          {/* Compact model / context metadata footer */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/40 pt-1.5 text-muted-foreground">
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
                Out:{" "}
                <span className="font-mono text-foreground">{formatTokens(task.outputTokens)}</span>
                {task.thinkingTokens !== null
                  ? ` (thinking ${formatTokens(task.thinkingTokens)})`
                  : ""}
              </span>
            )}
            {lastActiveAgo && <span>Updated {lastActiveAgo} ago</span>}
          </div>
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
  const [showShellCode, setShowShellCode] = useState(false);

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
      <div
        className={cn(
          "flex min-h-8 min-w-0 items-center gap-1.5 px-2.5 py-1",
          expanded && "bt-row-header-sticky border-b border-border/40",
        )}
      >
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
            className="min-w-0 flex-1 truncate font-medium text-foreground"
            title={task.description}
          >
            {task.description}
          </span>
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
        <div className="flex flex-col gap-2 bg-muted/20 px-4 py-2.5 text-[11px]">
          {/* Why this command is running */}
          {task.purpose ? (
            <p className="leading-relaxed text-foreground/90">{task.purpose}</p>
          ) : (
            <p className="leading-snug text-foreground/90">{task.description}</p>
          )}

          {/* Status & Origin strip */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {task.startedBy && (
              <span>
                Started by: <span className="text-foreground">{task.startedBy}</span>
              </span>
            )}
            {quietLabel && (
              <span className={task.isStale ? "font-medium text-amber-500" : undefined}>
                {task.lastOutputAt !== null && (task.outputBytes ?? 0) > 0
                  ? `Last output: ${quietLabel} ago`
                  : `Quiet for ${quietLabel}`}
              </span>
            )}
            {task.outputBytes !== null && task.outputBytes > 0 && (
              <span>Output: {formatBytes(task.outputBytes)}</span>
            )}
          </div>

          {/* Latest output (only when output exists) */}
          {task.outputTail.length > 0 && (
            <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-background/60 p-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
              {task.outputTail.join("\n")}
            </pre>
          )}

          {/* Raw shell command hidden by default behind a quiet toggle */}
          {task.command && (
            <div className="flex flex-col gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setShowShellCode((open) => !open)}
                aria-expanded={showShellCode}
                className="bt-copy-btn inline-flex w-fit cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors"
              >
                <Icon
                  name={showShellCode ? "ChevronDown" : "ChevronRight"}
                  className="size-3 shrink-0"
                  aria-hidden
                />
                <span>{showShellCode ? "Hide shell command" : "Show shell command"}</span>
              </button>

              {showShellCode && (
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
            </div>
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

  useEffect(() => {
    setSnapshot(null);
    setExpandedRows(new Set());
    setStoppingIds(new Set());
    void fetchSnapshot();
  }, [threadId, fetchSnapshot]);

  useEffect(() => {
    if (connectionState === "connected") {
      if (hadConnected.current) void fetchSnapshot();
      hadConnected.current = true;
    }
  }, [connectionState, fetchSnapshot]);

  const tasks = snapshot?.tasks ?? [];
  const hasTasks = tasks.length > 0;

  useEffect(() => {
    if (!hasTasks) return;
    const timer = window.setInterval(() => {
      void fetchSnapshot();
    }, ACTIVE_POLL_MS);
    return () => window.clearInterval(timer);
  }, [hasTasks, fetchSnapshot]);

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
  const staleCommands = tasks.filter(
    (t): t is TrayCommandTask => t.kind === "command" && t.isStale,
  );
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
  const activeExpandedCount = tasks.reduce(
    (count, task) => (expandedRows.has(task.itemId) ? count + 1 : count),
    0,
  );
  const maxHeightPercent = clampMaxHeightPercent(
    settingsValues?.maxHeightPercent ?? snapshot?.maxHeightPercent,
  );

  return (
    <section
      data-bt-card="true"
      aria-label="Background tray"
      style={{
        ["--bt-max-height-vh" as string]: `${maxHeightPercent}vh`,
        ["--bt-max-height-dvh" as string]: `${maxHeightPercent}dvh`,
      }}
      className="bt-card flex w-full flex-col overflow-hidden rounded-xl border border-border/80 bg-card/85 text-xs text-foreground shadow-xs"
    >
      <div className="bt-header-bar flex min-h-8 w-full min-w-0 shrink-0 items-center">
        <button
          type="button"
          onClick={() => setTrayOpen((open) => !open)}
          aria-expanded={trayOpen}
          className="bt-header flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-3 py-1.5 text-left transition-colors"
        >
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden />
          <Icon name={headerIcon} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">{headerTitle}</span>
          {staleCommands.length > 0 && oldestStaleMs !== null && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[11px] text-amber-500">
              {staleCommands.length} quiet {formatQuiet(oldestStaleMs)}
            </span>
          )}
          {(!trayOpen || activeExpandedCount === 0) && (
            <Icon
              name={trayOpen ? "ChevronUp" : "ChevronDown"}
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
          )}
        </button>

        {trayOpen && activeExpandedCount > 0 && (
          <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
            <button
              type="button"
              onClick={() => setExpandedRows(new Set())}
              title="Collapse all expanded task details"
              className="bt-header-action cursor-pointer rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors"
            >
              Collapse all
            </button>
            <button
              type="button"
              onClick={() => setTrayOpen(false)}
              aria-label="Collapse background tray"
              aria-expanded={trayOpen}
              className="bt-header-action flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors"
            >
              <Icon name="ChevronUp" className="size-3.5 shrink-0" aria-hidden />
            </button>
          </div>
        )}
      </div>

      {trayOpen && (
        <div
          data-bt-scroll="true"
          className="bt-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-border/60"
        >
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
