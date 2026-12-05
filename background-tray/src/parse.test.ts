import { describe, expect, it } from "vitest";
import {
  claudeProjectSlug,
  estimateContextWindow,
  extractModelHintFromDetail,
  extractOutputFilePath,
  formatModelLabel,
  parseClaudeMeta,
  parseClaudeTranscript,
  parseCommandOutputTail,
  summarizeSteps,
  summarizeToolUse,
} from "./parse.js";

describe("claudeProjectSlug", () => {
  it("normalizes slashes, dots, and underscores to dashes", () => {
    expect(claudeProjectSlug("/Users/dmitry/Projects/GTGS")).toBe("-Users-dmitry-Projects-GTGS");
    expect(
      claudeProjectSlug(
        "/Users/dmitry/.bb/plugins/environment-git-worktree/host-data/worktrees/thr_92m9uqrt8n-1-GTGS",
      ),
    ).toBe(
      "-Users-dmitry--bb-plugins-environment-git-worktree-host-data-worktrees-thr-92m9uqrt8n-1-GTGS",
    );
  });
});

describe("extractOutputFilePath & extractModelHintFromDetail", () => {
  it("extracts output_file from delegation summaries", () => {
    const summary =
      "Async agent launched.\noutput_file: /private/tmp/claude-501/-Users-me/abc/tasks/a123.output\nDo NOT read.";
    expect(extractOutputFilePath(summary)).toBe(
      "/private/tmp/claude-501/-Users-me/abc/tasks/a123.output",
    );
  });

  it("extracts Output is being written to from bash command output", () => {
    const out =
      "Command running in background with ID: b123. Output is being written to: /private/tmp/claude-501/x/tasks/b123.output. You will be notified.";
    expect(extractOutputFilePath(out)).toBe("/private/tmp/claude-501/x/tasks/b123.output");
  });

  it("extracts model hint from delegation detail", () => {
    expect(extractModelHintFromDetail("claude agent · model opus")).toBe("opus");
    expect(extractModelHintFromDetail("no model here")).toBeNull();
  });
});

describe("formatModelLabel & estimateContextWindow", () => {
  it("formats Claude family names and versions concisely", () => {
    expect(formatModelLabel("claude-opus-5-5")).toBe("Opus 5.5");
    expect(formatModelLabel("claude-fable-5-2")).toBe("Fable 5.2");
    expect(formatModelLabel("claude-sonnet-4-6-20260101")).toBe("Sonnet 4.6");
    expect(formatModelLabel("claude-haiku-4-5[1m]")).toBe("Haiku 4.5");
    expect(formatModelLabel(null, "opus")).toBe("Opus");
  });

  it("estimates context windows accurately across families", () => {
    expect(estimateContextWindow("claude-fable-5-2")).toBe(1_000_000);
    expect(estimateContextWindow("claude-opus-5-5")).toBe(1_000_000);
    expect(estimateContextWindow("claude-haiku-4-5")).toBe(200_000);
    expect(estimateContextWindow("claude-sonnet-4-6")).toBe(1_000_000);
    expect(estimateContextWindow("claude-opus-4-1")).toBe(200_000);
  });
});

describe("parseClaudeMeta", () => {
  it("extracts model, effort, pickedEffortModel, name, and finished flag", () => {
    const raw = JSON.stringify({
      agentType: "general-purpose",
      description: "Refactor: split city generator",
      name: "builder",
      model: "opus",
      effort: "high",
      pickedEffortModel: "claude-fable-5-2",
      finished: false,
    });
    expect(parseClaudeMeta(raw)).toEqual({
      agentType: "general-purpose",
      description: "Refactor: split city generator",
      name: "builder",
      model: "opus",
      effort: "high",
      pickedEffortModel: "claude-fable-5-2",
      finished: false,
    });
  });

  it("returns null on malformed JSON", () => {
    expect(parseClaudeMeta("{broken")).toBeNull();
  });
});

