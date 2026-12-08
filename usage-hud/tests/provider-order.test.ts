import { describe, expect, it } from "vitest";
import {
  parseProviderIdList,
  reorderIds,
  serializeProviderIdList,
  sortByProviderOrder,
} from "../src/provider-order";

describe("provider-order helpers", () => {
  it("parses and serializes comma-separated and JSON lists uniquely", () => {
    expect(parseProviderIdList("codex, claude-code, codex, ")).toEqual([
      "codex",
      "claude-code",
    ]);
    expect(parseProviderIdList('["acp-antigravity","claude-code"]')).toEqual([
      "acp-antigravity",
      "claude-code",
    ]);
    expect(serializeProviderIdList(["codex", " claude-code ", "codex"])).toBe(
      "codex,claude-code",
    );
  });

  it("sorts known providers by custom order first, then fallback order", () => {
    const items = [
      { id: "claude-code" },
      { id: "codex" },
      { id: "acp-antigravity" },
      { id: "gemini-cli" },
    ];
    const fallback = new Map([
      ["claude-code", 0],
      ["codex", 1],
      ["acp-antigravity", 2],
      ["gemini-cli", 3],
    ]);

    const sorted = sortByProviderOrder(
      items,
      (item) => item.id,
      ["acp-antigravity", "claude-code"],
      fallback,
    );
    expect(sorted.map((x) => x.id)).toEqual([
      "acp-antigravity",
      "claude-code",
      "codex",
      "gemini-cli",
    ]);
  });

  it("preserves relative order for duplicate provider entries during sort", () => {
    const entries = [
      { id: "codex-a", providerId: "codex" },
      { id: "claude-1", providerId: "claude-code" },
      { id: "codex-b", providerId: "codex" },
    ];
    const sorted = sortByProviderOrder(
      entries,
      (e) => e.providerId,
      ["codex", "claude-code"],
    );
    expect(sorted.map((e) => e.id)).toEqual(["codex-a", "codex-b", "claude-1"]);
  });

  it("reorders indices cleanly without mutating the source array", () => {
    const original = ["claude-code", "codex", "acp-antigravity"];
    expect(reorderIds(original, 2, 0)).toEqual([
      "acp-antigravity",
      "claude-code",
      "codex",
    ]);
    expect(reorderIds(original, 0, 2)).toEqual([
      "codex",
      "acp-antigravity",
      "claude-code",
    ]);
    expect(reorderIds(original, 1, 1)).toEqual(original);
    expect(original).toEqual(["claude-code", "codex", "acp-antigravity"]);
  });
});
