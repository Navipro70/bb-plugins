import "./app.css";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  definePluginApp,
  useBbContext,
  useRpc,
  type PluginFileOpenerProps,
  type PluginSourceCodeRendererProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server.js";
import type { ResolvedFileTarget } from "./lib/targets.js";
import { OPENER_EXTENSIONS } from "./lib/languages.js";
import { sha256Hex } from "./lib/hash.js";
import { CodeEditor, type LineRange } from "./components/CodeEditor.js";

type Loaded =
  | { kind: "loading" }
  | { kind: "original" }
  | { kind: "editor"; target: ResolvedFileTarget; content: string; sha256: string };

/**
 * BB's read-only preview of a text file (inline previews, dotfiles, files no
 * opener claims). When the previewed text is the live file on disk, edit it in
 * place; diffs, snapshots and anything else stay BB's own view.
 */
function InlineEditor({ content, path, overflow, highlightedLines, Original }: PluginSourceCodeRendererProps) {
  const rpc = useRpc<typeof rpcContract>();
  const { threadId, projectId } = useBbContext();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
  const contentRef = useRef(content);
  contentRef.current = content;
  const editable = loaded.kind === "editor";

  // Probe once per file (and again while not editable, in case it appears on disk).
  useEffect(() => {
    let cancelled = false;
    if (!path || path.trim() === "") {
      setLoaded({ kind: "original" });
      return;
    }
    void (async () => {
      try {
        const text = contentRef.current;
        const hash = await sha256Hex(text);
        if (cancelled) return;
        if (hash === null) {
          setLoaded({ kind: "original" });
          return;
        }
        const result = await rpc.call("probe", { path, threadId, projectId, contentSha256: hash });
        if (cancelled) return;
        setLoaded(
          result.editable
            ? { kind: "editor", target: result.target, content: text, sha256: result.sha256 }
            : { kind: "original" },
        );
      } catch {
        if (!cancelled) setLoaded({ kind: "original" });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, projectId, rpc, threadId, editable ? null : content]);

  const reveal = useMemo<LineRange | null>(
    () => (highlightedLines ? { start: highlightedLines.start, end: highlightedLines.end } : null),
    [highlightedLines],
  );

  if (loaded.kind !== "editor") return <Original />;
  return (
    <CodeEditor
      key={`${loaded.target.hostId ?? ""}:${loaded.target.path}`}
      target={loaded.target}
      initialContent={loaded.content}
      initialSha256={loaded.sha256}
      layout="auto"
      wrap={overflow === "wrap"}
      reveal={reveal}
      externalContent={content}
    />
  );
}

/** A panel tab for a code or config file: the same editor, filling the tab. */
function TabEditor({ path, source, experimental_lineRange, Original }: PluginFileOpenerProps) {
  const rpc = useRpc<typeof rpcContract>();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setLoaded({ kind: "loading" });
    void rpc
      .call("open", { path, source })
      .then((file) => {
        if (cancelled) return;
        setLoaded(
          file.kind === "text"
            ? { kind: "editor", target: file.target, content: file.content, sha256: file.sha256 }
            : { kind: "original" },
        );
      })
      .catch(() => {
        if (!cancelled) setLoaded({ kind: "original" });
      });
    return () => {
      cancelled = true;
    };
  }, [path, rpc, source]);

  const reveal = useMemo<LineRange | null>(
    () =>
      experimental_lineRange
        ? { start: experimental_lineRange.startLineNumber, end: experimental_lineRange.endLineNumber }
        : null,
    [experimental_lineRange],
  );

  if (loaded.kind === "original") return <Original />;
  if (loaded.kind === "loading") return <div className="fe-loading" />;
  return (
    <div className="fe-tab">
      <CodeEditor
        key={`${loaded.target.hostId ?? ""}:${loaded.target.path}`}
        target={loaded.target}
        initialContent={loaded.content}
        initialSha256={loaded.sha256}
        layout="fill"
        wrap={false}
        reveal={reveal}
      />
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.fileOpener({
    id: "code-editor",
    title: "Code Editor",
    extensions: OPENER_EXTENSIONS,
    component: TabEditor,
  });
  app.slots.experimental_sourceCodeRenderer({
    id: "fallback-editor",
    title: "Code Editor (inline)",
    description:
      "Edit the live file right in BB's file preview: dotfiles like .env, extensionless scripts, and inline previews such as File Explorer's. Diffs and snapshots stay read-only.",
    component: InlineEditor,
  });
});
