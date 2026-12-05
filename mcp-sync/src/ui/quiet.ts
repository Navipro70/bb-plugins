// Hides bb's "MCP server … needs you to sign in again" timeline rows. The
// MCP Sync page still shows which servers need a sign-in.
export const QUIET_CSS = `[data-timeline-row-id*=":op:warning:"]:has([title^='MCP server "'][title$="needs you to sign in again"]) { display: none !important; }`;

/** Adds the hiding rule while `enabled` says so; returns a disposer. */
export function mountQuiet(options: {
  enabled: () => Promise<boolean>;
  signal: AbortSignal;
}): () => void {
  let style: HTMLStyleElement | null = null;
  const show = (hide: boolean) => {
    if (hide && !style) {
      style = document.createElement("style");
      style.dataset.mcpSync = "quiet-sign-in-warnings";
      style.textContent = QUIET_CSS;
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
        if (!options.signal.aborted) show(hide);
      })
      .catch(() => undefined);
  };
  // On by default, so the rows never flash before the setting arrives.
  show(true);
  sync();
  window.addEventListener("focus", sync);
  const dispose = () => {
    window.removeEventListener("focus", sync);
    show(false);
  };
  options.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
