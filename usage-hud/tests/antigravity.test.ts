import { describe, expect, it } from "vitest";
import {
  isAntigravityProvider,
  isAntigravityThirdPartyModel,
  normalizeResetTime,
  parseAgyUsageJson,
  selectComposerWindow,
} from "../src/antigravity";
import {
  formatCompactWindowLabel,
  formatShortCountdown,
} from "../src/ui/format";
import type { UsageWindow } from "../src/contract";

const SAMPLE_AGY_OUTPUT = JSON.stringify({
  conversation_id: "",
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.865,
              reset_time: "2026-12-12T12:20:32Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.513,
              reset_time: "2026-12-05T17:20:32Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
          ],
        },
      ],
    },
  },
});

describe("parseAgyUsageJson", () => {
  it("parses Gemini and Claude/GPT buckets, ordering 5h before weekly", () => {
    const windows = parseAgyUsageJson(SAMPLE_AGY_OUTPUT);
    expect(windows).toHaveLength(4);
    expect(windows.map((w) => w.id)).toEqual([
      "gemini-5h",
      "gemini-weekly",
      "3p-5h",
      "3p-weekly",
    ]);
    expect(windows[0]).toMatchObject({
      kind: "five-hour",
      usedPercent: 49,
      model: "Gemini",
      resetsAt: "2026-12-05T17:20:32.000Z",
    });
    expect(windows[1]).toMatchObject({
      kind: "weekly",
      usedPercent: 14,
      model: "Gemini",
      resetsAt: "2026-12-12T12:20:32.000Z",
    });
    // Epoch-zero reset timestamps must become null so unused 0% windows stay visible.
    expect(windows[2]).toMatchObject({
      kind: "five-hour",
      usedPercent: 0,
      model: "Claude & GPT",
      resetsAt: null,
    });
  });

  it("handles spinner/text prefix before JSON payload", () => {
    const windows = parseAgyUsageJson(`Fetching usage...\n${SAMPLE_AGY_OUTPUT}`);
    expect(windows).toHaveLength(4);
  });
});

describe("normalizeResetTime", () => {
  it("rejects epoch zero and invalid timestamps", () => {
    expect(normalizeResetTime("1970-01-01T00:00:00Z")).toBeNull();
    expect(normalizeResetTime("not-a-date")).toBeNull();
    expect(normalizeResetTime(null)).toBeNull();
    expect(normalizeResetTime("2026-12-12T12:20:32Z")).toBe(
      "2026-12-12T12:20:32.000Z",
    );
  });
});

describe("selectComposerWindow", () => {
  const agyWindows = parseAgyUsageJson(SAMPLE_AGY_OUTPUT);
  const now = Date.parse("2026-12-05T17:00:00Z");

  it("picks Gemini 5h for Gemini models on Antigravity", () => {
    const res = selectComposerWindow(
      agyWindows,
      "acp-antigravity",
      "gemini-4-neon",
      now,
    );
    expect(res.familyLabel).toBe("Gemini");
    expect(res.window?.id).toBe("gemini-5h");
  });

  it("picks Claude & GPT 5h for Claude models on Antigravity", () => {
    const res = selectComposerWindow(
      agyWindows,
      "acp-antigravity",
      "claude-opus-5-5",
      now,
    );
    expect(res.familyLabel).toBe("Claude & GPT");
    expect(res.window?.id).toBe("3p-5h");
  });

  it("defaults to Gemini 5h when Antigravity model is unset", () => {
    const res = selectComposerWindow(agyWindows, "acp-antigravity", null, now);
    expect(res.window?.id).toBe("gemini-5h");
  });

  it("picks general five-hour window for Claude Code", () => {
    const claudeWindows: UsageWindow[] = [
      {
        id: "7d-fable",
        kind: "weekly",
        label: "Weekly · Fable",
        usedPercent: 6,
        resetsAt: "2026-12-12T12:00:00Z",
        model: "fable",
        cost: null,
      },
      {
        id: "5h",
        kind: "five-hour",
        label: "Five-hour limit",
        usedPercent: 84,
        resetsAt: "2026-12-05T20:50:00Z",
        model: null,
        cost: null,
      },
    ];
    const res = selectComposerWindow(claudeWindows, "claude-code", "claude-opus-4-6", now);
    expect(res.window?.id).toBe("5h");
    expect(res.familyLabel).toBeNull();
  });
});

describe("helpers", () => {
  it("classifies Antigravity providers and 3P models accurately", () => {
    expect(isAntigravityProvider("acp-antigravity")).toBe(true);
    expect(isAntigravityProvider("antigravity-plus")).toBe(true);
    expect(isAntigravityProvider("claude-code")).toBe(false);
    expect(isAntigravityThirdPartyModel("claude-sonnet-5-5")).toBe(true);
    expect(isAntigravityThirdPartyModel("gpt-5")).toBe(true);
    expect(isAntigravityThirdPartyModel("gemini-4-neon")).toBe(false);
    expect(isAntigravityThirdPartyModel("gemini-pro-orchestrator-neon")).toBe(
      false,
    );
  });

  it("formats compact labels and short countdowns", () => {
    const now = Date.parse("2026-12-05T17:00:00Z");
    expect(formatShortCountdown("2026-12-05T17:21:00Z", now)).toBe("21m");
    expect(formatShortCountdown("2026-12-05T20:53:00Z", now)).toBe("3h 53m");
    expect(formatShortCountdown("2026-12-12T12:00:00Z", now)).toBe("6d 19h");
    expect(
      formatCompactWindowLabel({
        id: "gemini-5h",
        kind: "five-hour",
        label: "Five-hour limit · Gemini",
        usedPercent: 49,
        resetsAt: null,
        model: "Gemini",
        cost: null,
      }),
    ).toBe("5h · Gemini");
    expect(
      formatCompactWindowLabel({
        id: "3p-5h",
        kind: "five-hour",
        label: "Five-hour limit · Claude & GPT",
        usedPercent: 0,
        resetsAt: null,
        model: "Claude & GPT",
        cost: null,
      }),
    ).toBe("5h · Claude/GPT");
  });
});
