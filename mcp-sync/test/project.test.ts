import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  readProjectConfig,
  removeCodexServer,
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
  it("has no Antigravity project servers", async () => {
    const { project, env } = await fixture();
    const read = await readProjectConfig("antigravity", project, env);
    expect(read.entries).toEqual([]);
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
