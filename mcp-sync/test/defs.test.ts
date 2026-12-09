import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import {
  describe as describeDef,
  fingerprint,
  fromClaude,
  fromCodex,
  fromJsonFamily,
  toClaude,
  toCodex,
  toJsonFamily,
} from "../src/defs";
import { appendCodexServer, entriesOf, setJsonServer } from "../src/config";
import { parseClaudeList } from "../src/status";
import { buildRows, groupForProvider } from "../src/ui/model";
import type { Snapshot } from "../src/contract";

describe("definitions", () => {
  it("reads the same stdio server equally from every harness", () => {
    const claude = fromClaude({
      type: "stdio",
      command: "npx",
      args: ["-y", "ios-simulator-mcp"],
      env: {},
    });
    const codex = fromCodex({
      command: "npx",
      args: ["-y", "ios-simulator-mcp"],
    });
    const agy = fromJsonFamily({
      command: "npx",
      args: ["-y", "ios-simulator-mcp"],
      disabled: false,
    });
    expect(fingerprint(claude!)).toBe(fingerprint(codex!));
    expect(fingerprint(claude!)).toBe(fingerprint(agy!));
  });

  it("maps Codex env pass-through and bearer variables both ways", () => {
    const def = fromCodex({
      url: "https://mcp.example.com/mcp",
      bearer_token_env_var: "EX_TOKEN",
      env_http_headers: { "X-Org": "EX_ORG" },
      http_headers: { "X-Static": "1" },
    })!;
    expect(def.headers).toEqual({
      Authorization: "Bearer ${EX_TOKEN}",
      "X-Org": "${EX_ORG}",
      "X-Static": "1",
    });
    expect(toCodex(def)).toEqual({
      url: "https://mcp.example.com/mcp",
      http_headers: { "X-Static": "1" },
      env_http_headers: { "X-Org": "EX_ORG" },
      bearer_token_env_var: "EX_TOKEN",
    });
    const stdio = fromCodex({
      command: "x",
      env_vars: ["API_KEY"],
      env: { A: "1" },
    })!;
    expect(stdio.env).toEqual({ A: "1", API_KEY: "${API_KEY}" });
    expect(toCodex(stdio)).toEqual({
      command: "x",
      env: { A: "1" },
      env_vars: ["API_KEY"],
    });
  });

  it("writes Antigravity entries with serverUrl and resolved references", () => {
    const def = fromClaude({
      type: "http",
      url: "https://a.example/mcp",
      headers: { Authorization: "Bearer ${TOK}" },
    })!;
    expect(toJsonFamily("antigravity", def, { TOK: "abc" })).toEqual({
      serverUrl: "https://a.example/mcp",
      headers: { Authorization: "Bearer abc" },
    });
    expect(fromJsonFamily({ serverUrl: "https://a.example/mcp" })).toEqual({
      transport: "http",
      url: "https://a.example/mcp",
    });
    expect(toClaude(def)).toEqual({
      type: "http",
      url: "https://a.example/mcp",
      headers: { Authorization: "Bearer ${TOK}" },
    });
  });

  it("masks likely secrets in descriptions", () => {
    expect(
      describeDef({
        transport: "stdio",
        command: "npx",
        args: ["-y", "srv", "--api-key", "sk-123", "--token=abc"],
      }),
    ).toBe("npx -y srv --api-key ••• --token=•••");
    expect(
      describeDef({
        transport: "http",
        url: "https://x.example/mcp?userToken=abc",
      }),
    ).toBe("https://x.example/mcp?userToken=•••");
  });
});

describe("config files", () => {
  it("appends a Codex table without touching the rest", () => {
    const original =
      '# my settings\nmodel = "gpt"\n\n[mcp_servers.a]\ncommand = "a"\n';
    const next = appendCodexServer(original, "b-srv", {
      transport: "stdio",
      command: "npx",
      args: ["-y", "b"],
      env: { K: "v" },
    });
    expect(next.startsWith(original.trimEnd())).toBe(true);
    const parsed = parseToml(next) as { mcp_servers: Record<string, unknown> };
    expect(parsed.mcp_servers["b-srv"]).toEqual({
      command: "npx",
      args: ["-y", "b"],
      env: { K: "v" },
    });
    expect(entriesOf("codex", parsed).map((e) => e.name)).toEqual([
      "a",
      "b-srv",
    ]);
  });

  it("edits JSON configs in place, keeping comments", () => {
    const original = '{\n  // keep me\n  "theme": "dark"\n}\n';
    const added = setJsonServer(original, "x", { command: "x" });
    expect(added).toContain("// keep me");
    expect(added).toContain('"mcpServers"');
    const removed = setJsonServer(added, "x", undefined);
    expect(removed).not.toContain('"x"');
  });
});

