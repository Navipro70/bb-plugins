import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  installServer,
  readProjectConfig,
  removeCodexServer,
  removeServer,
  setServerEnabled,
} from "../src/config";

const CODEX = `# keep me
model = "o3"

[mcp_servers."firebase"]
command = "npx"
args = ["-y", "firebase-tools", "mcp"]

[mcp_servers."firebase".env]
TOKEN = "x"

[mcp_servers.metro]
command = "metro-mcp"
`;

describe("project Codex config", () => {
  it("removes a server with its sub-tables and keeps the rest", () => {
    const next = removeCodexServer(CODEX, "firebase");
    expect(next).toBe(`# keep me
model = "o3"

[mcp_servers.metro]
command = "metro-mcp"
`);
    expect(removeCodexServer(next, "metro")).toBe(`# keep me
model = "o3"
`);
  });
  it("refuses a server that is not there", () => {
    expect(() => removeCodexServer(CODEX, "nope")).toThrow();
  });
});

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "mcp-sync-home-"));
  const project = await mkdtemp(join(tmpdir(), "mcp-sync-proj-"));
  await writeFile(
    join(home, ".claude.json"),
    JSON.stringify({
      projects: {
        [project]: {
          mcpServers: { db: { type: "stdio", command: "pg-mcp", args: [] } },
          disabledMcpServers: ["db"],
          disabledMcpjsonServers: [],
        },
      },
    }),
  );
  await writeFile(
    join(project, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        figma: { type: "http", url: "https://mcp.figma.com/mcp" },
        db: { command: "other" },
      },
    }),
  );
  await mkdir(join(home, "codex"));
  await writeFile(join(home, "codex", "config.toml"), "");
  await mkdir(join(project, ".codex"));
  await writeFile(join(project, ".codex", "config.toml"), CODEX);
  const env = { CLAUDE_CONFIG_DIR: home, CODEX_HOME: join(home, "codex") };
  return { home, project, env };
}

describe("project reads", () => {
  it("merges Claude's local block with the repo's .mcp.json", async () => {
    const { project, env } = await fixture();
    const read = await readProjectConfig("claude", project, env);
    expect(
      read.entries.map((e) => [e.name, e.disabled, !!e.shared, !!e.pending]),
    ).toEqual([
      ["db", true, false, false],
      // Not approved yet, so Claude Code skips it.
      ["figma", true, true, true],
    ]);
  });
  it("flags an untrusted Codex project", async () => {
    const { project, env } = await fixture();
    const read = await readProjectConfig("codex", project, env);
    expect(read.entries.map((e) => e.name)).toEqual(["firebase", "metro"]);
    expect(read.issue).toMatch(/trust/);
  });
  it("keeps Antigravity's project servers in a workspace plugin", async () => {
    const { project, env } = await fixture();
    await installServer(
      "antigravity",
      "docs",
      { transport: "http", url: "https://docs.example.com/mcp" },
      env,
      project,
    );
    const dir = join(project, ".agents", "plugins", "project");
    expect(JSON.parse(await readFile(join(dir, "plugin.json"), "utf8")).name).toBe(
      "project",
    );
    await setServerEnabled("antigravity", "docs", false, env, project);
    let read = await readProjectConfig("antigravity", project, env);
    expect(read.entries.map((e) => [e.name, e.disabled])).toEqual([["docs", true]]);
    // Antigravity ignores `disabled` here, so the server leaves its config.
    expect(
      JSON.parse(await readFile(join(dir, "mcp_config.json"), "utf8")).mcpServers,
    ).toEqual({});
    await setServerEnabled("antigravity", "docs", true, env, project);
    read = await readProjectConfig("antigravity", project, env);
    expect(read.entries.map((e) => [e.name, e.disabled])).toEqual([["docs", false]]);
    await removeServer("antigravity", "docs", env, project);
    await expect(readFile(join(dir, "plugin.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(project, ".agents"), "utf8")).rejects.toThrow();
  });
  it("turns Claude project servers on and off where Claude reads it", async () => {
    const { home, project, env } = await fixture();
    await setServerEnabled("claude", "db", true, env, project);
    await setServerEnabled("claude", "figma", true, env, project);
    const block = JSON.parse(await readFile(join(home, ".claude.json"), "utf8"))
      .projects[project];
    expect(block.disabledMcpServers).toEqual([]);
    const local = join(project, ".claude", "settings.local.json");
    expect(JSON.parse(await readFile(local, "utf8"))).toEqual({
      enabledMcpjsonServers: ["figma"],
    });
    expect(
      (await readProjectConfig("claude", project, env)).entries.map((e) => e.disabled),
    ).toEqual([false, false]);
    await setServerEnabled("claude", "figma", false, env, project);
    expect(JSON.parse(await readFile(local, "utf8"))).toEqual({
      disabledMcpjsonServers: ["figma"],
    });
  });
});

describe("Antigravity sign-ins", () => {
  it("matches a saved MCP sign-in by server name only", async () => {
    const { hasAntigravitySignIn } = await import("../src/status");
    const saved = ["mcp-oauth:21st", "mcp-oauth:linear"];
    expect(hasAntigravitySignIn(saved, "21st")).toBe(true);
    expect(hasAntigravitySignIn(saved, "Linear")).toBe(true);
    expect(hasAntigravitySignIn(saved, "1st")).toBe(false);
    expect(hasAntigravitySignIn([], "21st")).toBe(false);
  });
});
