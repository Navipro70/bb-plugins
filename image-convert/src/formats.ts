export const IMAGE_FAMILIES = ["heif", "avif", "tiff", "bmp"] as const;
export type ImageFamily = (typeof IMAGE_FAMILIES)[number];

const MIME_FAMILIES: Record<string, ImageFamily> = {
  "image/heic": "heif",
  "image/heic-sequence": "heif",
  "image/heif": "heif",
  "image/heif-sequence": "heif",
  "image/avif": "avif",
  "image/avif-sequence": "avif",
  "image/tiff": "tiff",
  "image/tiff-fx": "tiff",
  "image/bmp": "bmp",
  "image/x-bmp": "bmp",
  "image/x-ms-bmp": "bmp",
};

const EXTENSION_FAMILIES: Record<string, ImageFamily> = {
  heic: "heif",
  heif: "heif",
  hif: "heif",
  avif: "avif",
  tif: "tiff",
  tiff: "tiff",
  bmp: "bmp",
  dib: "bmp",
};

/** Image types every provider and the bb renderer read. */
export const PROVIDER_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

export const MAX_INPUT_BYTES = 35 * 1024 * 1024;

export function imageFamily(name: string, mimeType: string): ImageFamily | null {
  const normalized = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  const byMime = MIME_FAMILIES[normalized];
  if (byMime) return byMime;
  if (normalized !== "" && normalized !== "application/octet-stream") {
    return null;
  }
  const extension = name.toLowerCase().match(/\.([a-z0-9]+)$/u)?.[1] ?? "";
  return EXTENSION_FAMILIES[extension] ?? null;
}

export function isImageFamily(value: unknown): value is ImageFamily {
  return IMAGE_FAMILIES.some((family) => family === value);
}

export function replaceExtension(name: string, extension: string): string {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${stem}${extension}`;
}
