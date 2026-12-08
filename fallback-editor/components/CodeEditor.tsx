import { useCallback, useEffect, useRef, useState } from "react";
import { experimental_useCodeTheme, useRpc } from "@get-bb/plugin-sdk/app";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { lintGutter, lintKeymap, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Annotation, Compartment, EditorState, type Text } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import type { rpcContract } from "../server.js";
import type { FormatDiagnostic } from "../contract.js";
import type { ResolvedFileTarget } from "../lib/targets.js";
import { languageLoaderFor } from "../lib/languages.js";
import { editorTheme } from "../lib/cm-theme.js";
import { sha256Hex } from "../lib/hash.js";

/** Marks changes the editor makes itself (load, reload, format), which don't dirty the buffer. */
const External = Annotation.define<boolean>();

const POLL_MS = 3000;

type Status =
  | { kind: "idle" }
  | { kind: "busy"; label: string }
  | { kind: "saved"; tools: string[]; warnings: string[] }
  | { kind: "error"; message: string }
  | { kind: "conflict"; currentSha256: string | null };

export interface LineRange {
  start: number;
  end: number;
}

export interface CodeEditorProps {
  target: ResolvedFileTarget;
  initialContent: string;
  initialSha256: string;
  /** "fill": a panel tab, the editor scrolls itself. "auto": grows with its content inside BB's preview. */
  layout: "fill" | "auto";
  wrap: boolean;
  /** A new object each time BB asks to reveal lines. */
  reveal: LineRange | null;
  /** The file content BB last showed for this file; a clean buffer follows it. */
  externalContent?: string;
}

/** Replace `doc` with `next` as one minimal change, so the cursor and scroll stay put. */
function minimalChange(doc: Text, next: string) {
  const current = doc.toString();
  if (current === next) return null;
  let start = 0;
  const max = Math.min(current.length, next.length);
  while (start < max && current.charCodeAt(start) === next.charCodeAt(start)) start += 1;
  let endCurrent = current.length;
  let endNext = next.length;
  while (
    endCurrent > start &&
    endNext > start &&
    current.charCodeAt(endCurrent - 1) === next.charCodeAt(endNext - 1)
  ) {
    endCurrent -= 1;
    endNext -= 1;
  }
  return { from: start, to: endCurrent, insert: next.slice(start, endNext) };
}

function toCmDiagnostics(doc: Text, diagnostics: readonly FormatDiagnostic[]): Diagnostic[] {
  const position = (line: number, column: number) => {
    const safeLine = Math.min(Math.max(line, 1), doc.lines);
    const info = doc.line(safeLine);
    return Math.min(info.from + Math.max(column - 1, 0), info.to);
  };
  return diagnostics.map((diagnostic) => {
    const from = position(diagnostic.line, diagnostic.column);
    const to =
      diagnostic.endLine !== null && diagnostic.endColumn !== null
        ? Math.max(from, position(diagnostic.endLine, diagnostic.endColumn))
        : from;
    return {
      from,
      to,
      severity: diagnostic.severity,
      message: diagnostic.message,
      source: diagnostic.source,
    };
  });
}

function revealRange(view: EditorView, range: LineRange | null) {
  if (range === null) return;
  const doc = view.state.doc;
  const start = doc.line(Math.min(Math.max(range.start, 1), doc.lines));
  const end = doc.line(Math.min(Math.max(range.end, range.start, 1), doc.lines));
  view.dispatch({
    selection: { anchor: start.from, head: end.to },
    effects: EditorView.scrollIntoView(start.from, { y: "center" }),
  });
}

