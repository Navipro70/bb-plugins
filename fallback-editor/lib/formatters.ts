// Finds the formatters and linters a project already uses for a file and runs
// them over the editor buffer, the way VS Code's format-on-save does. Nothing
// is configured here: a tool runs only when the project has it.
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { FormatDiagnostic, FormatOutput } from "../contract.js";
import { run, toolPath, type RunResult } from "./run.js";

export interface FsProbe {
  isFile(filePath: string): boolean;
  isExecutable(filePath: string): boolean;
  readText(filePath: string): string | null;
  /** Directories searched for tools that aren't in the project. */
  pathDirs(): string[];
}

export const nodeFsProbe: FsProbe = {
  isFile(filePath) {
    try {
      return statSync(filePath).isFile();
    } catch {
      return false;
    }
  },
  isExecutable(filePath) {
    try {
      accessSync(filePath, constants.X_OK);
      return statSync(filePath).isFile();
    } catch {
      return false;
    }
  },
  readText(filePath) {
    try {
      return readFileSync(filePath, "utf8");
    } catch {
      return null;
    }
  },
  pathDirs() {
    return toolPath().split(path.delimiter).filter(Boolean);
  },
};

export type StepKind = "stdout" | "eslint";

export interface Step {
  tool: string;
  command: string;
  args: string[];
  cwd: string;
  kind: StepKind;
  timeoutMs: number;
}

const JS_EXTS = ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"];
const ESLINT_EXTS = [...JS_EXTS, "vue", "svelte", "astro"];
const BIOME_EXTS = [...JS_EXTS, "json", "jsonc", "css", "graphql", "gql"];
const DPRINT_EXTS = [...JS_EXTS, "json", "jsonc", "md", "toml", "css", "scss", "less", "yaml", "yml"];
const PRETTIER_EXTS = [
  ...JS_EXTS,
  "json",
  "jsonc",
  "json5",
  "css",
  "scss",
  "less",
  "vue",
  "svelte",
  "astro",
  "graphql",
  "gql",
  "md",
  "mdx",
  "markdown",
  "yaml",
  "yml",
  "html",
  "htm",
  "hbs",
  "handlebars",
];
const CLANG_EXTS = ["c", "h", "cc", "cpp", "cxx", "hpp", "hh", "m", "mm", "proto"];

const PRETTIER_CONFIGS = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.json5",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.toml",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.ts",
  ".prettierrc.cts",
  ".prettierrc.mts",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "prettier.config.ts",
  "prettier.config.cts",
  "prettier.config.mts",
];
const ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  "eslint.config.mts",
  "eslint.config.cts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yaml",
  ".eslintrc.yml",
];

const MAX_DEPTH = 64;

