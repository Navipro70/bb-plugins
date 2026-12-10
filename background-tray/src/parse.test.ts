import { describe, expect, it } from "vitest";
import {
  claudeProjectSlug,
  estimateContextWindow,
  extractCommandPurpose,
  extractHumanStatusLine,
  extractModelHintFromDetail,
  extractOutputFilePath,
  extractPromptPlan,
  formatModelLabel,
  parseClaudeMeta,
  parseClaudeTranscript,
  parseCommandOutputTail,
  summarizeSteps,
} from "./parse.js";
import { clampMaxHeightPercent } from "./ui/format.js";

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

describe("extractPromptPlan", () => {
  it("extracts numbered tasks under a Tasks/Steps/План heading", () => {
    const prompt = [
      "You are refactoring the scene.",
      "",
      "Tasks",
      "1. `game/atmosphere.gd` — split render quality tiers from per-frame look",
      "2. `game/audio.gd` — add rain and thunder layers",
      "3. Update tests and run `tools/check.sh`",
    ].join("\n");

    expect(extractPromptPlan(prompt)).toEqual([
      { content: "game/atmosphere.gd", activeForm: null, status: "pending" },
      { content: "game/audio.gd", activeForm: null, status: "pending" },
      { content: "Update tests and run tools/check.sh", activeForm: null, status: "pending" },
    ]);
  });

  it("extracts Russian numbered steps under План", () => {
    const prompt = "План:\n1. Собрать сцену\n2. Провести ревью\n3. Запустить тесты";
    expect(extractPromptPlan(prompt).map((s) => s.content)).toEqual([
      "Собрать сцену",
      "Провести ревью",
      "Запустить тесты",
    ]);
  });
});

describe("extractHumanStatusLine & extractCommandPurpose", () => {
  it("extracts clean human status text and skips code-review finding dumps", () => {
    expect(extractHumanStatusLine("Now running screenshot diffs.\n\nDetails...")).toBe(
      "Now running screenshot diffs.",
    );
    expect(
      extractHumanStatusLine("1. [blocker] CODE-14 /Users/dmitry/file.gd:92 (confidence 85)"),
    ).toBeNull();
  });

  it("extracts command purpose without repeating description verbatim", () => {
    const msg =
      "Рефакторинг закончен, но 5-часовой лимит на 93 %. Оставшиеся три ревью запущу сам после сброса лимита в 01:50 UTC — таймер уже стоит.\n\n- Список изменений";
    expect(extractCommandPurpose(msg, "Wait two hours")).toBe(
      "Рефакторинг закончен, но 5-часовой лимит на 93 %. Оставшиеся три ревью запущу сам после сброса лимита в 01:50 UTC — таймер уже стоит.",
    );
    expect(extractCommandPurpose("Wait two hours", "Wait two hours")).toBeNull();
  });
});

describe("parseClaudeTranscript", () => {
  it("extracts latest model, live context fill, TodoWrite steps, human status, and ignores <synthetic>", () => {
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
            { type: "text", text: "Checking existing layout before editing." },
            {
              type: "tool_use",
              name: "TodoWrite",
              input: {
                todos: [
                  { content: "Собрать сцену", status: "completed" },
                  {
                    content: "Провести ревью",
                    activeForm: "Провожу ревью",
                    status: "in_progress",
                  },
                  { content: "Запустить тесты", status: "pending" },
                ],
              },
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
            { type: "text", text: "Reviewing diff across changed scenes." },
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
          content: [{ type: "text", text: "" }],
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscript(lines);
    expect(parsed.model).toBe("claude-opus-5-5");
    expect(parsed.contextTokens).toBe(166_505);
    expect(parsed.outputTokens).toBe(2_000);
    expect(parsed.thinkingTokens).toBe(550);
    expect(parsed.toolCount).toBe(2);
    expect(parsed.stepsSource).toBe("live");
    expect(summarizeSteps(parsed.steps, parsed.stepsSource)).toEqual({
      stepsDone: 1,
      stepsTotal: 3,
      currentStep: "Провожу ревью",
    });
    expect(parsed.currentStatus).toBe("Reviewing diff across changed scenes.");
    expect(parsed.statusHistory.map((s) => s.text)).toEqual([
      "Checking existing layout before editing.",
      "Reviewing diff across changed scenes.",
    ]);
  });

  it("reads background_tray_progress calls as live steps", () => {
    const lines = [
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: "mcp__bb-bridge__background_tray_progress",
              input: {
                steps: [
                  { title: "Собрать сцену", status: "completed" },
                  { title: "Провести ревью", status: "in_progress" },
                ],
                note: "Checking camera rig",
              },
            },
          ],
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscript(lines);
    expect(parsed.stepsSource).toBe("live");
    expect(summarizeSteps(parsed.steps, parsed.stepsSource)).toEqual({
      stepsDone: 1,
      stepsTotal: 2,
      currentStep: "Провести ревью",
    });
    expect(parsed.currentStatus).toBe("Checking camera rig");
  });

  it("falls back to numbered steps from the initial prompt brief when no live todos exist", () => {
    const lines = [
      JSON.stringify({
        type: "user",
        message: {
          content: "Tasks\n1. Build the city scene\n2. Run visual review\n3. Shrink debt ratchet",
        },
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "text", text: "Capturing before screenshots." }],
        },
      }),
    ].join("\n");

    const parsed = parseClaudeTranscript(lines);
    expect(parsed.stepsSource).toBe("brief");
    expect(parsed.steps.map((s) => s.content)).toEqual([
      "Build the city scene",
      "Run visual review",
      "Shrink debt ratchet",
    ]);
    expect(parsed.currentStatus).toBe("Capturing before screenshots.");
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
    ].join("\n");

    const parsed = parseClaudeTranscript(lines);
    expect(parsed.stepsSource).toBe("live");
    expect(summarizeSteps(parsed.steps, parsed.stepsSource)).toEqual({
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

describe("clampMaxHeightPercent", () => {
  it("defaults to 50 and clamps numeric values to 20–80", () => {
    expect(clampMaxHeightPercent(undefined)).toBe(50);
    expect(clampMaxHeightPercent(null)).toBe(50);
    expect(clampMaxHeightPercent(Number.NaN)).toBe(50);
    expect(clampMaxHeightPercent(10)).toBe(20);
    expect(clampMaxHeightPercent(49.6)).toBe(50);
    expect(clampMaxHeightPercent(95)).toBe(80);
  });
});