describe("parseClaudeTranscript", () => {
  it("extracts latest model, live context fill, TodoWrite steps, and recent tool activity", () => {
    const lines = [
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-05T16:00:00.000Z",
        message: {
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 10,
            cache_read_input_tokens: 120_000,
            cache_creation_input_tokens: 5_000,
            output_tokens: 800,
            output_tokens_details: { thinking_tokens: 200 },
          },
          content: [
            {
              type: "tool_use",
              name: "TodoWrite",
              input: {
                todos: [
                  { content: "Inspect schema", status: "completed" },
                  {
                    content: "Implement parser",
                    activeForm: "Implementing parser",
                    status: "in_progress",
                  },
                  { content: "Run tests", status: "pending" },
                ],
              },
            },
            {
              type: "tool_use",
              name: "Read",
              input: { file_path: "/repo/src/parse.ts" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-05T16:01:30.000Z",
        message: {
          model: "claude-opus-5-5",
          usage: {
            input_tokens: 5,
            cache_read_input_tokens: 160_000,
            cache_creation_input_tokens: 6_500,
            output_tokens: 1_200,
            output_tokens_details: { thinking_tokens: 350 },
          },
          content: [
            {
              type: "tool_use",
              name: "Bash",
              input: { command: "vitest run", description: "Run parser unit tests" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-05T16:01:40.000Z",
        message: {
          model: "<synthetic>",
          content: [{ type: "text", text: "synthetic notice" }],
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscript(lines);
    expect(parsed.model).toBe("claude-opus-5-5");
    expect(parsed.contextTokens).toBe(166_505);
    expect(parsed.outputTokens).toBe(2_000);
    expect(parsed.thinkingTokens).toBe(550);
    expect(parsed.toolCount).toBe(3);
    expect(parsed.steps).toHaveLength(3);
    expect(summarizeSteps(parsed.steps)).toEqual({
      stepsDone: 1,
      stepsTotal: 3,
      currentStep: "Implementing parser",
    });
    expect(parsed.recentActivity.map((a) => `${a.tool}: ${a.summary}`)).toEqual([
      "Read: src/parse.ts",
      "Bash: Run parser unit tests",
    ]);
  });

  it("tracks TaskCreate and TaskUpdate when TodoWrite is absent", () => {
    const lines = [
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "TaskCreate", input: { subject: "Audit routes" } },
            { type: "tool_use", name: "TaskCreate", input: { subject: "Write migration" } },
            {
              type: "tool_use",
              name: "TaskUpdate",
              input: { taskId: "1", status: "completed" },
            },
            {
              type: "tool_use",
              name: "TaskUpdate",
              input: { taskId: "2", status: "in_progress", activeForm: "Writing migration" },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-05T16:01:40.000Z",
        message: {
          model: "<synthetic>",
          content: [{ type: "text", text: "synthetic notice" }],
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscript(lines);
    expect(summarizeSteps(parsed.steps)).toEqual({
      stepsDone: 1,
      stepsTotal: 2,
      currentStep: "Writing migration",
    });
  });
});

describe("parseCommandOutputTail", () => {
  it("strips ANSI codes, keeps last N non-empty lines, and detects [killed]", () => {
    const raw = "\u001b[32mREADY\u001b[0m on :5173\n\nline 2\n[killed]\n";
    const result = parseCommandOutputTail(raw, 10);
    expect(result.lines).toEqual(["READY on :5173", "line 2", "[killed]"]);
    expect(result.killedMarker).toBe(true);
  });
});

describe("summarizeToolUse", () => {
  it("produces readable compact summaries", () => {
    expect(summarizeToolUse("Edit", { file_path: "/a/b/c/tray.tsx" })).toBe("c/tray.tsx");
    expect(summarizeToolUse("Grep", { pattern: "TODO", path: "/a/b/src" })).toBe("TODO in b/src");
  });
});
