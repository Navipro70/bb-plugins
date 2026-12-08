import { splitBySize } from "./files";

/**
 * Catches files over BB's limit before the composer sees them.
 *
 * BB's composer takes files from three DOM events: `drop` on its
 * `form[data-promptbox]`, `paste` in its editor, and `change` on the hidden
 * `<input type="file">` inside that form. A window capture listener runs before
 * all of them. When an event carries a large file, the large files go to
 * `onLarge`; the small ones still reach BB (a new event, or the input's file
 * list trimmed in place), so BB uploads them as before.
 */
export interface InterceptDeps {
  /** The composer form that owns `target`, or null outside any composer this plugin can write to. */
  composerFor(target: EventTarget | null): Element | null;
  onLarge(form: Element, files: File[]): void;
}

function transfer(files: readonly File[]): DataTransfer {
  const data = new DataTransfer();
  for (const file of files) data.items.add(file);
  return data;
}

function clipboardFiles(event: ClipboardEvent): File[] {
  return Array.from(event.clipboardData?.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

export function installIntercept(target: Window, deps: InterceptDeps): () => void {
  const replayed = new WeakSet<Event>();

  const onDrop = (event: DragEvent) => {
    if (replayed.has(event)) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    const { small, large } = splitBySize(files);
    if (large.length === 0) return;
    const form = deps.composerFor(event.target);
    if (!form) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (small.length > 0 && event.target) {
      const replay = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX: event.clientX,
        clientY: event.clientY,
        dataTransfer: transfer(small),
      });
      replayed.add(replay);
      event.target.dispatchEvent(replay);
    }
    deps.onLarge(form, large);
  };

  const onPaste = (event: ClipboardEvent) => {
    if (replayed.has(event)) return;
    const { small, large } = splitBySize(clipboardFiles(event));
    if (large.length === 0) return;
    const form = deps.composerFor(event.target);
    if (!form) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (small.length > 0 && event.target) {
      const replay = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: transfer(small),
      });
      replayed.add(replay);
      event.target.dispatchEvent(replay);
    }
    deps.onLarge(form, large);
  };

  const onChange = (event: Event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "file") return;
    const { small, large } = splitBySize(Array.from(input.files ?? []));
    if (large.length === 0) return;
    const form = deps.composerFor(input);
    if (!form) return;
    if (small.length > 0) {
      input.files = transfer(small).files;
    } else {
      event.stopImmediatePropagation();
      input.value = "";
    }
    deps.onLarge(form, large);
  };

  target.addEventListener("drop", onDrop, true);
  target.addEventListener("paste", onPaste, true);
  target.addEventListener("change", onChange, true);
  return () => {
    target.removeEventListener("drop", onDrop, true);
    target.removeEventListener("paste", onPaste, true);
    target.removeEventListener("change", onChange, true);
  };
}
