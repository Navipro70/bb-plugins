// Pure parsers for Claude Code subagent metadata/transcripts, bash output
// tails, BB thread events, model labels, and context-window estimation.
import type { ActivityEntry, StepItem, StepStatus } from "./contract.js";

const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const MAX_LINE_LEN = 240;
const MAX_RECENT_ACTIVITY = 6;

export function isAgentTaskType(taskType: string): boolean {
  const lower = taskType.toLowerCase();
  return lower.includes("agent") || lower.includes("subagent");
}

/** Claude Code converts non-alphanumeric characters (except `-`) to `-`. */
export function claudeProjectSlug(workspacePath: string): string {
  return workspacePath.replace(/[^a-zA-Z0-9-]/g, "-");
}

/** Extract an `output_file: ...` or `Output is being written to: ...` path from text. */
export function extractOutputFilePath(text: string | null | undefined): string | null {
  if (!text) return null;
  const patterns = [
    /output_file:\s*([^\s\r\n]+)/i,
    /Output is being written to:\s*([^\s\r\n]+)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      return match[1].replace(/[.,;]+$/, "");
    }
  }
  return null;
}

/** Extract a model hint from BB delegation `presentation.detail`, e.g. `claude agent · model opus`. */
export function extractModelHintFromDetail(detail: string | null | undefined): string | null {
  if (!detail) return null;
  const match = detail.match(/(?:^|[·•|]\s*)model[:\s]+([a-zA-Z0-9._-]+)(?:\s*(?:[·•|]|$))/i);
  return match?.[1] ?? null;
}

/** Turn raw provider model IDs into concise, human-friendly tray labels. */
export function formatModelLabel(
  model: string | null | undefined,
  alias?: string | null,
): string | null {
  const raw = (model ?? alias ?? "").trim();
  if (!raw) return null;

  // Strip provider prefixes and date suffixes like -20250514 or [1m].
  const clean = raw
    .replace(/^anthropic\//i, "")
    .replace(/\[[^\]]+\]$/, "")
    .replace(/-\d{8}$/, "");

  // claude-opus-5-5 -> Opus 5.5, claude-fable-5-2 -> Fable 5.2, claude-sonnet-4-6 -> Sonnet 4.6
  const claude = clean.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/i);
  if (claude) {
    const family = claude[1]!.charAt(0).toUpperCase() + claude[1]!.slice(1).toLowerCase();
    const version = claude[3] ? `${claude[2]}.${claude[3]}` : claude[2];
    return `${family} ${version}`;
  }

  // Short alias like "opus", "sonnet", "haiku"
  if (/^(opus|sonnet|haiku|fable)$/i.test(clean)) {
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
  }

  // GPT / o-series / Gemini models
  if (/^gpt-/i.test(clean)) return clean.toUpperCase().replace("GPT-", "GPT-");
  const gemini = clean.match(/^gemini-(.+)$/i);
  if (gemini) return `Gemini ${gemini[1]}`;

  return clean;
}

/** Estimate the context window size (tokens) for a model ID or alias. */
export function estimateContextWindow(
  model: string | null | undefined,
  fallbackWindow?: number | null,
): number {
  const raw = (model ?? "").toLowerCase();
  if (raw.includes("[1m]")) return 1_000_000;
  if (raw.includes("haiku")) return 200_000;
  if (raw.includes("fable")) return 1_000_000;
  if (/claude-(opus|sonnet)-(4-[6-9]|[5-9])/.test(raw)) return 1_000_000;
  if (/claude-(opus|sonnet)-4-[0-5]/.test(raw) || raw.includes("claude-3")) return 200_000;
  if (raw.includes("gemini")) return 1_000_000;
  if (raw.includes("gpt-5") || raw.includes("codex")) return 400_000;
  if (typeof fallbackWindow === "number" && fallbackWindow > 0) return fallbackWindow;
  if (/^(opus|sonnet)$/.test(raw)) return 1_000_000;
  return 200_000;
}

export interface ParsedMeta {
  model: string | null;
  effort: string | null;
  pickedEffortModel: string | null;
  agentType: string | null;
  name: string | null;
  description: string | null;
  finished: boolean | null;
}

export function parseClaudeMeta(raw: string): ParsedMeta | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object") return null;
    const str = (key: string) =>
      typeof obj[key] === "string" && obj[key].trim() !== "" ? (obj[key] as string).trim() : null;
    return {
      model: str("model"),
      effort: str("effort"),
      pickedEffortModel: str("pickedEffortModel"),
      agentType: str("agentType"),
      name: str("name"),
      description: str("description"),
      finished: typeof obj.finished === "boolean" ? obj.finished : null,
    };
  } catch {
    return null;
  }
}

