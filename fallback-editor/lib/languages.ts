import type { Extension } from "@codemirror/state";

type Loader = () => Promise<Extension>;

const legacy = (load: () => Promise<Parameters<typeof import("@codemirror/language").StreamLanguage.define>[0]>): Loader =>
  async () => {
    const [{ StreamLanguage }, mode] = await Promise.all([
      import("@codemirror/language"),
      load(),
    ]);
    return StreamLanguage.define(mode);
  };

const js = (options: { jsx?: boolean; typescript?: boolean }): Loader => async () =>
  (await import("@codemirror/lang-javascript")).javascript(options);

const shell = legacy(async () => (await import("@codemirror/legacy-modes/mode/shell")).shell);
const properties = legacy(async () => (await import("@codemirror/legacy-modes/mode/properties")).properties);
const toml = legacy(async () => (await import("@codemirror/legacy-modes/mode/toml")).toml);
const dockerfile = legacy(async () => (await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile);
const diff = legacy(async () => (await import("@codemirror/legacy-modes/mode/diff")).diff);
const clike = (name: "kotlin" | "scala" | "csharp" | "dart" | "objectiveC") =>
  legacy(async () => (await import("@codemirror/legacy-modes/mode/clike"))[name]);

const BY_EXTENSION: Record<string, Loader> = {
  js: js({ jsx: true }),
  jsx: js({ jsx: true }),
  mjs: js({}),
  cjs: js({}),
  ts: js({ typescript: true }),
  mts: js({ typescript: true }),
  cts: js({ typescript: true }),
  tsx: js({ typescript: true, jsx: true }),
  json: async () => (await import("@codemirror/lang-json")).json(),
  jsonc: async () => (await import("@codemirror/lang-json")).json(),
  json5: async () => (await import("@codemirror/lang-json")).json(),
  css: async () => (await import("@codemirror/lang-css")).css(),
  scss: async () => (await import("@codemirror/lang-css")).css(),
  less: async () => (await import("@codemirror/lang-css")).css(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  htm: async () => (await import("@codemirror/lang-html")).html(),
  vue: async () => (await import("@codemirror/lang-html")).html(),
  svelte: async () => (await import("@codemirror/lang-html")).html(),
  astro: async () => (await import("@codemirror/lang-html")).html(),
  xml: async () => (await import("@codemirror/lang-xml")).xml(),
  svg: async () => (await import("@codemirror/lang-xml")).xml(),
  plist: async () => (await import("@codemirror/lang-xml")).xml(),
  md: async () => (await import("@codemirror/lang-markdown")).markdown(),
  mdx: async () => (await import("@codemirror/lang-markdown")).markdown(),
  markdown: async () => (await import("@codemirror/lang-markdown")).markdown(),
  yaml: async () => (await import("@codemirror/lang-yaml")).yaml(),
  yml: async () => (await import("@codemirror/lang-yaml")).yaml(),
  py: async () => (await import("@codemirror/lang-python")).python(),
  pyi: async () => (await import("@codemirror/lang-python")).python(),
  rs: async () => (await import("@codemirror/lang-rust")).rust(),
  go: async () => (await import("@codemirror/lang-go")).go(),
  c: async () => (await import("@codemirror/lang-cpp")).cpp(),
  h: async () => (await import("@codemirror/lang-cpp")).cpp(),
  cc: async () => (await import("@codemirror/lang-cpp")).cpp(),
  cpp: async () => (await import("@codemirror/lang-cpp")).cpp(),
  cxx: async () => (await import("@codemirror/lang-cpp")).cpp(),
  hpp: async () => (await import("@codemirror/lang-cpp")).cpp(),
  hh: async () => (await import("@codemirror/lang-cpp")).cpp(),
  m: clike("objectiveC"),
  mm: clike("objectiveC"),
  java: async () => (await import("@codemirror/lang-java")).java(),
  kt: clike("kotlin"),
  kts: clike("kotlin"),
  scala: clike("scala"),
  cs: clike("csharp"),
  dart: clike("dart"),
  php: async () => (await import("@codemirror/lang-php")).php(),
  sql: async () => (await import("@codemirror/lang-sql")).sql(),
  swift: legacy(async () => (await import("@codemirror/legacy-modes/mode/swift")).swift),
  rb: legacy(async () => (await import("@codemirror/legacy-modes/mode/ruby")).ruby),
  lua: legacy(async () => (await import("@codemirror/legacy-modes/mode/lua")).lua),
  pl: legacy(async () => (await import("@codemirror/legacy-modes/mode/perl")).perl),
  r: legacy(async () => (await import("@codemirror/legacy-modes/mode/r")).r),
  jl: legacy(async () => (await import("@codemirror/legacy-modes/mode/julia")).julia),
  hs: legacy(async () => (await import("@codemirror/legacy-modes/mode/haskell")).haskell),
  erl: legacy(async () => (await import("@codemirror/legacy-modes/mode/erlang")).erlang),
  clj: legacy(async () => (await import("@codemirror/legacy-modes/mode/clojure")).clojure),
  groovy: legacy(async () => (await import("@codemirror/legacy-modes/mode/groovy")).groovy),
  gradle: legacy(async () => (await import("@codemirror/legacy-modes/mode/groovy")).groovy),
  proto: legacy(async () => (await import("@codemirror/legacy-modes/mode/protobuf")).protobuf),
  ps1: legacy(async () => (await import("@codemirror/legacy-modes/mode/powershell")).powerShell),
  cmake: legacy(async () => (await import("@codemirror/legacy-modes/mode/cmake")).cmake),
  nginx: legacy(async () => (await import("@codemirror/legacy-modes/mode/nginx")).nginx),
  sh: shell,
  bash: shell,
  zsh: shell,
  fish: shell,
  command: shell,
  env: shell,
  toml: toml,
  ini: properties,
  cfg: properties,
  conf: properties,
  properties: properties,
  editorconfig: properties,
  gitconfig: properties,
  dockerfile: dockerfile,
  diff: diff,
  patch: diff,
};

const BY_FILENAME: Record<string, Loader> = {
  dockerfile: dockerfile,
  containerfile: dockerfile,
  makefile: shell,
  gnumakefile: shell,
  justfile: shell,
  procfile: shell,
  gemfile: BY_EXTENSION.rb!,
  rakefile: BY_EXTENSION.rb!,
  podfile: BY_EXTENSION.rb!,
  brewfile: BY_EXTENSION.rb!,
  "cmakelists.txt": BY_EXTENSION.cmake!,
  ".bashrc": shell,
  ".bash_profile": shell,
  ".zshrc": shell,
  ".zprofile": shell,
  ".zshenv": shell,
  ".profile": shell,
  ".npmrc": properties,
  ".gitconfig": properties,
  ".gitattributes": properties,
  ".gitignore": shell,
  ".dockerignore": shell,
  ".prettierignore": shell,
  ".eslintignore": shell,
  ".editorconfig": properties,
  ".prettierrc": BY_EXTENSION.json!,
  ".eslintrc": BY_EXTENSION.json!,
  ".babelrc": BY_EXTENSION.json!,
  "tsconfig.json": BY_EXTENSION.json!,
};

/** The extensions a panel tab opens in this editor (BB's Monaco list, plus a few). */
export const OPENER_EXTENSIONS: readonly string[] = Object.keys(BY_EXTENSION)
  // Markdown and HTML keep BB's rendered preview by default, like BB's own editor.
  .filter((extension) => !["md", "markdown", "html", "htm", "svg", "mdx"].includes(extension))
  .concat(["txt", "text", "log", "csv", "tsv", "lock", "rst", "adoc", "tf", "tfvars", "hcl", "graphql", "gql", "zig", "ex", "exs", "fs", "bat", "cmd"])
  .filter((extension, index, all) => all.indexOf(extension) === index);

export function basename(filePath: string): string {
  return filePath.split(/[\\/]/).at(-1) ?? filePath;
}

export function languageLoaderFor(filePath: string): Loader | null {
  const name = basename(filePath).toLowerCase();
  const byName = BY_FILENAME[name];
  if (byName) return byName;
  if (name.startsWith(".env")) return shell;
  if (name.startsWith("dockerfile.") || name.endsWith(".dockerfile")) return dockerfile;
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return null;
  return BY_EXTENSION[name.slice(dot + 1)] ?? null;
}
