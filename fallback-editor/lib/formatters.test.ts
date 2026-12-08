import { describe, expect, it, vi } from "vitest";
import {
  applyEditorConfig,
  editorConfigRules,
  formatContent,
  globToRegExp,
  parseEslintOutput,
  planFor,
  type FsProbe,
  type Step,
} from "./formatters.js";

function fakeFs(files: Record<string, string>, executables: string[] = [], pathDirs: string[] = ["/usr/bin"]): FsProbe {
  return {
    isFile: (p) => p in files || executables.includes(p),
    isExecutable: (p) => executables.includes(p),
    readText: (p) => files[p] ?? null,
    pathDirs: () => pathDirs,
  };
}

const ALL = { format: true, lint: true };

describe("planFor", () => {
  it("uses the project's prettier, then eslint autofix, for a TS file", () => {
    const fs = fakeFs(
      {
        "/repo/package.json": "{}",
        "/repo/.prettierrc": "{}",
        "/repo/eslint.config.js": "export default []",
      },
      ["/repo/node_modules/.bin/prettier", "/repo/node_modules/.bin/eslint"],
    );
    const steps = planFor("/repo/src/a.ts", ALL, fs);
    expect(steps.map((s) => s.tool)).toEqual(["prettier", "eslint"]);
    expect(steps[0]).toMatchObject({
      command: "/repo/node_modules/.bin/prettier",
      args: ["--stdin-filepath", "/repo/src/a.ts"],
      cwd: "/repo",
    });
    expect(steps[1]!.args).toContain("--fix-dry-run");
  });

  it("finds prettier in a monorepo root and a config in package.json", () => {
    const fs = fakeFs(
      { "/mono/package.json": JSON.stringify({ prettier: { semi: false } }), "/mono/apps/web/package.json": "{}" },
      ["/mono/node_modules/.bin/prettier"],
    );
    const steps = planFor("/mono/apps/web/src/x.tsx", ALL, fs);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ tool: "prettier", cwd: "/mono" });
  });

  it("prefers biome when the project has biome.json, and skips eslint", () => {
    const fs = fakeFs(
      { "/repo/biome.json": "{}", "/repo/.prettierrc": "{}", "/repo/eslint.config.js": "" },
      ["/repo/node_modules/.bin/biome", "/repo/node_modules/.bin/prettier", "/repo/node_modules/.bin/eslint"],
    );
    const steps = planFor("/repo/a.ts", ALL, fs);
    expect(steps.map((s) => s.tool)).toEqual(["biome"]);
    expect(steps[0]!.args[0]).toBe("check");
    expect(planFor("/repo/a.ts", { format: true, lint: false }, fs)[0]!.args[0]).toBe("format");
  });

  it("does nothing for a project without tools", () => {
    expect(planFor("/repo/a.ts", ALL, fakeFs({}))).toEqual([]);
  });

  it("lint-only keeps eslint but drops the formatter", () => {
    const fs = fakeFs(
      { "/repo/.prettierrc": "{}", "/repo/.eslintrc.json": "{}" },
      ["/repo/node_modules/.bin/prettier", "/repo/node_modules/.bin/eslint"],
    );
    expect(planFor("/repo/a.js", { format: false, lint: true }, fs).map((s) => s.tool)).toEqual(["eslint"]);
  });

  it("runs ruff from the venv when pyproject configures it", () => {
    const fs = fakeFs(
      { "/py/pyproject.toml": "[project]\nname='x'\n\n[tool.ruff]\nline-length = 100\n" },
      ["/py/.venv/bin/ruff"],
    );
    const steps = planFor("/py/pkg/mod.py", ALL, fs);
    expect(steps.map((s) => `${s.tool}:${s.args[0]}`)).toEqual(["ruff:check", "ruff:format"]);
    expect(steps[1]!.command).toBe("/py/.venv/bin/ruff");
  });

  it("uses gofmt and rustfmt from PATH with the crate's edition", () => {
    const fs = fakeFs(
      { "/rs/Cargo.toml": '[package]\nname = "x"\nedition = "2024"\n' },
      ["/usr/bin/gofmt", "/usr/bin/rustfmt"],
    );
    expect(planFor("/go/main.go", ALL, fs)[0]).toMatchObject({ tool: "gofmt", command: "/usr/bin/gofmt" });
    expect(planFor("/rs/src/lib.rs", ALL, fs)[0]!.args).toEqual(["--emit", "stdout", "--edition", "2024"]);
  });

  it("needs a .swiftformat file before running swiftformat", () => {
    const exe = ["/usr/bin/swiftformat"];
    expect(planFor("/app/A.swift", ALL, fakeFs({}, exe))).toEqual([]);
    expect(planFor("/app/A.swift", ALL, fakeFs({ "/app/.swiftformat": "" }, exe))[0]!.tool).toBe("swiftformat");
  });
});