export function summarizeToolUse(name: string, input: unknown): string {
  const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const str = (key: string) => (typeof args[key] === "string" ? args[key].trim() : "");
  const clip = (value: string, max = 72) => {
    const oneLine = value.replace(/\s+/g, " ").trim();
    return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
  };
  const shortPath = (p: string) => {
    const parts = p.split("/").filter(Boolean);
    return parts.length <= 2 ? p : parts.slice(-2).join("/");
  };

  switch (name) {
    case "Bash":
    case "run_command": {
      const desc = str("description") || str("toolSummary");
      if (desc) return clip(desc);
      const cmd = str("command") || str("CommandLine");
      return cmd ? clip(cmd) : "Shell command";
    }
    case "Read":
    case "read_file": {
      const p = str("file_path") || str("Path");
      return p ? shortPath(p) : "Read file";
    }
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "edit_file":
    case "write_file": {
      const p = str("file_path") || str("Path");
      return p ? shortPath(p) : name;
    }
    case "Grep":
    case "Glob": {
      const pat = str("pattern");
      const p = str("path");
      if (pat && p) return clip(`${pat} in ${shortPath(p)}`);
      return pat ? clip(pat) : name;
    }
    case "WebFetch":
    case "WebSearch": {
      const q = str("query") || str("url");
      return q ? clip(q) : name;
    }
    case "TodoWrite":
      return "Update steps";
    case "TaskCreate":
      return clip(str("subject") || "Create step");
    case "TaskUpdate":
      return clip(str("subject") || str("status") || "Update step");
    case "Agent":
    case "Task":
      return clip(str("description") || "Subagent");
    default: {
      const hint = str("description") || str("query") || str("path") || str("file_path") || str("url");
      return hint ? clip(hint) : name;
    }
  }
}

function normalizeStepStatus(raw: unknown): StepStatus {
  if (raw === "completed" || raw === "done") return "completed";
  if (raw === "in_progress" || raw === "in-progress" || raw === "active") return "in_progress";
  return "pending";
}

export interface ParsedTranscript {
  model: string | null;
  contextTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
  toolCount: number;
  steps: StepItem[];
  recentActivity: ActivityEntry[];
  lastTimestampMs: number | null;
}

/**
 * Parse a Claude Code subagent JSONL transcript (full or incremental lines).
 * Extracts the latest resolved model, live context tokens, output/thinking tokens,
 * TodoWrite / TaskCreate / TaskUpdate steps, and recent tool calls.
 */
