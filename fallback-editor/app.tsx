import "./app.css";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  definePluginApp,
  useBbContext,
  useRpc,
  type PluginSourceCodeRendererProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server.js";
import type { ResolvedFileTarget } from "./lib/targets.js";

type ProbeState =
  | { kind: "checking" }
  | { kind: "readonly" }
  | { kind: "editable"; target: ResolvedFileTarget; sha256: string };

type SaveState =
  | { kind: "clean" }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "error"; message: string }
  | { kind: "conflict"; currentSha256: string | null }
  | { kind: "reloaded"; discardedDraft: string };

async function sha256Hex(text: string): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function basenameOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/);
  return parts.at(-1) || filePath;
}

function FallbackEditorRenderer({
  content,
  path,
  overflow,
  Original,
}: PluginSourceCodeRendererProps) {
  const rpc = useRpc<typeof rpcContract>();
  const { threadId, projectId } = useBbContext();

  const [probe, setProbe] = useState<ProbeState>({ kind: "checking" });
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(content);
  const [savedContent, setSavedContent] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "clean" });
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const sha256Ref = useRef<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setProbe({ kind: "checking" });
    setIsEditing(false);
    setDraft(content);
    setSavedContent(null);
    setSaveState({ kind: "clean" });
    setConfirmDiscard(false);
    sha256Ref.current = null;

    if (!path || path.trim() === "") {
      setProbe({ kind: "readonly" });
      return () => {
        cancelled = true;
      };
    }

    void (async () => {
      try {
        const hash = await sha256Hex(content);
        if (cancelled || hash === null) {
          if (!cancelled) setProbe({ kind: "readonly" });
          return;
        }
        const result = await rpc.call("probe", {
          path,
          threadId,
          projectId,
          contentSha256: hash,
        });
        if (cancelled) return;
        if (result.editable) {
          sha256Ref.current = result.sha256;
          setProbe({
            kind: "editable",
            target: result.target,
            sha256: result.sha256,
          });
        } else {
          setProbe({ kind: "readonly" });
        }
      } catch {
        if (!cancelled) setProbe({ kind: "readonly" });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [content, path, projectId, rpc, threadId]);

  useEffect(() => {
    if (isEditing) {
      textareaRef.current?.focus();
    }
  }, [isEditing]);

  const activeContent = savedContent ?? content;
  const isDirty = draft !== activeContent;

  const writeContent = useCallback(
    async (expectedSha256: string | null) => {
      if (probe.kind !== "editable") return;
      setSaveState({ kind: "saving" });
      setConfirmDiscard(false);
      try {
        const result = await rpc.call("write", {
          target: probe.target,
          content: draft,
          expectedSha256,
        });
        if (result.outcome === "conflict") {
          setSaveState({
            kind: "conflict",
            currentSha256: result.currentSha256,
          });
          return;
        }
        sha256Ref.current = result.sha256;
        setSavedContent(draft);
        setSaveState({ kind: "saved" });
      } catch (error) {
        setSaveState({
          kind: "error",
          message: error instanceof Error ? error.message : "Save failed",
        });
      }
    },
    [draft, probe, rpc],
  );

  const handleSave = useCallback(() => {
    if (saveState.kind === "saving") return;
    void writeContent(sha256Ref.current);
  }, [saveState.kind, writeContent]);

  const handleReload = useCallback(async () => {
    if (probe.kind !== "editable") return;
    const previousDraft = draft;
    try {
      const result = await rpc.call("read", { target: probe.target });
      if (result.kind !== "text") {
        setSaveState({ kind: "error", message: result.reason });
        return;
      }
      sha256Ref.current = result.sha256;
      setSavedContent(result.content);
      setDraft(result.content);
      setConfirmDiscard(false);
      setSaveState({ kind: "reloaded", discardedDraft: previousDraft });
    } catch (error) {
      setSaveState({
        kind: "error",
        message: error instanceof Error ? error.message : "Reload failed",
      });
    }
  }, [draft, probe, rpc]);

  const handleEnterEdit = useCallback(async () => {
    if (probe.kind !== "editable") return;
    setConfirmDiscard(false);
    try {
      const latest = await rpc.call("read", { target: probe.target });
      if (latest.kind === "text") {
        sha256Ref.current = latest.sha256;
        setSavedContent(latest.content);
        setDraft(latest.content);
      } else {
        setDraft(activeContent);
      }
    } catch {
      setDraft(activeContent);
    }
    setSaveState({ kind: "clean" });
    setIsEditing(true);
  }, [activeContent, probe, rpc]);

  const handleExitEdit = useCallback(() => {
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    setIsEditing(false);
  }, [isDirty]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        handleSave();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        handleExitEdit();
        return;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        event.preventDefault();
        const el = event.currentTarget;
        const start = el.selectionStart;
        const end = el.selectionEnd;
        const next = `${draft.slice(0, start)}  ${draft.slice(end)}`;
        setDraft(next);
        setSaveState({ kind: "dirty" });
        requestAnimationFrame(() => {
          el.selectionStart = start + 2;
          el.selectionEnd = start + 2;
        });
      }
    },
    [draft, handleExitEdit, handleSave],
  );

  if (probe.kind !== "editable") {
    return <Original />;
  }

  const fileName = basenameOf(path);

  if (!isEditing) {
    return (
      <div className="fe-root">
        <div className="fe-bar">
          <div className="fe-meta">
            <span className="fe-filename" title={probe.target.path}>
              {fileName}
            </span>
            {savedContent !== null && (
              <span className="fe-badge fe-badge-saved">Saved</span>
            )}
          </div>
          <div className="fe-actions">
            <button
              type="button"
              className="fe-btn fe-btn-primary"
              onClick={() => void handleEnterEdit()}
            >
              Edit
            </button>
          </div>
        </div>
        {savedContent === null ? (
          <Original />
        ) : (
          <pre
            className={`fe-pre${overflow === "wrap" ? " fe-pre-wrap" : ""}`}
          >
            {savedContent}
          </pre>
        )}
      </div>
    );
  }

  return (
    <div className="fe-root">
      <div className="fe-bar">
        <div className="fe-meta">
          <span className="fe-filename" title={probe.target.path}>
            {fileName}
          </span>
          {saveState.kind === "saving" ? (
            <span className="fe-badge">Saving…</span>
          ) : isDirty ? (
            <span className="fe-badge fe-badge-dirty">Unsaved</span>
          ) : saveState.kind === "saved" ? (
            <span className="fe-badge fe-badge-saved">Saved</span>
          ) : null}
        </div>
        <div className="fe-actions">
          <button
            type="button"
            className="fe-btn"
            onClick={() => void handleReload()}
            disabled={saveState.kind === "saving"}
          >
            Reload
          </button>
          <button
            type="button"
            className="fe-btn"
            onClick={handleExitEdit}
            disabled={saveState.kind === "saving"}
          >
            Done
          </button>
          <button
            type="button"
            className="fe-btn fe-btn-primary"
            onClick={handleSave}
            disabled={saveState.kind === "saving" || !isDirty}
            title="Save (Cmd/Ctrl+S)"
          >
            Save
          </button>
        </div>
      </div>

      {saveState.kind === "conflict" && (
        <div className="fe-notice" role="status">
          <span>File changed on disk, edits not saved.</span>
          <div className="fe-notice-actions">
            <button
              type="button"
              className="fe-link-btn"
              onClick={() => void handleReload()}
            >
              Keep disk version
            </button>
            <button
              type="button"
              className="fe-link-btn"
              onClick={() => void writeContent(saveState.currentSha256)}
            >
              Save my edits
            </button>
          </div>
        </div>
      )}

      {saveState.kind === "reloaded" && (
        <div className="fe-notice" role="status">
          <span>Disk version loaded.</span>
          <div className="fe-notice-actions">
            <button
              type="button"
              className="fe-link-btn"
              onClick={() => {
                setDraft(saveState.discardedDraft);
                setSaveState({ kind: "dirty" });
              }}
            >
              Undo
            </button>
          </div>
        </div>
      )}

      {saveState.kind === "error" && (
        <div className="fe-notice fe-notice-error" role="alert">
          <span>{saveState.message}</span>
        </div>
      )}

      {confirmDiscard && (
        <div className="fe-notice" role="status">
          <span>Discard unsaved changes?</span>
          <div className="fe-notice-actions">
            <button
              type="button"
              className="fe-link-btn"
              onClick={() => {
                setDraft(activeContent);
                setConfirmDiscard(false);
                setSaveState({ kind: "clean" });
                setIsEditing(false);
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className="fe-link-btn"
              onClick={() => setConfirmDiscard(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="fe-editor-wrap">
        <textarea
          ref={textareaRef}
          className="fe-textarea"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setConfirmDiscard(false);
            if (saveState.kind !== "dirty") {
              setSaveState({ kind: "dirty" });
            }
          }}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap={overflow === "wrap" ? "soft" : "off"}
          aria-label={`Edit ${fileName}`}
        />
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_sourceCodeRenderer({
    id: "fallback-editor",
    title: "Fallback Editor",
    description:
      "Edit any UTF-8 text file that falls through to BB's read-only preview (dotfiles like .env, extensionless scripts and configs).",
    component: FallbackEditorRenderer,
  });
});