describe("claude mcp list", () => {
  it("parses statuses, including names with colons", () => {
    const out = [
      "Checking MCP server health…",
      "",
      "claude.ai Notion: https://mcp.notion.com/mcp - ✔ Connected",
      "plugin:posthog:posthog: https://mcp.posthog.com/mcp (HTTP) - ! Needs authentication",
      "plugin:paddle:paddle-live: https://mcp.paddle.com/mcp (HTTP) - ✘ Failed to connect — HTTP 401",
      "plugin:firebase:firebase: npx -y firebase-tools mcp - ! Connected · tools fetch failed — Request timed out",
      "aside: /Users/me/.local/bin/aside mcp - ✔ Connected",
      " └ [Warning] [posthog] mcpServers.posthog: Missing environment variables",
    ].join("\n");
    const parsed = parseClaudeList(out);
    expect(parsed.get("claude.ai Notion")?.state).toBe("connected");
    expect(parsed.get("plugin:posthog:posthog")?.state).toBe("auth");
    expect(parsed.get("plugin:paddle:paddle-live")).toEqual({
      state: "failed",
      message: "HTTP 401",
    });
    expect(parsed.get("plugin:firebase:firebase")?.state).toBe("failed");
    expect(parsed.get("aside")?.state).toBe("connected");
    expect(parsed.size).toBe(5);
  });
});

describe("view model", () => {
  const summary = (fp: string) => ({
    transport: "stdio" as const,
    target: "x",
    envKeys: [],
    headerKeys: [],
    fingerprint: fp,
    mirrorOf: null,
  });
  const snapshot: Snapshot = {
    project: null,
    globalOnly: [],
    providers: [
      {
        providerId: "claude-code",
        displayName: "Claude Code",
        harness: "claude",
        logoUrl: null,
        glyph: null,
        iconTint: null,
      },
      {
        providerId: "codex",
        displayName: "Codex",
        harness: "codex",
        logoUrl: null,
        glyph: null,
        iconTint: null,
      },
    ],
    scan: {
      scannedAt: "",
      reads: [
        {
          harness: "claude",
          path: "",
          status: "loaded",
          issue: null,
          entries: [
            { name: "a", summary: summary("1"), disabled: false },
            { name: "b", summary: summary("2"), disabled: false },
          ],
        },
        {
          harness: "codex",
          path: "",
          status: "loaded",
          issue: null,
          entries: [{ name: "a", summary: summary("9"), disabled: false }],
        },
      ],
      library: [
        { name: "a", origin: "claude", summary: summary("1"), updatedAt: "" },
        { name: "b", origin: "claude", summary: summary("2"), updatedAt: "" },
        { name: "c", origin: "codex", summary: summary("3"), updatedAt: "" },
      ],
    },
    checks: {
      claude: {
        statuses: {
          a: { state: "connected", message: "Connected" },
          b: { state: "auth", message: "Sign-in required" },
        },
        externals: [],
        error: null,
      },
    },
    checking: ["codex"],
    checkedAt: null,
    error: null,
  };

  it("merges providers into one row per server", () => {
    const rows = buildRows(snapshot);
    expect(rows.map((r) => r.name)).toEqual(["a", "b", "c"]);
    expect(rows[0].cells.codex).toMatchObject({
      state: "checking",
      differs: true,
    });
    expect(rows[1].missing).toEqual(["codex"]);
    expect(rows[2].installedCount).toBe(0);
  });

  it("groups a provider's servers by health", () => {
    const groups = groupForProvider(buildRows(snapshot), "claude");
    expect(groups.working.map((r) => r.name)).toEqual(["a"]);
    expect(groups.attention.map((r) => r.name)).toEqual(["b"]);
    expect(groups.missing.map((r) => r.name)).toEqual(["c"]);
  });
});