export function parseClaudeTranscript(raw: string): ParsedTranscript {
  let model: string | null = null;
  let contextTokens: number | null = null;
  let totalOutputTokens = 0;
  let totalThinkingTokens = 0;
  let hasOutputTokens = false;
  let hasThinkingTokens = false;
  let toolCount = 0;
  let lastTimestampMs: number | null = null;

  // TodoWrite replaces the full checklist; TaskCreate/TaskUpdate mutate keyed tasks.
  let todoWriteSteps: StepItem[] | null = null;
  const taskSteps = new Map<string, StepItem>();
  let nextTaskKey = 1;
  const recent: ActivityEntry[] = [];

  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    if (!line || line[0] !== "{") continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tsRaw = row.timestamp;
    let tsMs: number | null = null;
    if (typeof tsRaw === "string") {
      const parsed = Date.parse(tsRaw);
      if (Number.isFinite(parsed)) {
        tsMs = parsed;
        lastTimestampMs = parsed;
      }
    } else if (typeof tsRaw === "number" && Number.isFinite(tsRaw)) {
      tsMs = tsRaw;
      lastTimestampMs = tsRaw;
    }

    const msg = row.message;
    if (!msg || typeof msg !== "object") continue;
    const message = msg as Record<string, unknown>;

    if (
      typeof message.model === "string" &&
      message.model.trim() !== "" &&
      !message.model.trim().startsWith("<")
    ) {
      model = message.model.trim();
    }

    const usage = message.usage;
    if (usage && typeof usage === "object") {
      const u = usage as Record<string, unknown>;
      const input = typeof u.input_tokens === "number" ? u.input_tokens : 0;
      const cacheRead = typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0;
      const cacheCreate =
        typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0;
      const ctx = input + cacheRead + cacheCreate;
      if (ctx > 0) contextTokens = ctx;

      if (typeof u.output_tokens === "number") {
        totalOutputTokens += u.output_tokens;
        hasOutputTokens = true;
      }
      const details = u.output_tokens_details;
      if (details && typeof details === "object") {
        const thinking = (details as Record<string, unknown>).thinking_tokens;
        if (typeof thinking === "number") {
          totalThinkingTokens += thinking;
          hasThinkingTokens = true;
        }
      }
    }

    const content = message.content;
    if (!Array.isArray(content)) continue;

    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type !== "tool_use" || typeof b.name !== "string") continue;

      const toolName = b.name;
      const input = b.input;
      toolCount += 1;

      if (toolName === "TodoWrite" && input && typeof input === "object") {
        const todos = (input as Record<string, unknown>).todos;
        if (Array.isArray(todos)) {
          const parsed: StepItem[] = [];
          for (const item of todos) {
            if (!item || typeof item !== "object") continue;
            const entry = item as Record<string, unknown>;
            const text = typeof entry.content === "string" ? entry.content.trim() : "";
            if (!text) continue;
            const activeForm =
              typeof entry.activeForm === "string" && entry.activeForm.trim() !== ""
                ? entry.activeForm.trim()
                : null;
            parsed.push({
              content: text,
              activeForm,
              status: normalizeStepStatus(entry.status),
            });
          }
          todoWriteSteps = parsed;
        }
      } else if (toolName === "TaskCreate" && input && typeof input === "object") {
        const entry = input as Record<string, unknown>;
        const subject =
          typeof entry.subject === "string" && entry.subject.trim() !== ""
            ? entry.subject.trim()
            : typeof entry.description === "string"
              ? entry.description.trim().slice(0, 80)
              : "";
        if (subject) {
          const key = String(nextTaskKey++);
          const activeForm =
            typeof entry.activeForm === "string" && entry.activeForm.trim() !== ""
              ? entry.activeForm.trim()
              : null;
          taskSteps.set(key, {
            content: subject,
            activeForm,
            status: normalizeStepStatus(entry.status),
          });
        }
      } else if (toolName === "TaskUpdate" && input && typeof input === "object") {
        const entry = input as Record<string, unknown>;
        const rawId = entry.taskId ?? entry.id;
        const key = typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : null;
        if (key && taskSteps.has(key)) {
          const existing = taskSteps.get(key)!;
          if (entry.status === "deleted") {
            taskSteps.delete(key);
          } else {
            taskSteps.set(key, {
              content:
                typeof entry.subject === "string" && entry.subject.trim() !== ""
                  ? entry.subject.trim()
                  : existing.content,
              activeForm:
                typeof entry.activeForm === "string" && entry.activeForm.trim() !== ""
                  ? entry.activeForm.trim()
                  : existing.activeForm,
              status: entry.status !== undefined ? normalizeStepStatus(entry.status) : existing.status,
            });
          }
        }
      }

      if (toolName !== "TodoWrite") {
        recent.push({
          tool: toolName,
          summary: summarizeToolUse(toolName, input),
          at: tsMs,
        });
        if (recent.length > MAX_RECENT_ACTIVITY) recent.shift();
      }
    }
  }

  const steps = todoWriteSteps !== null ? todoWriteSteps : [...taskSteps.values()];
  return {
    model,
    contextTokens,
    outputTokens: hasOutputTokens ? totalOutputTokens : null,
    thinkingTokens: hasThinkingTokens ? totalThinkingTokens : null,
    toolCount,
    steps,
    recentActivity: recent,
    lastTimestampMs,
  };
}

/** Strip ANSI escape sequences and return the last `maxLines` readable lines. */
export function parseCommandOutputTail(
  raw: string,
  maxLines = 14,
): { lines: string[]; killedMarker: boolean } {
  const cleaned = raw.replace(ANSI_ESCAPE_RE, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const all = cleaned
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== "");

  const tail = all.slice(-maxLines).map((line) =>
    line.length <= MAX_LINE_LEN ? line : `${line.slice(0, MAX_LINE_LEN - 1)}…`,
  );
  const killedMarker = tail.some((line) => /^\[killed\]$/i.test(line.trim()));
  return { lines: tail, killedMarker };
}

export function summarizeSteps(steps: readonly StepItem[]): {
  stepsDone: number;
  stepsTotal: number;
  currentStep: string | null;
} {
  const stepsTotal = steps.length;
  let stepsDone = 0;
  let inProgress: StepItem | null = null;
  let firstPending: StepItem | null = null;
  for (const step of steps) {
    if (step.status === "completed") stepsDone += 1;
    else if (step.status === "in_progress" && inProgress === null) inProgress = step;
    else if (step.status === "pending" && firstPending === null) firstPending = step;
  }
  const active = inProgress ?? firstPending;
  const currentStep = active ? (active.activeForm ?? active.content) : null;
  return { stepsDone, stepsTotal, currentStep };
}
