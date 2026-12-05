// Full-trust host worker: reads local Claude Code subagent metadata/transcripts
// and background command output files on the machine where the thread runs.
import { open, readFile, realpath, stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  hostContract,
  type HostAgentInspect,
  type HostCommandInspect,
  type HostInspectResult,
  type HostTaskRequest,
} from "./src/contract.js";
import {
  claudeProjectSlug,
  isAgentTaskType,
  parseClaudeMeta,
  parseClaudeTranscript,
  parseCommandOutputTail,
  type ParsedMeta,
  type ParsedTranscript,
} from "./src/parse.js";

const MAX_TRANSCRIPT_FULL_BYTES = 8 * 1024 * 1024;
const TRANSCRIPT_TAIL_BYTES = 512 * 1024;
const COMMAND_TAIL_BYTES = 16 * 1024;
const MAX_CACHE_ENTRIES = 64;

interface CachedTranscript {
  size: number;
  mtimeMs: number;
  parsed: ParsedTranscript;
}

interface CachedMeta {
  size: number;
  mtimeMs: number;
  parsed: ParsedMeta | null;
}

const transcriptCache = new Map<string, CachedTranscript>();
const metaCache = new Map<string, CachedMeta>();

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

async function readTailUtf8(path: string, size: number, maxBytes: number): Promise<string> {
  if (size <= maxBytes) {
    return readFile(path, "utf8");
  }
  const handle = await open(path, "r");
  try {
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    // Drop a potentially split leading line when reading from mid-file.
    const firstNewline = text.indexOf("\n");
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
  } finally {
    await handle.close();
  }
}

function claudeConfigDirs(): string[] {
  const dirs: string[] = [];
  const custom = process.env.CLAUDE_CONFIG_DIR?.trim();
  if (custom) dirs.push(custom);
  const home = homedir();
  if (home) {
    const standard = join(home, ".claude");
    if (!dirs.includes(standard)) dirs.push(standard);
  }
  return dirs;
}

async function resolveSubagentJsonlPath(task: HostTaskRequest): Promise<string | null> {
  // 1. Follow outputFile symlink (works even under custom CLAUDE_CONFIG_DIR).
  if (task.outputFile) {
    try {
      const resolved = await realpath(task.outputFile);
      if (resolved.endsWith(".jsonl")) return resolved;
    } catch {
      // Symlink may not exist yet or file lives elsewhere.
    }
  }

  // 2. Fall back to ~/.claude/projects/<slug>/<providerThreadId>/subagents/agent-<familyId>.jsonl.
  if (task.familyId && task.providerThreadId && task.workspacePath) {
    const slug = claudeProjectSlug(task.workspacePath);
    const fileName = task.familyId.startsWith("agent-")
      ? `${task.familyId}.jsonl`
      : `agent-${task.familyId}.jsonl`;
    for (const base of claudeConfigDirs()) {
      const candidate = join(base, "projects", slug, task.providerThreadId, "subagents", fileName);
      try {
        await stat(candidate);
        return candidate;
      } catch {
        // Try next config dir.
      }
    }
  }

  return null;
}

async function readMetaCached(metaPath: string): Promise<ParsedMeta | null> {
  try {
    const info = await stat(metaPath);
    const cached = metaCache.get(metaPath);
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return cached.parsed;
    }
    const raw = await readFile(metaPath, "utf8");
    const parsed = parseClaudeMeta(raw);
    remember(metaCache, metaPath, { size: info.size, mtimeMs: info.mtimeMs, parsed });
    return parsed;
  } catch {
    return null;
  }
}

async function readTranscriptCached(
  jsonlPath: string,
): Promise<{ parsed: ParsedTranscript; mtimeMs: number } | null> {
  try {
    const info = await stat(jsonlPath);
    const cached = transcriptCache.get(jsonlPath);
    if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
      return { parsed: cached.parsed, mtimeMs: info.mtimeMs };
    }
    const raw =
      info.size <= MAX_TRANSCRIPT_FULL_BYTES
        ? await readFile(jsonlPath, "utf8")
        : await readTailUtf8(jsonlPath, info.size, TRANSCRIPT_TAIL_BYTES);
    const parsed = parseClaudeTranscript(raw);
    remember(transcriptCache, jsonlPath, { size: info.size, mtimeMs: info.mtimeMs, parsed });
    return { parsed, mtimeMs: info.mtimeMs };
  } catch {
    return null;
  }
}