describe("editorconfig", () => {
  it("converts globs", () => {
    expect(globToRegExp("*.{js,ts}").test("a.ts")).toBe(true);
    expect(globToRegExp("*.{js,ts}").test("a.py")).toBe(false);
    expect(globToRegExp("*").test(".env")).toBe(true);
    expect(globToRegExp("lib/**.js").test("lib/a/b.js")).toBe(true);
    expect(globToRegExp("[Mm]akefile").test("makefile")).toBe(true);
  });

  it("reads the nearest rules over the outer ones and stops at root", () => {
    const fs = fakeFs({
      "/.editorconfig": "[*]\ninsert_final_newline = false\n",
      "/repo/.editorconfig": "root = true\n\n[*]\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n\n[*.md]\ntrim_trailing_whitespace = false\n",
    });
    expect(editorConfigRules("/repo/.env", fs)).toEqual({ trimTrailingWhitespace: true, insertFinalNewline: true });
    expect(editorConfigRules("/repo/README.md", fs)).toEqual({ trimTrailingWhitespace: false, insertFinalNewline: true });
  });

  it("trims trailing whitespace and adds a final newline", () => {
    expect(applyEditorConfig("A=1  \nB=2\t", { trimTrailingWhitespace: true, insertFinalNewline: true })).toBe("A=1\nB=2\n");
    expect(applyEditorConfig("", { insertFinalNewline: true })).toBe("");
  });
});

describe("formatContent", () => {
  const fs = fakeFs(
    { "/repo/.prettierrc": "{}", "/repo/eslint.config.js": "" },
    ["/repo/node_modules/.bin/prettier", "/repo/node_modules/.bin/eslint"],
  );

  it("chains prettier then eslint and returns eslint's problems", async () => {
    const runner = vi.fn(async (step: Step, input: string) => {
      if (step.tool === "prettier") return { code: 0, stdout: input.replace("a=1", "a = 1;"), stderr: "", timedOut: false };
      return {
        code: 1,
        stdout: JSON.stringify([
          {
            output: "const a = 1;\n",
            messages: [{ line: 1, column: 7, endLine: 1, endColumn: 8, severity: 2, message: "'a' is unused", ruleId: "no-unused-vars" }],
          },
        ]),
        stderr: "",
        timedOut: false,
      };
    });
    const out = await formatContent("/repo/a.js", "let a=1\n", ALL, { fs, runner });
    expect(out.applied).toEqual(["prettier", "eslint"]);
    expect(out.content).toBe("const a = 1;\n");
    expect(out.diagnostics).toEqual([
      { line: 1, column: 7, endLine: 1, endColumn: 8, severity: "error", message: "'a' is unused", source: "eslint(no-unused-vars)" },
    ]);
    expect(runner.mock.calls[1]![1]).toBe("let a = 1;\n");
  });

  it("keeps going when a tool fails, and says why", async () => {
    const runner = vi.fn(async (step: Step, input: string) =>
      step.tool === "prettier"
        ? { code: 2, stdout: "", stderr: "[error] a.js: SyntaxError: Unexpected token (1:5)\n", timedOut: false }
        : { code: 0, stdout: JSON.stringify([{ messages: [] }]), stderr: "", timedOut: false },
    );
    const out = await formatContent("/repo/a.js", "let (\n", ALL, { fs, runner });
    expect(out.content).toBe("let (\n");
    expect(out.applied).toEqual(["eslint"]);
    expect(out.warnings).toEqual(["prettier: [error] a.js: SyntaxError: Unexpected token (1:5)"]);
  });

  it("ignores empty formatter output for a non-empty file", async () => {
    const runner = vi.fn(async () => ({ code: 0, stdout: "", stderr: "", timedOut: false }));
    const out = await formatContent("/repo/a.css", "a{}", { format: true, lint: false }, { fs, runner });
    expect(out.content).toBe("a{}");
    expect(out.warnings).toEqual(["prettier returned nothing"]);
  });

  it("falls back to .editorconfig when no tool covers the file", async () => {
    const ecFs = fakeFs({ "/repo/.editorconfig": "root=true\n[*]\ntrim_trailing_whitespace=true\ninsert_final_newline=true\n" });
    const out = await formatContent("/repo/.env", "A=1 ", ALL, { fs: ecFs, runner: vi.fn() });
    expect(out).toEqual({ content: "A=1\n", applied: ["editorconfig"], diagnostics: [], warnings: [] });
  });
});

describe("parseEslintOutput", () => {
  it("drops the 'file ignored' notice", () => {
    const parsed = parseEslintOutput(
      JSON.stringify([{ messages: [{ severity: 1, message: "File ignored because of a matching ignore pattern." }] }]),
    );
    expect(parsed).toEqual({ output: null, diagnostics: [] });
  });

  it("returns null for non-JSON output", () => {
    expect(parseEslintOutput("Oops! Something went wrong!")).toBeNull();
  });
});
