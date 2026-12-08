// Turns BB's active code theme (a VS Code theme document) into a CodeMirror
// theme, so the editor matches BB's own highlighter in every palette.
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { tags as t, type Tag } from "@lezer/highlight";
import type { PluginCodeThemeData } from "@get-bb/plugin-sdk/app";

type Rule = PluginCodeThemeData["tokenColors"][number];

interface StyleSpec {
  color?: string;
  fontStyle?: string;
  fontWeight?: string;
  textDecoration?: string;
}

/** The longest selector in `rules` that is a prefix of one of `scopes`, earliest scope first. */
export function styleForScopes(rules: readonly Rule[], scopes: readonly string[]): StyleSpec | null {
  for (const scope of scopes) {
    let best: { length: number; rule: Rule } | null = null;
    for (const rule of rules) {
      if (rule.scope === undefined || !rule.settings.foreground && !rule.settings.fontStyle) continue;
      const selectors = (Array.isArray(rule.scope) ? rule.scope : String(rule.scope).split(","))
        .map((selector) => selector.trim().split(/\s+/).at(-1) ?? "")
        .filter(Boolean);
      for (const selector of selectors) {
        if (scope === selector || scope.startsWith(`${selector}.`)) {
          if (best === null || selector.length > best.length) best = { length: selector.length, rule };
        }
      }
    }
    if (best !== null) {
      const fontStyle = best.rule.settings.fontStyle ?? "";
      return {
        ...(best.rule.settings.foreground ? { color: best.rule.settings.foreground } : {}),
        ...(fontStyle.includes("italic") ? { fontStyle: "italic" } : {}),
        ...(fontStyle.includes("bold") ? { fontWeight: "bold" } : {}),
        ...(fontStyle.includes("underline") ? { textDecoration: "underline" } : {}),
      };
    }
  }
  return null;
}

const TAG_SCOPES: [Tag | Tag[], string[]][] = [
  [t.comment, ["comment"]],
  [[t.lineComment, t.blockComment], ["comment"]],
  [t.docComment, ["comment.block.documentation", "comment"]],
  [[t.keyword, t.controlKeyword, t.moduleKeyword], ["keyword.control", "keyword"]],
  [[t.definitionKeyword, t.modifier], ["storage.type", "storage.modifier", "keyword"]],
  [t.operatorKeyword, ["keyword.operator.new", "keyword.operator", "keyword"]],
  [t.operator, ["keyword.operator"]],
  [[t.string, t.special(t.string)], ["string"]],
  [t.docString, ["string"]],
  [t.regexp, ["string.regexp", "string"]],
  [t.escape, ["constant.character.escape", "constant.character"]],
  [t.number, ["constant.numeric", "constant"]],
  [[t.bool, t.null, t.atom], ["constant.language", "constant"]],
  [t.self, ["variable.language", "keyword"]],
  [t.variableName, ["variable.other.readwrite", "variable"]],
  [t.definition(t.variableName), ["variable.other.readwrite", "variable"]],
  [t.constant(t.variableName), ["variable.other.constant", "constant"]],
  [[t.function(t.variableName), t.function(t.definition(t.variableName))], ["entity.name.function", "support.function"]],
  [t.propertyName, ["variable.other.property", "support.type.property-name", "meta.object-literal.key", "variable"]],
  [t.function(t.propertyName), ["entity.name.function", "support.function"]],
  [t.definition(t.propertyName), ["variable.other.property", "meta.object-literal.key", "variable"]],
  [[t.typeName, t.className, t.namespace], ["entity.name.type", "support.type", "entity.name.class", "storage.type"]],
  [t.tagName, ["entity.name.tag"]],
  [t.attributeName, ["entity.other.attribute-name"]],
  [t.attributeValue, ["string"]],
  [t.labelName, ["entity.name.label", "variable"]],
  [[t.meta, t.annotation], ["meta.decorator", "entity.name.function.decorator", "storage.type.annotation", "comment"]],
  [t.processingInstruction, ["meta.preprocessor", "keyword.control"]],
  [[t.punctuation, t.separator], ["punctuation"]],
  [[t.bracket, t.angleBracket, t.squareBracket, t.paren, t.brace], ["punctuation", "meta.brace"]],
  [t.heading, ["markup.heading", "entity.name.section"]],
  [t.emphasis, ["markup.italic"]],
  [t.strong, ["markup.bold"]],
  [[t.link, t.url], ["markup.underline.link", "string.other.link"]],
  [t.monospace, ["markup.inline.raw", "markup.raw"]],
  [t.quote, ["markup.quote"]],
  [t.list, ["markup.list", "punctuation.definition.list"]],
  [t.inserted, ["markup.inserted"]],
  [t.deleted, ["markup.deleted"]],
  [t.changed, ["markup.changed"]],
  [t.invalid, ["invalid"]],
];