async function inspectAgent(task: HostTaskRequest): Promise<HostAgentInspect> {
  const jsonlPath = await resolveSubagentJsonlPath(task);
  if (!jsonlPath) {
    return {
      kind: "agent",
      itemId: task.itemId,
      model: null,
      modelAlias: null,
      effort: null,
      agentType: null,
      agentName: null,
      contextTokens: null,
      outputTokens: null,
      thinkingTokens: null,
      toolCount: 0,
      steps: [],
      stepsSource: "none",
      currentStatus: null,
      statusHistory: [],
      lastActivityAt: null,
      finished: null,
    };
  }

  const metaPath = jsonlPath.replace(/\.jsonl$/, ".meta.json");
  const [meta, transcript] = await Promise.all([
    readMetaCached(metaPath),
    readTranscriptCached(jsonlPath),
  ]);

  const parsed = transcript?.parsed ?? null;
  const resolvedModel = parsed?.model ?? meta?.pickedEffortModel ?? meta?.model ?? null;
  const lastActivityAt = parsed?.lastTimestampMs ?? transcript?.mtimeMs ?? null;

  return {
    kind: "agent",
    itemId: task.itemId,
    model: resolvedModel,
    modelAlias: meta?.model ?? null,
    effort: meta?.effort ?? null,
    agentType: meta?.agentType ?? null,
    agentName: meta?.name ?? null,
    contextTokens: parsed?.contextTokens ?? null,
    outputTokens: parsed?.outputTokens ?? null,
    thinkingTokens: parsed?.thinkingTokens ?? null,
    toolCount: parsed?.toolCount ?? 0,
    steps: parsed?.steps ?? [],
    stepsSource: parsed?.stepsSource ?? "none",
    currentStatus: parsed?.currentStatus ?? null,
    statusHistory: parsed?.statusHistory ?? [],
    lastActivityAt: lastActivityAt === null ? null : Math.round(lastActivityAt),
    finished: meta?.finished ?? null,
  };
}

async function resolveCommandOutputPath(task: HostTaskRequest): Promise<string | null> {
  if (task.outputFile) {
    try {
      await stat(task.outputFile);
      return task.outputFile;
    } catch {
      // Output file may not exist yet or path differs.
    }
  }
  if (task.familyId && task.providerThreadId && task.workspacePath) {
    const uid = userInfo().uid;
    if (uid >= 0) {
      const slug = claudeProjectSlug(task.workspacePath);
      const candidates = [
        `/private/tmp/claude-${uid}/${slug}/${task.providerThreadId}/tasks/${task.familyId}.output`,
        `/tmp/claude-${uid}/${slug}/${task.providerThreadId}/tasks/${task.familyId}.output`,
      ];
      for (const candidate of candidates) {
        try {
          await stat(candidate);
          return candidate;
        } catch {
          // Try next candidate.
        }
      }
    }
  }
  return null;
}

async function inspectCommand(task: HostTaskRequest): Promise<HostCommandInspect> {
  const path = await resolveCommandOutputPath(task);
  if (!path) {
    return {
      kind: "command",
      itemId: task.itemId,
      outputTail: [],
      outputBytes: null,
      lastOutputAt: null,
      killedMarker: false,
    };
  }
  try {
    const info = await stat(path);
    const raw = info.size > 0 ? await readTailUtf8(path, info.size, COMMAND_TAIL_BYTES) : "";
    const { lines, killedMarker } = parseCommandOutputTail(raw);
    return {
      kind: "command",
      itemId: task.itemId,
      outputTail: lines,
      outputBytes: info.size,
      lastOutputAt: Math.round(info.mtimeMs),
      killedMarker,
    };
  } catch {
    return {
      kind: "command",
      itemId: task.itemId,
      outputTail: [],
      outputBytes: null,
      lastOutputAt: null,
      killedMarker: false,
    };
  }
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async inspect({ tasks }) {
      const results: HostInspectResult[] = await Promise.all(
        tasks.map((task) =>
          isAgentTaskType(task.taskType) ? inspectAgent(task) : inspectCommand(task),
        ),
      );
      return { results };
    },
  },
  dispose() {
    transcriptCache.clear();
    metaCache.clear();
  },
});
