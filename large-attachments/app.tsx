import { useEffect, useRef } from "react";
import {
  definePluginApp,
  useComposer,
  type ComposerAttachment,
  type PluginComposerApi,
} from "@get-bb/plugin-sdk/app";
import { formatSize } from "./src/files";
import { installIntercept } from "./src/intercept";
import "./app.css";

const FORM_SELECTOR = "form[data-promptbox]";

/** Each composer on screen, keyed by its form, with a getter for its latest handle. */
const composers = new Map<Element, () => PluginComposerApi>();

/**
 * Renders nothing visible inside every composer; it only records which
 * composer handle belongs to which form, so a drop or paste on that form can
 * write into the right draft.
 */
function ComposerProbe() {
  const composer = useComposer();
  const latest = useRef(composer);
  latest.current = composer;
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = marker.current?.closest(FORM_SELECTOR);
    if (!form) return;
    const get = () => latest.current;
    composers.set(form, get);
    return () => {
      if (composers.get(form) === get) composers.delete(form);
    };
  }, []);
  return <span ref={marker} hidden data-la-probe="" />;
}

interface SavedFile {
  path: string;
  name: string;
  sizeBytes: number;
  mimeType?: string;
  hostId?: string;
}

function isSavedFile(value: unknown): value is SavedFile {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof Reflect.get(value, "path") === "string" &&
    typeof Reflect.get(value, "name") === "string" &&
    typeof Reflect.get(value, "sizeBytes") === "number"
  );
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const message =
      typeof body === "object" && body !== null ? Reflect.get(body, "message") : null;
    if (typeof message === "string") return message;
  } catch {
    // fall through to the status
  }
  return `HTTP ${response.status}`;
}

/** A small status line pinned above a composer while files are saved, and for errors. */
function showStatus(form: Element, text: string, tone: "busy" | "error"): () => void {
  const host = form.parentElement ?? form;
  const pill = document.createElement("div");
  pill.className = `la-status la-status--${tone}`;
  pill.textContent = text;
  pill.setAttribute("role", tone === "error" ? "alert" : "status");
  host.insertBefore(pill, form);
  return () => pill.remove();
}

function toAttachment(saved: SavedFile, fallbackType: string): ComposerAttachment {
  const base = {
    type: "localFile" as const,
    path: saved.path,
    name: saved.name,
    mimeType: saved.mimeType || fallbackType || undefined,
    sizeBytes: saved.sizeBytes,
  };
  return saved.hostId ? { ...base, hostId: saved.hostId } : base;
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "large-attachments-probe",
    actions: [{ id: "probe", component: ComposerProbe }],
  });

  app.contentScripts.register({
    id: "large-attachment-intercept",
    mount({ pluginId }) {
      const base = `/api/v1/plugins/${encodeURIComponent(pluginId)}/http`;
      const pageFetch = window.fetch.bind(window);

      async function save(form: Element, file: File): Promise<void> {
        const clear = showStatus(
          form,
          `Saving ${file.name} (${formatSize(file.size)}) on the BB machine…`,
          "busy",
        );
        try {
          const query = new URLSearchParams({ name: file.name, type: file.type });
          const response = await pageFetch(`${base}/files?${query}`, {
            method: "POST",
            // BB's "local" plugin routes take only application/json on POST, a
            // header that forces a CORS preflight. The route streams the raw
            // bytes to disk and never parses them as JSON.
            headers: { "content-type": "application/json" },
            body: file,
          });
          if (!response.ok) throw new Error(await errorMessage(response));
          const saved: unknown = await response.json();
          if (!isSavedFile(saved)) throw new Error("Unexpected answer from the plugin");
          const composer = composers.get(form)?.();
          if (!composer) throw new Error("The composer closed before the file was saved");
          const attachment = toAttachment(saved, file.type);
          composer.replace((current) => ({
            text: current.text,
            mentions: current.mentions,
            attachments: [...current.attachments, attachment],
          }));
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          const clearError = showStatus(form, `Could not attach ${file.name}: ${reason}`, "error");
          setTimeout(clearError, 8000);
        } finally {
          clear();
        }
      }

      const uninstall = installIntercept(window, {
        composerFor(target) {
          const form = target instanceof Element ? target.closest(FORM_SELECTOR) : null;
          return form && composers.has(form) ? form : null;
        },
        onLarge(form, files) {
          void (async () => {
            for (const file of files) await save(form, file);
          })();
        },
      });
      return uninstall;
    },
  });
});
