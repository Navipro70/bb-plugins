// Pure parsers for Claude Code subagent metadata/transcripts, prompt task
// plans, human status updates, bash output tails, command purpose notes,
// model labels, and context-window estimation.
import type { StatusNote, StepItem, StepsSource, StepStatus } from "./contract.js";

const ANSI_ESCAPE_RE =
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const MAX_LINE_LEN = 240;
const MAX_STATUS_HISTORY = 4;
const MAX_PROMPT_PLAN_STEPS = 10;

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

  const clean = raw
    .replace(/^anthropic\//i, "")
    .replace(/\[[^\]]+\]$/, "")
    .replace(/-\d{8}$/, "");

  const claude = clean.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?/i);
  if (claude) {
    const family = claude[1]!.charAt(0).toUpperCase() + claude[1]!.slice(1).toLowerCase();
    const version = claude[3] ? `${claude[2]}.${claude[3]}` : claude[2];
    return `${family} ${version}`;
  }

  if (/^(opus|sonnet|haiku|fable)$/i.test(clean)) {
    return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
  }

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

function normalizeStepStatus(raw: unknown): StepStatus {
  if (raw === "completed" || raw === "done") return "completed";
  if (raw === "in_progress" || raw === "in-progress" || raw === "active") return "in_progress";
  return "pending";
}

/** Condense a markdown paragraph or bullet into a clean single-line step label. */
function condenseStepTitle(raw: string, maxLen = 88): string {
  const cleaned = raw
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";

  // Prefer the leading clause before an em-dash or colon if it is descriptive.
  const clauseMatch = cleaned.match(/^([^—\n]{12,78}?)(?:\s+[—–]\s+|\.\s+)/);
  const candidate = clauseMatch?.[1]?.trim() ?? cleaned;
  if (candidate.length <= maxLen) return candidate;
  return `${candidate.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Extract a numbered plan from a subagent's initial prompt brief when the
 * subagent has not yet reported live progress (background_tray_progress,
 * TodoWrite, TaskCreate).
 * Looks for a Tasks / Steps / Plan / Задачи / Шаги / План heading followed by
 * `1. ...`, `2. ...` lines (or a standalone top-level numbered list of 2+ items).
 */
export function extractPromptPlan(prompt: string | null | undefined): StepItem[] {
  if (!prompt) return [];
  const lines = prompt.replace(/\r\n/g, "\n").split("\n");

  const headingRe =
    /^(?:#{1,4}\s*)?(?:\*\*)?(tasks?|steps?|plan|checklist|deliverables?|задачи|шаги|план)(?:\*\*)?:?\s*$/i;
  const numberedRe = /^\s*(\d{1,2})[.)]\s+(.+)$/;

  const collectFrom = (startIndex: number): StepItem[] => {
    const items: StepItem[] = [];
    let expectedNum = 1;
    let blankRun = 0;

    for (let i = startIndex; i < lines.length && items.length < MAX_PROMPT_PLAN_STEPS; i += 1) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (!trimmed) {
        blankRun += 1;
        if (items.length > 0 && blankRun >= 2) break;
        continue;
      }
      blankRun = 0;
      // Stop on a new markdown heading after we already started collecting.
      if (items.length > 0 && /^#{1,4}\s+/.test(trimmed)) break;

      const match = line.match(numberedRe);
      if (match) {
        const num = Number.parseInt(match[1]!, 10);
        if (num === expectedNum || (items.length === 0 && num === 1)) {
          const title = condenseStepTitle(match[2]!);
          if (title) {
            items.push({ content: title, activeForm: null, status: "pending" });
            expectedNum = num + 1;
          }
        }
      }
    }
    return items.length >= 2 ? items : [];
  };

  // Pass 1: numbered list directly under an explicit Tasks/Steps/Plan heading.
  for (let i = 0; i < lines.length; i += 1) {
    if (headingRe.test((lines[i] ?? "").trim())) {
      const found = collectFrom(i + 1);
      if (found.length >= 2) return found;
    }
  }

  // Pass 2: first standalone top-level numbered list starting at `1.` with 2+ items.
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*1[.)]\s+\S/.test(lines[i] ?? "")) {
      const found = collectFrom(i);
      if (found.length >= 2) return found;
    }
  }

  return [];
}

const STEP_STOPWORDS = new Set([
  "about", "after", "again", "against", "before", "being", "below", "between", "check",
  "could", "every", "first", "follow", "following", "from", "have", "into", "later",
  "make", "should", "steps", "their", "there", "these", "thing", "this", "those",
  "through", "under", "until", "using", "where", "which", "while", "with", "would",
  "your", "rules", "stage", "exists", "files", "write", "reply", "report", "update",
  "который", "которые", "чтобы", "после", "перед", "через", "этого", "всех", "только",
  "нужно", "файлы", "файла", "шаги", "сделать", "проверить",
]);

/** Distinctive tokens of a step: file names, `code` spans, and long words. */
export function stepKeyTokens(step: string): { files: string[]; words: string[] } {
  const files = new Set<string>();
  for (const match of step.matchAll(/[\w@~./-]*?([\w-]+\.[a-z][a-z0-9]{0,5})\b/gi)) {
    const base = match[1]!.toLowerCase();
    if (!/^\d+(\.\d+)*$/.test(base) && !/^(e\.g|i\.e|etc)\./.test(base)) files.add(base);
  }
  for (const match of step.matchAll(/`([^`]{3,60})`/g)) {
    files.add(match[1]!.trim().toLowerCase());
  }
  const words = new Set<string>();
  for (const match of step.toLowerCase().matchAll(/[\p{L}][\p{L}\p{N}_-]{4,}/gu)) {
    const word = match[0];
    if (STEP_STOPWORDS.has(word)) continue;
    if ([...files].some((f) => f.includes(word))) continue;
    words.add(word);
  }
  return { files: [...files], words: [...words] };
}

