import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { ImageFamily } from "./formats";
import { ConversionError, convertWithSips, sipsAvailable } from "./sips";

const fixture = (name: string) =>
  readFile(new URL(`../test/fixtures/${name}`, import.meta.url));

describe.runIf(sipsAvailable())("convertWithSips", () => {
  it.each<[string, ImageFamily, string, string]>([
    ["opaque.heic", "heif", "IMG_1.jpg", "image/jpeg"],
    ["alpha.heic", "heif", "IMG_1.png", "image/png"],
    ["opaque.avif", "avif", "IMG_1.jpg", "image/jpeg"],
    ["opaque.tiff", "tiff", "IMG_1.png", "image/png"],
    ["opaque-24bit.bmp", "bmp", "IMG_1.jpg", "image/jpeg"],
  ])("converts %s", async (file, family, name, mimeType) => {
    const converted = await convertWithSips("IMG_1.HEIC", family, await fixture(file));
    expect(converted).toMatchObject({ name, mimeType });
    expect([...converted.bytes.subarray(0, 2)]).toEqual(
      mimeType === "image/png" ? [0x89, 0x50] : [0xff, 0xd8],
    );
  });

  it("rejects bytes that are not an image", async () => {
    await expect(
      convertWithSips("broken.heic", "heif", Buffer.from("not an image")),
    ).rejects.toBeInstanceOf(ConversionError);
  });
});
