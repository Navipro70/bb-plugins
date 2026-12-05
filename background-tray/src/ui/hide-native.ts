// Optionally hides BB's built-in duplicate background tasks card above the
// composer while Background Tray is enabled, synced with the hideNativeTray
// setting.
export const HIDE_NATIVE_EVENT = "bt:hide-native-changed";

export const HIDE_NATIVE_CSS = [
  ':is(section, div)[aria-label="Background agents"]:not([data-bt-card]),',
  ':is(section, div)[aria-label="Background commands"]:not([data-bt-card]),',
  ':is(section, div)[aria-label="Background activity"]:not([data-bt-card]) {',
  "  display: none !important;",
  "}",
].join("\n");

export function notifyHideNativeSetting(hide: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<boolean>(HIDE_NATIVE_EVENT, { detail: hide }));
}

/** Mounts or removes the CSS rule hiding BB's native tray; returns a disposer. */
export function mountHideNative(options: {
  enabled: () => Promise<boolean>;
  signal: AbortSignal;
}): () => void {
  let style: HTMLStyleElement | null = null;

  const apply = (hide: boolean) => {
    if (hide && !style) {
      style = document.createElement("style");
      style.dataset.backgroundTray = "hide-native-tray";
      style.textContent = HIDE_NATIVE_CSS;
      document.head.appendChild(style);
    } else if (!hide && style) {
      style.remove();
      style = null;
    }
  };

  const sync = () => {
    void options
      .enabled()
      .then((hide) => {
        if (!options.signal.aborted) apply(hide);
      })
      .catch(() => undefined);
  };

  const onSettingEvent = (event: Event) => {
    const detail = (event as CustomEvent<boolean>).detail;
    if (typeof detail === "boolean") apply(detail);
  };

  // Default is true: apply immediately so the native card doesn't flash on load.
  apply(true);
  sync();
  window.addEventListener("focus", sync);
  window.addEventListener(HIDE_NATIVE_EVENT, onSettingEvent);

  const dispose = () => {
    window.removeEventListener("focus", sync);
    window.removeEventListener(HIDE_NATIVE_EVENT, onSettingEvent);
    apply(false);
  };

  options.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
