import { describe, expect, it, vi } from "vitest";
import { imageFamily } from "./formats";
import { createShimmedFetch } from "./shim";

const ORIGIN = "http://127.0.0.1:38886";
const UPLOAD_URL = `${ORIGIN}/api/v1/projects/proj_1/attachments`;

function uploadInit(file: File): RequestInit {
  const body = new FormData();
  body.set("file", file, file.name);
  return { method: "POST", body, headers: { "x-bb-app-surface": "desktop" } };
}

function uploaded(name: string, mimeType: string, status = 201): Response {
  return Response.json(
    { type: "localImage", path: `a/${name}`, name, mimeType },
    { status },
  );
}

const heicRejected = () =>
  Response.json(
    { code: "invalid_request", message: "HEIC images are not supported." },
    { status: 400 },
  );

function setup(server: (file: File) => Response) {
  const sent: File[] = [];
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body;
    if (!(body instanceof FormData)) return new Response("other");
    const file = body.get("file");
    if (!(file instanceof File)) throw new Error("no file");
    sent.push(file);
    return server(file);
  });
  const convert = vi.fn(async (file: File) =>
    new File([new Uint8Array([0xff, 0xd8])], file.name.replace(/\.\w+$/u, ".jpg"), {
      type: "image/jpeg",
    }),
  );
  const onNative = vi.fn();
  const shim = createShimmedFetch({ fetch: fetchMock, convert, onNative }, ORIGIN);
  return { shim, sent, convert, onNative, fetchMock };
}

const heic = () => new File([new Uint8Array([1, 2, 3])], "IMG_1.HEIC", { type: "image/heic" });

describe("imageFamily", () => {
  it.each([
    ["IMG_1.HEIC", "image/heic", "heif"],
    ["a.avif", "image/avif", "avif"],
    ["scan.tif", "", "tiff"],
    ["icon.bmp", "application/octet-stream", "bmp"],
    ["photo.jpg", "image/jpeg", null],
    ["notes.heic", "text/plain", null],
  ])("%s (%s) is %s", (name, type, family) => {
    expect(imageFamily(name, type)).toBe(family);
  });
});

describe("createShimmedFetch", () => {
  it("leaves requests that are not attachment uploads alone", async () => {
    const { shim, convert, fetchMock } = setup(() => uploaded("x", "image/heic"));
    await shim.fetch(`${ORIGIN}/api/v1/threads`, { method: "GET" });
    await shim.fetch(UPLOAD_URL, uploadInit(new File(["x"], "a.png", { type: "image/png" })));
    expect(convert).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("converts and re-uploads a HEIC that bb rejects, then converts the next one first", async () => {
    const { shim, sent, convert } = setup((file) =>
      file.type === "image/heic" ? heicRejected() : uploaded(file.name, file.type),
    );
    const first = await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    expect(first.status).toBe(201);
    await expect(first.json()).resolves.toMatchObject({
      name: "IMG_1.jpg",
      mimeType: "image/jpeg",
    });
    expect(sent.map((file) => file.name)).toEqual(["IMG_1.HEIC", "IMG_1.jpg"]);
    expect(shim.modes.get("heif")).toBe("converted");

    await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    expect(sent.map((file) => file.name)).toEqual([
      "IMG_1.HEIC",
      "IMG_1.jpg",
      "IMG_1.jpg",
    ]);
    expect(convert).toHaveBeenCalledTimes(2);
  });

  it("steps aside for good once bb converts the format itself", async () => {
    const { shim, sent, convert, onNative } = setup((file) =>
      uploaded(file.name.replace(/\.\w+$/u, ".jpg"), "image/jpeg"),
    );
    await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    expect(convert).not.toHaveBeenCalled();
    expect(onNative).toHaveBeenCalledExactlyOnceWith("heif");
    expect(sent.map((file) => file.type)).toEqual(["image/heic", "image/heic"]);
  });

  it("starts out stepped aside for formats the server already reported native", async () => {
    const fetchMock = vi.fn(async () => uploaded("x.jpg", "image/jpeg"));
    const convert = vi.fn();
    const shim = createShimmedFetch(
      { fetch: fetchMock, convert, onNative: vi.fn(), initialNative: ["heif"] },
      ORIGIN,
    );
    await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    expect(convert).not.toHaveBeenCalled();
  });

  it("replaces a TIFF that bb stored verbatim with a converted copy", async () => {
    const { shim, sent } = setup((file) => uploaded(file.name, file.type));
    const response = await shim.fetch(
      UPLOAD_URL,
      uploadInit(new File(["x"], "scan.tiff", { type: "image/tiff" })),
    );
    await expect(response.json()).resolves.toMatchObject({ mimeType: "image/jpeg" });
    expect(sent.map((file) => file.type)).toEqual(["image/tiff", "image/jpeg"]);
  });

  it("explains a failed conversion instead of bb's generic rejection", async () => {
    const { shim, convert } = setup(() => heicRejected());
    convert.mockRejectedValueOnce(new Error("sips could not read the image"));
    const response = await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      code: "invalid_request",
      message: "Could not convert IMG_1.HEIC to JPEG or PNG: sips could not read the image",
    });
  });

  it("does not hide server errors other than a rejection", async () => {
    const { shim, convert } = setup(() => new Response("boom", { status: 500 }));
    const response = await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    expect(response.status).toBe(500);
    expect(convert).not.toHaveBeenCalled();
  });

  it("keeps the request's other options on the re-upload", async () => {
    const { shim, fetchMock } = setup((file) =>
      file.type === "image/heic" ? heicRejected() : uploaded(file.name, file.type),
    );
    await shim.fetch(UPLOAD_URL, uploadInit(heic()));
    const retry = fetchMock.mock.calls[1];
    expect(retry?.[0]).toBe(UPLOAD_URL);
    expect(retry?.[1]).toMatchObject({
      method: "POST",
      headers: { "x-bb-app-surface": "desktop" },
    });
  });
});