/**
 * Guess progress through brief steps from what a subagent has done so far.
 * `activity` holds the agent's tool inputs in order (not its messages, which
 * often restate the whole plan up front). A step counts
 * as reached when one of its file names / code spans appears in an activity
 * entry, or two of its distinctive words appear in the same entry. The
 * furthest reached step is in progress and every step before it is done
 * (`finished` marks all steps done). Returns null when nothing matched.
 */
export function inferBriefProgress(
  steps: readonly StepItem[],
  activity: readonly string[],
  finished = false,
): StepItem[] | null {
  if (steps.length === 0) return null;
  if (finished) return steps.map((step) => ({ ...step, status: "completed" as const }));
  const haystacks = activity.map((entry) => entry.toLowerCase());
  let furthest = -1;
  steps.forEach((step, idx) => {
    const { files, words } = stepKeyTokens(step.content);
    const reached = haystacks.some((text) => {
      if (files.some((f) => text.includes(f))) return true;
      if (words.length < 2) return false;
      let hits = 0;
      for (const word of words) {
        if (text.includes(word)) hits += 1;
        if (hits >= 2) return true;
      }
      return false;
    });
    if (reached) furthest = idx;
  });
  if (furthest < 0) {
    if (activity.length === 0) return null;
    furthest = 0;
  }
  return steps.map((step, idx) => ({
    ...step,
    status: idx < furthest ? "completed" : idx === furthest ? "in_progress" : "pending",
  }));
}