export function extensionOf(filePath: string): string {
  const name = path.basename(filePath);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** The file's directory, then each parent up to the filesystem root. */
export function ancestors(startDir: string): string[] {
  const dirs: string[] = [];
  let current = path.resolve(startDir);
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function findUp(
  fs: FsProbe,
  startDir: string,
  names: readonly string[],
): string | null {
  for (const dir of ancestors(startDir)) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** The nearest package.json whose top-level object has `key`. */
function findPackageKey(
  fs: FsProbe,
  startDir: string,
  key: string,
): string | null {
  for (const dir of ancestors(startDir)) {
    const pkg = path.join(dir, "package.json");
    const text = fs.readText(pkg);
    if (text === null) continue;
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed && typeof parsed === "object" && key in parsed) return pkg;
    } catch {
      // A broken package.json says nothing about tooling.
    }
  }
  return null;
}

/** The nearest pyproject.toml that has a `[tool.<name>]` table. */
function findPyprojectTool(
  fs: FsProbe,
  startDir: string,
  name: string,
): string | null {
  const header = new RegExp(`^\\[tool\\.${name}(\\.|\\])`, "m");
  for (const dir of ancestors(startDir)) {
    const file = path.join(dir, "pyproject.toml");
    const text = fs.readText(file);
    if (text !== null && header.test(text)) return file;
  }
  return null;
}

function findNodeBin(fs: FsProbe, startDir: string, name: string): string | null {
  for (const dir of ancestors(startDir)) {
    const candidate = path.join(dir, "node_modules", ".bin", name);
    if (fs.isExecutable(candidate)) return candidate;
  }
  return null;
}

function findVenvBin(fs: FsProbe, startDir: string, name: string): string | null {
  for (const dir of ancestors(startDir)) {
    for (const venv of [".venv", "venv", "env"]) {
      const candidate = path.join(dir, venv, "bin", name);
      if (fs.isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function which(fs: FsProbe, name: string): string | null {
  for (const dir of fs.pathDirs()) {
    const candidate = path.join(dir, name);
    if (fs.isExecutable(candidate)) return candidate;
  }
  return null;
}

function rustEdition(fs: FsProbe, cargoToml: string | null): string {
  if (cargoToml === null) return "2021";
  const match = /^\s*edition\s*=\s*"(\d{4})"/m.exec(fs.readText(cargoToml) ?? "");
  return match?.[1] ?? "2021";
}

/**
 * The tools to run over `filePath`, in order. Formatters first (at most one),
 * then the linter's autofix, so the linter's problems match the final text.
 */
export interface PlanOptions {
  format: boolean;
  lint: boolean;
}

export function planFor(
  filePath: string,
  { format, lint }: PlanOptions,
  fs: FsProbe = nodeFsProbe,
): Step[] {
  const ext = extensionOf(filePath);
  const dir = path.dirname(filePath);
  const steps: Step[] = [];
  const fmt = (tool: string, command: string, args: string[], cwd: string): Step => ({
    tool,
    command,
    args,
    cwd,
    kind: "stdout",
    timeoutMs: 15_000,
  });

  // With formatting off, behave as if a formatter already claimed the file.
  let formatted = !format;

  if (BIOME_EXTS.includes(ext)) {
    const config = findUp(fs, dir, ["biome.json", "biome.jsonc"]);
    const bin = config ? (findNodeBin(fs, dir, "biome") ?? which(fs, "biome")) : null;
    if (config && bin) {
      steps.push(
        fmt(
          "biome",
          bin,
          lint
            ? ["check", "--write", `--stdin-file-path=${filePath}`]
            : ["format", `--stdin-file-path=${filePath}`],
          path.dirname(config),
        ),
      );
      formatted = true;
    }
  }

  if (!formatted && DPRINT_EXTS.includes(ext)) {
    const config = findUp(fs, dir, ["dprint.json", ".dprint.json", "dprint.jsonc", ".dprint.jsonc"]);
    const bin = config ? (findNodeBin(fs, dir, "dprint") ?? which(fs, "dprint")) : null;
    if (config && bin) {
      steps.push(fmt("dprint", bin, ["fmt", "--stdin", filePath], path.dirname(config)));
      formatted = true;
    }
  }

  if (!formatted && PRETTIER_EXTS.includes(ext)) {
    const config =
      findUp(fs, dir, PRETTIER_CONFIGS) ?? findPackageKey(fs, dir, "prettier");
    const local = findNodeBin(fs, dir, "prettier");
    const bin = local ?? (config ? which(fs, "prettier") : null);
    if (bin) {
      const cwd = config
        ? path.dirname(config)
        : path.dirname(path.dirname(path.dirname(local ?? bin)));
      steps.push(fmt("prettier", bin, ["--stdin-filepath", filePath], cwd));
      formatted = true;
    }
  }

  if (lint && ESLINT_EXTS.includes(ext) && !steps.some((s) => s.tool === "biome")) {
    const config =
      findUp(fs, dir, ESLINT_CONFIGS) ?? findPackageKey(fs, dir, "eslintConfig");
    const bin = config ? findNodeBin(fs, dir, "eslint") : null;
    if (config && bin) {
      steps.push({
        tool: "eslint",
        command: bin,
        args: [
          "--stdin",
          "--stdin-filename",
          filePath,
          "--fix-dry-run",
          "--format",
          "json",
        ],
        cwd: path.dirname(config),
        kind: "eslint",
        timeoutMs: 20_000,
      });
    }
  }

  if (ext === "py" || ext === "pyi") {
    const ruffConfig =
      findUp(fs, dir, ["ruff.toml", ".ruff.toml"]) ?? findPyprojectTool(fs, dir, "ruff");
    const ruff = ruffConfig ? (findVenvBin(fs, dir, "ruff") ?? which(fs, "ruff")) : null;
    const blackConfig = findPyprojectTool(fs, dir, "black");
    const black = blackConfig ? (findVenvBin(fs, dir, "black") ?? which(fs, "black")) : null;
    if (ruffConfig && ruff) {
      if (lint) {
        steps.push(
          fmt("ruff", ruff, ["check", "--fix", "--exit-zero", "--quiet", "--stdin-filename", filePath, "-"], path.dirname(ruffConfig)),
        );
      }
      if (format) {
        steps.push(fmt("ruff", ruff, ["format", "--stdin-filename", filePath, "-"], path.dirname(ruffConfig)));
      }
    } else if (format && blackConfig && black) {
      steps.push(fmt("black", black, ["-q", "--stdin-filename", filePath, "-"], path.dirname(blackConfig)));
    }
  }

  if (!format) return steps;

  if (ext === "go") {
    const gofmt = which(fs, "gofmt");
    if (gofmt) steps.push(fmt("gofmt", gofmt, [], dir));
  }

  if (ext === "rs") {
    const rustfmt = which(fs, "rustfmt");
    if (rustfmt) {
      const cargo = findUp(fs, dir, ["Cargo.toml"]);
      steps.push(
        fmt("rustfmt", rustfmt, ["--emit", "stdout", "--edition", rustEdition(fs, cargo)], cargo ? path.dirname(cargo) : dir),
      );
    }
  }

  if (ext === "swift") {
    const config = findUp(fs, dir, [".swiftformat"]);
    const bin = config ? which(fs, "swiftformat") : null;
    if (config && bin) {
      steps.push(fmt("swiftformat", bin, ["stdin", "--stdinpath", filePath, "--quiet"], path.dirname(config)));
    }
  }

  if (ext === "sh" || ext === "bash") {
    const config = findUp(fs, dir, [".editorconfig"]);
    const bin = config ? which(fs, "shfmt") : null;
    if (config && bin) steps.push(fmt("shfmt", bin, ["--filename", filePath], dir));
  }

  if (ext === "lua") {
    const config = findUp(fs, dir, ["stylua.toml", ".stylua.toml"]);
    const bin = config ? which(fs, "stylua") : null;
    if (config && bin) steps.push(fmt("stylua", bin, ["--stdin-filepath", filePath, "-"], path.dirname(config)));
  }

  if (CLANG_EXTS.includes(ext)) {
    const config = findUp(fs, dir, [".clang-format", "_clang-format"]);
    const bin = config ? which(fs, "clang-format") : null;
    if (config && bin) steps.push(fmt("clang-format", bin, [`--assume-filename=${filePath}`], path.dirname(config)));
  }

  if (ext === "tf" || ext === "tfvars") {
    const bin = which(fs, "terraform") ?? which(fs, "tofu");
    if (bin) steps.push(fmt(path.basename(bin), bin, ["fmt", "-"], dir));
  }

  return steps;
}

// ---------------------------------------------------------------------------
// .editorconfig: the fallback for files no formatter covers.

interface EditorConfigRules {
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
}

export function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i]!;
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i += 1;
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "{") {
      const close = glob.indexOf("}", i);
      if (close === -1) {
        out += "\\{";
      } else {
        const options = glob.slice(i + 1, close).split(",").map((option) => option.replace(/[.+^$()|[\]\\]/g, "\\$&"));
        out += `(?:${options.join("|")})`;
        i = close;
      }
    } else if (ch === "[") {
      const close = glob.indexOf("]", i);
      if (close === -1) {
        out += "\\[";
      } else {
        out += glob.slice(i, close + 1).replace("[!", "[^");
        i = close;
      }
    } else {
      out += ch.replace(/[.+^$()|\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${out}$`);
}

export function editorConfigRules(filePath: string, fs: FsProbe = nodeFsProbe): EditorConfigRules {
  const found: { dir: string; text: string }[] = [];
  for (const dir of ancestors(path.dirname(filePath))) {
    const text = fs.readText(path.join(dir, ".editorconfig"));
    if (text === null) continue;
    found.push({ dir, text });
    if (/^\s*root\s*=\s*true\s*$/im.test(text.split(/^\s*\[/m)[0] ?? "")) break;
  }
  const rules: EditorConfigRules = {};
  // Nearest file wins, so apply from the outermost inward.
  for (const { dir, text } of found.reverse()) {
    const relative = path.relative(dir, filePath).split(path.sep).join("/");
    let matches = false;
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
      const section = /^\[(.*)\]$/.exec(line);
      if (section) {
        const glob = section[1]!.trim();
        const target = glob.includes("/") ? relative : path.basename(filePath);
        const pattern = glob.startsWith("/") ? glob.slice(1) : glob;
        matches = globToRegExp(pattern).test(target);
        continue;
      }
      if (!matches) continue;
      const pair = /^([^=]+)=(.*)$/.exec(line);
      if (!pair) continue;
      const key = pair[1]!.trim().toLowerCase();
      const value = pair[2]!.trim().toLowerCase();
      if (key === "trim_trailing_whitespace") rules.trimTrailingWhitespace = value === "true";
      if (key === "insert_final_newline") rules.insertFinalNewline = value === "true";
    }
  }
  return rules;
}

export function applyEditorConfig(content: string, rules: EditorConfigRules): string {
  let next = content;
  if (rules.trimTrailingWhitespace) next = next.replace(/[ \t]+(?=\r?\n|$)/g, "");
  if (rules.insertFinalNewline && next !== "" && !next.endsWith("\n")) {
    next += next.includes("\r\n") ? "\r\n" : "\n";
  }
  return next;
}

// ---------------------------------------------------------------------------

interface EslintMessage {
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  severity?: number;
  message?: string;
  ruleId?: string | null;
}

export function parseEslintOutput(
  stdout: string,
): { output: string | null; diagnostics: FormatDiagnostic[] } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const result = parsed[0] as { output?: unknown; messages?: unknown };
  const messages = Array.isArray(result.messages) ? (result.messages as EslintMessage[]) : [];
  const diagnostics: FormatDiagnostic[] = [];
  for (const message of messages) {
    if (!message.message) continue;
    if (!message.ruleId && /ignored because of a matching ignore pattern/i.test(message.message)) continue;
    diagnostics.push({
      line: Math.max(1, message.line ?? 1),
      column: Math.max(1, message.column ?? 1),
      endLine: message.endLine ?? null,
      endColumn: message.endColumn ?? null,
      severity: message.severity === 2 ? "error" : "warning",
      message: message.message,
      source: message.ruleId ? `eslint(${message.ruleId})` : "eslint",
    });
  }
  return {
    output: typeof result.output === "string" ? result.output : null,
    diagnostics,
  };
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  ).slice(0, 300);
}

export type Runner = (step: Step, input: string) => Promise<RunResult>;

const defaultRunner: Runner = (step, input) =>
  run(step.command, step.args, { cwd: step.cwd, input, timeoutMs: step.timeoutMs });

export async function formatContent(
  filePath: string,
  content: string,
  plan: PlanOptions,
  options: { fs?: FsProbe; runner?: Runner } = {},
): Promise<FormatOutput> {
  const fs = options.fs ?? nodeFsProbe;
  const runner = options.runner ?? defaultRunner;
  const steps = planFor(filePath, plan, fs);
  let current = content;
  const applied: string[] = [];
  const warnings: string[] = [];
  let diagnostics: FormatDiagnostic[] = [];

  for (const step of steps) {
    const result = await runner(step, current);
    if (result.timedOut) {
      warnings.push(`${step.tool} timed out after ${Math.round(step.timeoutMs / 1000)}s`);
      continue;
    }
    if (step.kind === "eslint") {
      // 0 = clean, 1 = problems left; anything else is a crash or bad config.
      const parsed = result.code === 0 || result.code === 1 ? parseEslintOutput(result.stdout) : null;
      if (parsed === null) {
        warnings.push(`eslint: ${firstLine(result.stderr) || firstLine(result.stdout) || `exit ${result.code}`}`);
        continue;
      }
      if (parsed.output !== null) current = parsed.output;
      diagnostics = parsed.diagnostics;
      if (!applied.includes(step.tool)) applied.push(step.tool);
      continue;
    }
    if (result.code !== 0) {
      warnings.push(`${step.tool}: ${firstLine(result.stderr) || firstLine(result.stdout) || `exit ${result.code}`}`);
      continue;
    }
    if (result.stdout === "" && current.trim() !== "") {
      warnings.push(`${step.tool} returned nothing`);
      continue;
    }
    current = result.stdout;
    if (!applied.includes(step.tool)) applied.push(step.tool);
  }

  if (steps.length === 0 && plan.format) {
    const rules = editorConfigRules(filePath, fs);
    const next = applyEditorConfig(current, rules);
    if (rules.trimTrailingWhitespace || rules.insertFinalNewline) applied.push("editorconfig");
    current = next;
  }

  return { content: current, applied, diagnostics, warnings };
}
