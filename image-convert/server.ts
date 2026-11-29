// Image Convert — backend entry.
//
// The content script in app.ts sends HEIC, AVIF, TIFF and BMP attachments
// here before bb uploads them; macOS `sips` turns them into JPEG (PNG when the
// image has transparency). It also records formats bb's own server already
// converts, so `bb image-convert status` says when this plugin is redundant.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { IMAGE_FAMILIES, MAX_INPUT_BYTES, type ImageFamily } from "./src/formats";
import { ConversionError, convertWithSips, sipsAvailable } from "./src/sips";

const NATIVE_KEY = "native-families";

const convertRequest = z.object({
  name: z.string().min(1).max(512),
  family: z.enum(IMAGE_FAMILIES),
  data: z.string().min(1),
});
const nativeRequest = z.object({ family: z.enum(IMAGE_FAMILIES) });

type NativeFamilies = Partial<Record<ImageFamily, string>>;

const FAMILY_LABELS: Record<ImageFamily, string> = {
  heif: "HEIC/HEIF",
  avif: "AVIF",
  tiff: "TIFF",
  bmp: "BMP",
};

function errorJson(status: number, message: string): Response {
  return Response.json({ code: "invalid_request", message }, { status });
}

export default function plugin(bb: BbPluginApi) {
  const readNative = async (): Promise<NativeFamilies> =>
    (await bb.storage.kv.get<NativeFamilies>(NATIVE_KEY)) ?? {};

  bb.http.route("GET", "/status", async () =>
    Response.json({
      sips: sipsAvailable(),
      native: Object.keys(await readNative()),
    }),
  );

  bb.http.route("POST", "/native", async (context) => {
    const parsed = nativeRequest.safeParse(await context.req.json());
    if (!parsed.success) return errorJson(400, "Unknown image format");
    const native = await readNative();
    if (!native[parsed.data.family]) {
      native[parsed.data.family] = new Date().toISOString();
      await bb.storage.kv.set(NATIVE_KEY, native);
      bb.log.warn(
        `bb now converts ${FAMILY_LABELS[parsed.data.family]} attachments itself; ` +
          "Image Convert leaves them alone. Run `bb image-convert status`.",
      );
    }
    return Response.json({ ok: true });
  });

  bb.http.route("POST", "/convert", async (context) => {
    if (!sipsAvailable()) {
      return errorJson(501, "Image Convert needs a BB server running on macOS");
    }
    const parsed = convertRequest.safeParse(await context.req.json());
    if (!parsed.success) return errorJson(400, "Invalid conversion request");
    const bytes = Buffer.from(parsed.data.data, "base64");
    if (bytes.byteLength > MAX_INPUT_BYTES) {
      return errorJson(400, `${parsed.data.name} is over the 35MB limit`);
    }
    try {
      const converted = await convertWithSips(
        parsed.data.name,
        parsed.data.family,
        bytes,
      );
      bb.log.info(
        `converted ${parsed.data.name} (${bytes.byteLength} B) to ${converted.name} (${converted.bytes.byteLength} B)`,
      );
      return new Response(new Uint8Array(converted.bytes), {
        headers: {
          "content-type": converted.mimeType,
          "x-converted-name": encodeURIComponent(converted.name),
        },
      });
    } catch (error) {
      if (error instanceof ConversionError) return errorJson(400, error.message);
      throw error;
    }
  });

  bb.cli.register({
    name: "image-convert",
    summary: "Show which image formats Image Convert still converts",
    commands: [
      {
        name: "status",
        summary: "Per format: converted by this plugin, or by bb itself",
        usage: "bb image-convert status [--json]",
      },
    ],
    async run(argv) {
      const json = argv.includes("--json");
      const [command] = argv.filter((arg) => arg !== "--json");
      if (command !== undefined && command !== "status") {
        return {
          exitCode: command === "help" || command === "--help" ? 0 : 1,
          stdout: "Usage: bb image-convert status [--json]",
        };
      }
      const native = await readNative();
      const families = IMAGE_FAMILIES.map((family) => ({
        family,
        label: FAMILY_LABELS[family],
        handledBy: native[family] ? "bb" : "plugin",
        nativeSince: native[family] ?? null,
      }));
      if (json) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ sips: sipsAvailable(), families }),
        };
      }
      const lines = families.map(({ label, handledBy, nativeSince }) =>
        handledBy === "bb"
          ? `${label.padEnd(10)} bb converts it itself (seen ${nativeSince})`
          : `${label.padEnd(10)} converted by Image Convert`,
      );
      if (families.every(({ handledBy }) => handledBy === "bb")) {
        lines.push("", "bb handles every format: remove Image Convert.");
      }
      if (!sipsAvailable()) {
        lines.push("", "sips is missing: this server is not a Mac, so nothing is converted.");
      }
      return { exitCode: 0, stdout: lines.join("\n") };
    },
  });
}