const FALLBACK_HIGHLIGHT = HighlightStyle.define([
  { tag: t.comment, color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: [t.keyword, t.definitionKeyword, t.modifier, t.controlKeyword], color: "var(--primary)" },
  { tag: [t.string, t.regexp], color: "var(--foreground)", opacity: "0.85" },
]);

function color(colors: Readonly<Record<string, string>>, key: string, fallback: string): string {
  return colors[key] ?? fallback;
}

export function editorTheme(theme: PluginCodeThemeData | null): Extension {
  const fontFamily = "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)";
  if (theme === null) {
    return [
      EditorView.theme({
        "&": { color: "var(--foreground)", backgroundColor: "transparent" },
        ".cm-content": { fontFamily },
        ".cm-gutters": { backgroundColor: "transparent", color: "var(--muted-foreground)", border: "none" },
      }),
      syntaxHighlighting(FALLBACK_HIGHLIGHT),
    ];
  }
  const colors = theme.colors;
  const fg = color(colors, "editor.foreground", theme.fg);
  const bg = color(colors, "editor.background", theme.bg);
  const selection = color(colors, "editor.selectionBackground", theme.type === "dark" ? "#264f78" : "#add6ff");
  const view = EditorView.theme(
    {
      "&": { color: fg, backgroundColor: bg },
      ".cm-content": { fontFamily, caretColor: color(colors, "editorCursor.foreground", fg) },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: color(colors, "editorCursor.foreground", fg) },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        { backgroundColor: selection },
      ".cm-activeLine": { backgroundColor: color(colors, "editor.lineHighlightBackground", "transparent") },
      ".cm-gutters": {
        backgroundColor: color(colors, "editorGutter.background", bg),
        color: color(colors, "editorLineNumber.foreground", "var(--muted-foreground)"),
        border: "none",
      },
      ".cm-activeLineGutter": {
        backgroundColor: "transparent",
        color: color(colors, "editorLineNumber.activeForeground", fg),
      },
      ".cm-selectionMatch": {
        backgroundColor: color(colors, "editor.selectionHighlightBackground", "rgba(128,128,128,0.2)"),
      },
      "&.cm-focused .cm-matchingBracket": {
        backgroundColor: color(colors, "editorBracketMatch.background", "rgba(128,128,128,0.25)"),
        outline: `1px solid ${color(colors, "editorBracketMatch.border", "transparent")}`,
      },
      ".cm-searchMatch": {
        backgroundColor: color(colors, "editor.findMatchHighlightBackground", "rgba(234,92,0,0.33)"),
      },
      ".cm-searchMatch.cm-searchMatch-selected": {
        backgroundColor: color(colors, "editor.findMatchBackground", "rgba(81,92,106,0.6)"),
      },
      ".cm-foldPlaceholder": { backgroundColor: "transparent", border: "none", color: "var(--muted-foreground)" },
      ".cm-tooltip": {
        backgroundColor: color(colors, "editorWidget.background", bg),
        color: fg,
        border: `1px solid ${color(colors, "editorWidget.border", "var(--border)")}`,
      },
      ".cm-panels": { backgroundColor: color(colors, "editorWidget.background", bg), color: fg },
    },
    { dark: theme.type === "dark" },
  );
  const specs = TAG_SCOPES.flatMap(([tag, scopes]) => {
    const style = styleForScopes(theme.tokenColors, scopes);
    return style === null ? [] : [{ tag, ...style }];
  });
  return [view, syntaxHighlighting(HighlightStyle.define(specs))];
}
