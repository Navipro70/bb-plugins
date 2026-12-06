import { describe, expect, it } from "vitest";
import { parse as parseToml } from "smol-toml";
import { parseServerInput, shellSplit } from "../src/parse";
import {
  deniedNames,
  setClaudeDenied,
  setCodexEnabled,
} from "../src/config";
import { mirrorOf } from "../src/defs";

describe("pasted install snippets", () => {
  it("reads an mcpServers block", () => {
    expect(
      parseServerInput(
        '{"mcpServers": {"linear": {"url": "https://mcp.linear.app/mcp"}, "mem": {"command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"], "env": {"K": "v"}}}}',
      ),
    ).toEqual([
      { name: "linear", def: { transport: "http", url: "https://mcp.linear.app/mcp" } },
      {
        name: "mem",
        def: {
          transport: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-memory"],
          env: { K: "v" },
        },
      },
    ]);
  });

  it("reads a bare entry and names it", () => {
    expect(
      parseServerInput('"ctx": { "command": "npx", "args": ["-y", "ctx7"] }'),
    ).toEqual([
      { name: "ctx", def: { transport: "stdio", command: "npx", args: ["-y", "ctx7"] } },
    ]);
    expect(
      parseServerInput('{"command": "npx", "args": ["-y", "@upstash/context7-mcp"]}'),
    ).toEqual([
      {
        name: "context7",
        def: { transport: "stdio", command: "npx", args: ["-y", "@upstash/context7-mcp"] },
      },
    ]);
  });

  it("reads claude and codex add lines", () => {
    expect(
      parseServerInput(
        'claude mcp add --transport http sentry https://mcp.sentry.dev/mcp -H "X-Org: acme"',
      ),
    ).toEqual([
      {
        name: "sentry",
        def: {
          transport: "http",
          url: "https://mcp.sentry.dev/mcp",
          headers: { "X-Org": "acme" },
        },
      },
    ]);
    expect(
      parseServerInput("claude mcp add -s user -e API_KEY=abc pg -- npx -y pg-mcp --ro"),
    ).toEqual([
      {
        name: "pg",
        def: {
          transport: "stdio",
          command: "npx",
          args: ["-y", "pg-mcp", "--ro"],
          env: { API_KEY: "abc" },
        },
      },
    ]);
    expect(
      parseServerInput("codex mcp add figma --url https://mcp.figma.com/mcp"),
    ).toEqual([
      { name: "figma", def: { transport: "http", url: "https://mcp.figma.com/mcp" } },
    ]);
  });

  it("reads a command, a URL and a Codex table", () => {
    expect(parseServerInput("TOKEN=1 npx -y @acme/mcp-server", "acme")).toEqual([
      {
        name: "acme",
        def: { transport: "stdio", command: "npx", args: ["-y", "@acme/mcp-server"], env: { TOKEN: "1" } },
      },
    ]);
    expect(parseServerInput("https://mcp.notion.com/mcp")).toEqual([
      { name: "notion", def: { transport: "http", url: "https://mcp.notion.com/mcp" } },
    ]);
    expect(
      parseServerInput('[mcp_servers.x]\ncommand = "uvx"\nargs = ["x-mcp"]'),
    ).toEqual([{ name: "x", def: { transport: "stdio", command: "uvx", args: ["x-mcp"] } }]);
  });

  it("splits quoted shell words", () => {
    expect(shellSplit(`a "b c" 'd e' f\\ g ""`)).toEqual(["a", "b c", "d e", "f g", ""]);
  });

  it("rejects text without a server", () => {
    expect(() => parseServerInput('{"theme": "dark"}')).toThrow(/No MCP server/);
  });
});

describe("turning servers off", () => {
  it("toggles one Codex table and leaves the rest alone", () => {
    const original =
      '# keep\n[mcp_servers.a]\ncommand = "a"\n\n[mcp_servers."b-x"]\ncommand = "b"\nenabled = true\n\n[mcp_servers."b-x".env]\nK = "v"\n';
    const off = setCodexEnabled(original, "b-x", false);
    expect(off).toContain("# keep");
    const parsed = parseToml(off) as {
      mcp_servers: Record<string, { enabled?: boolean; env?: unknown }>;
    };
    expect(parsed.mcp_servers["b-x"].enabled).toBe(false);
    expect(parsed.mcp_servers["b-x"].env).toEqual({ K: "v" });
    expect(parsed.mcp_servers.a.enabled).toBeUndefined();
    const on = setCodexEnabled(off, "b-x", true);
    expect((parseToml(on) as typeof parsed).mcp_servers["b-x"].enabled).toBeUndefined();
    const aOff = setCodexEnabled(original, "a", false);
    expect((parseToml(aOff) as typeof parsed).mcp_servers.a.enabled).toBe(false);
  });

  it("edits Claude's deniedMcpServers", () => {
    const original = '{\n  // mine\n  "model": "opus",\n  "deniedMcpServers": [{ "serverUrl": "https://x" }]\n}\n';
    const off = setClaudeDenied(original, "posthog", true);
    expect(off).toContain("// mine");
    expect([...deniedNames(JSON.parse(off.replace("// mine", "")))]).toEqual(["posthog"]);
    const on = setClaudeDenied(off, "posthog", false);
    expect([...deniedNames(JSON.parse(on.replace("// mine", "")))]).toEqual([]);
    expect(on).toContain("serverUrl");
    expect(setClaudeDenied("", "a", true)).toContain('"serverName": "a"');
    expect(
      setClaudeDenied(setClaudeDenied('{\n  "model": "opus"\n}\n', "a", true), "a", false),
    ).not.toContain("deniedMcpServers");
  });
});

describe("Claude mirrors", () => {
  it("recognises a wrapper that launches Claude's entry", () => {
    expect(
      mirrorOf({
        transport: "stdio",
        command: "python3",
        args: [
          "-c",
          "import json,pathlib; s=json.loads((pathlib.Path.home()/'.claude.json').read_text())['mcpServers']['play-store']",
        ],
      }),
    ).toBe("play-store");
    expect(mirrorOf({ transport: "stdio", command: "npx", args: ["x"] })).toBeNull();
  });
});