export function CodeEditor({
  target,
  initialContent,
  initialSha256,
  layout,
  wrap,
  reveal,
  externalContent,
}: CodeEditorProps) {
  const rpc = useRpc<typeof rpcContract>();
  const codeTheme = experimental_useCodeTheme();

  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const sha256Ref = useRef(initialSha256);
  const savedTextRef = useRef(initialContent);
  const versionRef = useRef(0);
  const dirtyRef = useRef(false);
  const busyRef = useRef(false);
  const statusRef = useRef<Status>({ kind: "idle" });

  const [dirty, setDirtyState] = useState(false);
  const [status, setStatusState] = useState<Status>({ kind: "idle" });

  const compartments = useRef({
    theme: new Compartment(),
    language: new Compartment(),
    wrap: new Compartment(),
  }).current;

  const setDirty = useCallback((next: boolean) => {
    dirtyRef.current = next;
    setDirtyState(next);
  }, []);
  const setStatus = useCallback((next: Status) => {
    statusRef.current = next;
    setStatusState(next);
  }, []);

  /** Swap the buffer for disk text without dirtying it. */
  const loadText = useCallback(
    (text: string, sha256: string) => {
      const view = viewRef.current;
      sha256Ref.current = sha256;
      savedTextRef.current = text;
      if (view) {
        const change = minimalChange(view.state.doc, text);
        if (change) {
          view.dispatch({ changes: change, annotations: External.of(true) });
          view.dispatch(setDiagnostics(view.state, []));
        }
      }
      setDirty(false);
    },
    [setDirty],
  );

  const runFormat = useCallback(
    async (content: string) => {
      try {
        const result = await rpc.call("format", { target, content });
        if (result.status === "formatted") return result;
        if (result.status === "failed") {
          return { content, applied: [], diagnostics: [], warnings: [result.reason] };
        }
      } catch (error) {
        return {
          content,
          applied: [],
          diagnostics: [],
          warnings: [error instanceof Error ? error.message : "Formatting failed"],
        };
      }
      return { content, applied: [], diagnostics: [], warnings: [] };
    },
    [rpc, target],
  );

  const write = useCallback(
    async (text: string, expectedSha256: string | null) => {
      const result = await rpc.call("write", { target, content: text, expectedSha256 });
      if (result.outcome === "conflict") {
        setStatus({ kind: "conflict", currentSha256: result.currentSha256 });
        return false;
      }
      sha256Ref.current = result.sha256;
      savedTextRef.current = text;
      return true;
    },
    [rpc, setStatus, target],
  );

  const save = useCallback(
    async (options: { overwrite?: boolean } = {}) => {
      const view = viewRef.current;
      if (!view || busyRef.current) return;
      const current = statusRef.current;
      if (current.kind === "conflict" && !options.overwrite) return;
      busyRef.current = true;
      const expected =
        current.kind === "conflict" && options.overwrite ? current.currentSha256 : sha256Ref.current;
      const original = view.state.doc.toString();
      const versionAtStart = versionRef.current;
      try {
        setStatus({ kind: "busy", label: "Formatting…" });
        const formatted = await runFormat(original);
        // Typing during formatting wins: save what was there, unformatted.
        const typedMeanwhile = versionRef.current !== versionAtStart;
        const text = typedMeanwhile ? original : formatted.content;
        setStatus({ kind: "busy", label: "Saving…" });
        if (!(await write(text, expected))) return;
        if (!typedMeanwhile) {
          const change = minimalChange(view.state.doc, text);
          if (change) view.dispatch({ changes: change, annotations: External.of(true) });
          view.dispatch(
            setDiagnostics(view.state, toCmDiagnostics(view.state.doc, formatted.diagnostics)),
          );
        }
        setDirty(view.state.doc.toString() !== text);
        setStatus({
          kind: "saved",
          tools: typedMeanwhile ? [] : formatted.applied,
          warnings: formatted.warnings,
        });
      } catch (error) {
        setStatus({
          kind: "error",
          message: error instanceof Error ? error.message : "Save failed",
        });
      } finally {
        busyRef.current = false;
      }
    },
    [runFormat, setDirty, setStatus, write],
  );

  const formatOnly = useCallback(async () => {
    const view = viewRef.current;
    if (!view || busyRef.current) return;
    busyRef.current = true;
    const original = view.state.doc.toString();
    const versionAtStart = versionRef.current;
    try {
      setStatus({ kind: "busy", label: "Formatting…" });
      const formatted = await runFormat(original);
      if (versionRef.current === versionAtStart) {
        const change = minimalChange(view.state.doc, formatted.content);
        if (change) view.dispatch({ changes: change });
        view.dispatch(
          setDiagnostics(view.state, toCmDiagnostics(view.state.doc, formatted.diagnostics)),
        );
      }
      setStatus(
        formatted.warnings.length > 0
          ? { kind: "error", message: formatted.warnings.join("; ") }
          : { kind: "idle" },
      );
    } finally {
      busyRef.current = false;
    }
  }, [runFormat, setStatus]);

  const reloadFromDisk = useCallback(async () => {
    try {
      const file = await rpc.call("read", { target });
      if (file.kind !== "text") {
        setStatus({ kind: "error", message: file.reason });
        return;
      }
      loadText(file.content, file.sha256);
      setStatus({ kind: "idle" });
    } catch (error) {
      setStatus({
        kind: "error",
        message: error instanceof Error ? error.message : "Reload failed",
      });
    }
  }, [loadText, rpc, setStatus, target]);

  const saveRef = useRef(save);
  saveRef.current = save;
  const formatRef = useRef(formatOnly);
  formatRef.current = formatOnly;

  // Create the editor once per file.
  useEffect(() => {
    const parent = hostRef.current;
    if (!parent) return;
    sha256Ref.current = initialSha256;
    savedTextRef.current = initialContent;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: initialContent,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter(),
          lintGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              stopPropagation: true,
              run: () => {
                void saveRef.current();
                return true;
              },
            },
            {
              key: "Shift-Alt-f",
              preventDefault: true,
              run: () => {
                void formatRef.current();
                return true;
              },
            },
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...lintKeymap,
            indentWithTab,
          ]),
          compartments.theme.of(editorTheme(null)),
          compartments.language.of([]),
          compartments.wrap.of([]),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            const external = update.transactions.some((tr) => tr.annotation(External));
            if (external) return;
            versionRef.current += 1;
            if (!dirtyRef.current) setDirty(true);
            if (statusRef.current.kind === "saved") setStatus({ kind: "idle" });
          }),
          layout === "fill"
            ? EditorView.theme({ "&": { height: "100%" }, ".cm-scroller": { overflow: "auto" } })
            : EditorView.theme({ "&": { minHeight: "100%" } }),
          EditorView.theme({
            "&": { fontSize: "12px" },
            ".cm-scroller": { lineHeight: "20px" },
            "&.cm-focused": { outline: "none" },
          }),
        ],
      }),
    });
    viewRef.current = view;
    setDirty(false);
    setStatus({ kind: "idle" });

    let cancelled = false;
    const loader = languageLoaderFor(target.path);
    if (loader) {
      void loader()
        .then((language) => {
          if (!cancelled) view.dispatch({ effects: compartments.language.reconfigure(language) });
        })
        .catch(() => {
          // Plain text is fine.
        });
    }

    return () => {
      cancelled = true;
      view.destroy();
      viewRef.current = null;
    };
    // The editor is keyed by file; later prop changes are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.path, target.hostId]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.theme.reconfigure(editorTheme(codeTheme.theme)),
    });
  }, [codeTheme.theme, compartments]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: compartments.wrap.reconfigure(wrap ? EditorView.lineWrapping : []),
    });
  }, [wrap, compartments]);

  useEffect(() => {
    const view = viewRef.current;
    if (view) revealRange(view, reveal);
  }, [reveal]);

  // BB re-rendered the preview with new file content: follow it while clean.
  useEffect(() => {
    if (externalContent === undefined) return;
    if (externalContent === savedTextRef.current) return;
    if (dirtyRef.current || busyRef.current) return;
    let cancelled = false;
    void sha256Hex(externalContent).then((sha) => {
      if (!cancelled && sha !== null && !dirtyRef.current) loadText(externalContent, sha);
    });
    return () => {
      cancelled = true;
    };
  }, [externalContent, loadText]);

  // Notice edits made outside the editor (an agent, a terminal, git).
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      if (stopped || busyRef.current || document.visibilityState !== "visible") return;
      if (statusRef.current.kind === "conflict") return;
      try {
        const { sha256 } = await rpc.call("sha", { target });
        if (stopped || busyRef.current || sha256 === null || sha256 === sha256Ref.current) return;
        if (dirtyRef.current) {
          setStatus({ kind: "conflict", currentSha256: sha256 });
          return;
        }
        const file = await rpc.call("read", { target });
        if (stopped || file.kind !== "text" || dirtyRef.current || busyRef.current) return;
        loadText(file.content, file.sha256);
      } catch {
        // The file may be gone or the host asleep; try again later.
      }
    };
    const timer = setInterval(() => void check(), POLL_MS);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [loadText, rpc, setStatus, target]);

  // A "saved" note fades on its own.
  useEffect(() => {
    if (status.kind !== "saved") return;
    const timer = setTimeout(
      () => {
        if (statusRef.current === status) setStatus({ kind: "idle" });
      },
      status.warnings.length > 0 ? 6000 : 1800,
    );
    return () => clearTimeout(timer);
  }, [setStatus, status]);

  const pill = (() => {
    if (status.kind === "busy") return <span className="fe-pill">{status.label}</span>;
    if (status.kind === "saved") {
      const label = status.tools.length > 0 ? `Saved · ${status.tools.join(", ")}` : "Saved";
      return (
        <span
          className={`fe-pill${status.warnings.length > 0 ? " fe-pill-warn" : ""}`}
          title={status.warnings.join("\n") || undefined}
        >
          {status.warnings.length > 0 ? `${label} · ${status.warnings[0]}` : label}
        </span>
      );
    }
    if (dirty && status.kind === "idle") {
      return (
        <button type="button" className="fe-pill fe-pill-dirty" onClick={() => void save()} title="Save (⌘S)">
          <span className="fe-dot" aria-hidden /> Unsaved · ⌘S
        </button>
      );
    }
    return null;
  })();

  return (
    <div className={`fe-root fe-root-${layout}`}>
      {status.kind === "conflict" && (
        <div className="fe-notice" role="status">
          <span>
            {dirty ? "The file changed on disk while you were editing." : "The file changed on disk."}
          </span>
          <div className="fe-notice-actions">
            <button type="button" className="fe-link-btn" onClick={() => void reloadFromDisk()}>
              Load disk version
            </button>
            {dirty && (
              <button type="button" className="fe-link-btn" onClick={() => void save({ overwrite: true })}>
                Keep mine and save
              </button>
            )}
          </div>
        </div>
      )}
      {status.kind === "error" && (
        <div className="fe-notice fe-notice-error" role="alert">
          <span>{status.message}</span>
          <div className="fe-notice-actions">
            <button type="button" className="fe-link-btn" onClick={() => setStatus({ kind: "idle" })}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <div className="fe-overlay">{pill}</div>
      <div ref={hostRef} className="fe-editor" />
    </div>
  );
}