/** Extract a concise human status sentence from an assistant text or reasoning block. */
export function extractHumanStatusLine(raw: string | null | undefined, maxLen = 140): string | null {
  if (!raw) return null;
  // Drop fenced code blocks and leading/trailing noise.
  const withoutCode = raw.replace(/```[\s\S]*?```/g, " ").trim();
  if (!withoutCode) return null;

  // Take the first non-empty non-list/non-heading paragraph line.
  const firstPara = withoutCode
    .split(/\n\s*\n/)[0]
    ?.replace(/\*\*/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!firstPara) return null;

  // Skip raw code-review finding dumps like "1. [blocker] CODE-14 /Users/..."
  if (/^\d+\.\s*\[(?:blocker|major|minor|nit)/i.test(firstPara)) return null;

  if (firstPara.length <= maxLen) return firstPara;
  const sentenceEnd = firstPara.slice(0, maxLen).search(/[.!?]\s+[^.!?]*$/);
  if (sentenceEnd >= 32) return firstPara.slice(0, sentenceEnd + 1);
  return `${firstPara.slice(0, maxLen - 1).trimEnd()}…`;
}

/** Condense an agent's reasoning/message around a background command into a clean "why" note. */
export function extractCommandPurpose(
  raw: string | null | undefined,
  description?: string | null,
  maxLen = 220,
): string | null {
  if (!raw) return null;
  const withoutCode = raw.replace(/```[\s\S]*?```/g, " ").trim();
  if (!withoutCode) return null;

  const firstPara = withoutCode
    .split(/\n\s*\n/)[0]
    ?.replace(/^#+\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!firstPara || firstPara.length < 10) return null;

  // Don't repeat the description verbatim.
  if (description && firstPara.toLowerCase() === description.trim().toLowerCase()) {
    return null;
  }

  if (firstPara.length <= maxLen) return firstPara;
  const cutoff = firstPara.slice(0, maxLen);
  const lastPeriod = Math.max(cutoff.lastIndexOf(". "), cutoff.lastIndexOf("! "), cutoff.lastIndexOf("? "));
  if (lastPeriod >= 40) return cutoff.slice(0, lastPeriod + 1).trim();
  return `${cutoff.trimEnd()}…`;
}

export interface ParsedTranscript {
  model: string | null;
  contextTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
  toolCount: number;
  steps: StepItem[];
  stepsSource: StepsSource;
  currentStatus: string | null;
  statusHistory: StatusNote[];
  lastTimestampMs: number | null;
}

export function parseProgressStepsArray(rawSteps: unknown): StepItem[] | null {
  if (!Array.isArray(rawSteps)) return null;
  const parsed: StepItem[] = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const text =
      typeof entry.content === "string" && entry.content.trim() !== ""
        ? entry.content.trim()
        : typeof entry.title === "string" && entry.title.trim() !== ""
          ? entry.title.trim()
          : "";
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
  return parsed.length > 0 ? parsed : null;
}

/**
 * Parse a Claude Code subagent JSONL transcript.
 * Extracts resolved model, live context tokens, output/thinking tokens,
 * structured steps (from TodoWrite, TaskCreate/TaskUpdate, background_tray_progress,
 * or the initial prompt's numbered task list as fallback), and concise human
 * status updates (never raw tool/bash logs).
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
  let firstUserPrompt: string | null = null;

  let liveListSteps: StepItem[] | null = null;
  const taskSteps = new Map<string, StepItem>();
  let nextTaskKey = 1;
  const statusHistory: StatusNote[] = [];
  let latestThinkingStatus: string | null = null;
  const activity: string[] = [];

  const pushStatus = (text: string | null, at: number | null) => {
    if (!text) return;
    const last = statusHistory.at(-1);
    if (last && last.text === text) return;
    statusHistory.push({ text, at });
    if (statusHistory.length > MAX_STATUS_HISTORY) statusHistory.shift();
  };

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

    // Capture the initial task prompt once for brief-plan fallback.
    if (firstUserPrompt === null && row.type === "user" && !row.isMeta) {
      if (typeof message.content === "string" && message.content.trim() !== "") {
        firstUserPrompt = message.content;
      } else if (Array.isArray(message.content)) {
        const textBlock = message.content.find(
          (b): b is { type: string; text: string } =>
            Boolean(b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string"),
        );
        if (textBlock?.text.trim()) firstUserPrompt = textBlock.text;
      }
    }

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

      if (b.type === "text" && typeof b.text === "string" && row.type === "assistant") {
        const summary = extractHumanStatusLine(b.text);
        if (summary) pushStatus(summary, tsMs);
        continue;
      }

      if (b.type === "thinking" && typeof b.thinking === "string" && row.type === "assistant") {
        const summary = extractHumanStatusLine(b.thinking, 120);
        if (summary) latestThinkingStatus = summary;
        continue;
      }

      if (b.type !== "tool_use" || typeof b.name !== "string") continue;

      const toolName = b.name;
      const input = b.input;
      toolCount += 1;
      if (input && typeof input === "object") {
        try {
          activity.push(JSON.stringify(input).slice(0, 4000));
        } catch {
          // Ignore unserializable input.
        }
      }

      if (toolName === "TodoWrite" && input && typeof input === "object") {
        const parsed = parseProgressStepsArray((input as Record<string, unknown>).todos);
        if (parsed) liveListSteps = parsed;
      } else if (
        (toolName === "background_tray_progress" || toolName.endsWith("__background_tray_progress")) &&
        input &&
        typeof input === "object"
      ) {
        const obj = input as Record<string, unknown>;
        const parsed = parseProgressStepsArray(obj.steps);
        if (parsed) liveListSteps = parsed;
        if (typeof obj.note === "string" && obj.note.trim() !== "") {
          pushStatus(extractHumanStatusLine(obj.note), tsMs);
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
              status:
                entry.status !== undefined ? normalizeStepStatus(entry.status) : existing.status,
            });
          }
        }
      }
    }
  }

  let steps: StepItem[] = [];
  let stepsSource: StepsSource = "none";

  if (liveListSteps !== null && liveListSteps.length > 0) {
    steps = liveListSteps;
    stepsSource = "live";
  } else if (taskSteps.size > 0) {
    steps = [...taskSteps.values()];
    stepsSource = "live";
  } else {
    const promptSteps = extractPromptPlan(firstUserPrompt);
    if (promptSteps.length > 0) {
      const inferred = inferBriefProgress(promptSteps, activity);
      steps = inferred ?? promptSteps;
      stepsSource = inferred ? "inferred" : "brief";
    }
  }

  const currentStatus = statusHistory.at(-1)?.text ?? latestThinkingStatus;

  return {
    model,
    contextTokens,
    outputTokens: hasOutputTokens ? totalOutputTokens : null,
    thinkingTokens: hasThinkingTokens ? totalThinkingTokens : null,
    toolCount,
    steps,
    stepsSource,
    currentStatus,
    statusHistory,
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

export function summarizeSteps(
  steps: readonly StepItem[],
  stepsSource: StepsSource = "live",
): {
  stepsDone: number;
  stepsTotal: number;
  currentStep: string | null;
} {
  const stepsTotal = steps.length;
  if (stepsSource !== "live" && stepsSource !== "inferred") {
    return { stepsDone: 0, stepsTotal, currentStep: null };
  }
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
