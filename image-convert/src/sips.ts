import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { replaceExtension, type ImageFamily } from "./formats";

const run = promisify(execFile);

const INPUT_EXTENSIONS: Record<ImageFamily, string> = {
  heif: ".heic",
  avif: ".avif",
  tiff: ".tiff",
  bmp: ".bmp",
};

export interface ConvertedImage {
  name: string;
  mimeType: "image/jpeg" | "image/png";
  bytes: Buffer;
}

export class ConversionError extends Error {}

export function sipsAvailable(): boolean {
  return process.platform === "darwin";
}

async function sips(args: string[]): Promise<string> {
  try {
    const { stdout } = await run("/usr/bin/sips", args, {
      timeout: 60_000,
      maxBuffer: 1024 * 1024,
    });
    return stdout;
  } catch (error) {
    const stderr =
      typeof error === "object" && error !== null
        ? Reflect.get(error, "stderr")
        : null;
    throw new ConversionError(
      typeof stderr === "string" && stderr.trim() !== ""
        ? stderr.trim().split("\n").at(-1) ?? "sips failed"
        : "sips could not read the image",
    );
  }
}

export async function convertWithSips(
  name: string,
  family: ImageFamily,
  bytes: Buffer,
): Promise<ConvertedImage> {
  const dir = await mkdtemp(join(tmpdir(), "bb-image-convert-"));
  try {
    const input = join(dir, `input${INPUT_EXTENSIONS[family]}`);
    await writeFile(input, bytes);
    const info = await sips(["-g", "hasAlpha", "-g", "pixelWidth", input]);
    if (!/pixelWidth:\s*\d+/u.test(info)) {
      throw new ConversionError("sips could not read the image");
    }
    const png = /hasAlpha:\s*yes/u.test(info);
    const output = join(dir, png ? "output.png" : "output.jpg");
    await sips([
      "-s",
      "format",
      png ? "png" : "jpeg",
      ...(png ? [] : ["-s", "formatOptions", "90"]),
      input,
      "--out",
      output,
    ]);
    return {
      name: replaceExtension(name, png ? ".png" : ".jpg"),
      mimeType: png ? "image/png" : "image/jpeg",
      bytes: await readFile(output),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
