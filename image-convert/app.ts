import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { isImageFamily, type ImageFamily } from "./src/formats";
import { createShimmedFetch } from "./src/shim";

function readAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
    reader.readAsDataURL(file);
  });
}

async function responseError(response: Response): Promise<Error> {
  try {
    const body: unknown = await response.json();
    const message =
      typeof body === "object" && body !== null
        ? Reflect.get(body, "message")
        : null;
    if (typeof message === "string") return new Error(message);
  } catch {
    return new Error(`HTTP ${response.status}`);
  }
  return new Error(`HTTP ${response.status}`);
}

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "attachment-upload-converter",
    mount({ pluginId, signal }) {
      const pageFetch = window.fetch;
      const base = `/api/v1/plugins/${encodeURIComponent(pluginId)}/http`;
      const post = (path: string, body: unknown) =>
        pageFetch(`${base}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });

      const shim = createShimmedFetch(
        {
          fetch: (input, init) => pageFetch(input, init),
          async convert(file, family) {
            const response = await post("/convert", {
              name: file.name,
              family,
              data: await readAsBase64(file),
            });
            if (!response.ok) throw await responseError(response);
            const encodedName = response.headers.get("x-converted-name");
            const name = encodedName ? decodeURIComponent(encodedName) : file.name;
            const blob = await response.blob();
            return new File([blob], name, { type: blob.type });
          },
          onNative(family) {
            void post("/native", { family }).catch(() => undefined);
          },
        },
        window.location.origin,
      );

      void pageFetch(`${base}/status`)
        .then((response) => (response.ok ? response.json() : null))
        .then((body: unknown) => {
          const native: unknown =
            typeof body === "object" && body !== null
              ? Reflect.get(body, "native")
              : null;
          if (!Array.isArray(native) || signal.aborted) return;
          for (const family of native) {
            if (isImageFamily(family)) shim.modes.set(family as ImageFamily, "native");
          }
        })
        .catch(() => undefined);

      window.fetch = shim.fetch;
      return () => {
        if (window.fetch === shim.fetch) window.fetch = pageFetch;
      };
    },
  });
});
