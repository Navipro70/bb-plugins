import { imageFamily, PROVIDER_IMAGE_TYPES, type ImageFamily } from "./formats";

const UPLOAD_PATH = /\/api\/v1\/projects\/[^/]+\/attachments$/u;

/**
 * What bb's own server does with each format. "unknown" until the first
 * upload of that format in this window; "native" once the server returned a
 * provider-readable image for it, after which this shim never touches it.
 */
export type FamilyMode = "unknown" | "native" | "converted";

export interface ShimDeps {
  fetch: typeof fetch;
  convert(file: File, family: ImageFamily): Promise<File>;
  onNative(family: ImageFamily): void;
  initialNative?: Iterable<ImageFamily>;
}

interface UploadMatch {
  file: File;
  family: ImageFamily;
}

function matchUpload(
  input: string | URL,
  init: RequestInit | undefined,
  origin: string,
): UploadMatch | null {
  if ((init?.method ?? "GET").toUpperCase() !== "POST") return null;
  if (!(init?.body instanceof FormData)) return null;
  let path: string;
  try {
    path = new URL(input, origin).pathname;
  } catch {
    return null;
  }
  if (!UPLOAD_PATH.test(path)) return null;
  const keys = [...init.body.keys()];
  if (keys.length !== 1 || keys[0] !== "file") return null;
  const file = init.body.get("file");
  if (!(file instanceof File)) return null;
  const family = imageFamily(file.name, file.type);
  return family ? { file, family } : null;
}

async function uploadedType(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.clone().json();
    if (typeof body !== "object" || body === null) return null;
    const mimeType: unknown = Reflect.get(body, "mimeType");
    return typeof mimeType === "string" ? mimeType : null;
  } catch {
    return null;
  }
}

function errorResponse(file: File, error: unknown): Response {
  const reason = error instanceof Error ? error.message : String(error);
  return Response.json(
    {
      code: "invalid_request",
      message: `Could not convert ${file.name} to JPEG or PNG: ${reason}`,
    },
    { status: 400 },
  );
}

export function createShimmedFetch(deps: ShimDeps, origin: string) {
  const modes = new Map<ImageFamily, FamilyMode>();
  for (const family of deps.initialNative ?? []) modes.set(family, "native");

  async function sendConverted(
    input: string | URL,
    init: RequestInit,
    converted: File,
  ): Promise<Response> {
    const body = new FormData();
    body.set("file", converted, converted.name);
    return deps.fetch(input, { ...init, body });
  }

  async function shimmed(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const target =
      typeof input === "string" || input instanceof URL ? input : null;
    const match = target ? matchUpload(target, init, origin) : null;
    if (!target || !init || !match) return deps.fetch(input, init);
    const { file, family } = match;
    const mode = modes.get(family) ?? "unknown";
    if (mode === "native") return deps.fetch(target, init);

    if (mode === "converted") {
      let converted: File;
      try {
        converted = await deps.convert(file, family);
      } catch {
        return deps.fetch(target, init);
      }
      return sendConverted(target, init, converted);
    }

    const original = await deps.fetch(target, init);
    if (original.ok) {
      const type = await uploadedType(original);
      if (type !== null && PROVIDER_IMAGE_TYPES.has(type)) {
        modes.set(family, "native");
        deps.onNative(family);
        return original;
      }
    } else if (original.status !== 400) {
      return original;
    }
    modes.set(family, "converted");
    let converted: File;
    try {
      converted = await deps.convert(file, family);
    } catch (error) {
      return original.ok ? original : errorResponse(file, error);
    }
    return sendConverted(target, init, converted);
  }

  return { fetch: shimmed, modes };
}
