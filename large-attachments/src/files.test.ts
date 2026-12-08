import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_LIMIT_BYTES,
  dayFolder,
  expiredDayFolders,
  formatSize,
  safeFileName,
  splitBySize,
} from "./files";

describe("splitBySize", () => {
  it("keeps files at the limit for BB and moves larger ones aside", () => {
    const atLimit = { name: "a.mp4", size: ATTACHMENT_LIMIT_BYTES };
    const over = { name: "b.mp4", size: ATTACHMENT_LIMIT_BYTES + 1 };
    expect(splitBySize([atLimit, over])).toEqual({ small: [atLimit], large: [over] });
  });
});

describe("formatSize", () => {
  it("rounds up to one decimal in MB, then GB", () => {
    expect(formatSize(49_912_218)).toBe("47.7 MB");
    expect(formatSize(3 * 1024 ** 3)).toBe("3 GB");
  });
});

describe("safeFileName", () => {
  it("keeps one path segment", () => {
    expect(safeFileName("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(safeFileName("..")).toBe("attachment");
    expect(safeFileName("  ")).toBe("attachment");
    expect(safeFileName("reel 1.1x.mp4")).toBe("reel 1.1x.mp4");
  });
});

describe("expiredDayFolders", () => {
  it("returns only day folders before the cutoff", () => {
    const now = new Date(2026, 11, 31, 12);
    expect(dayFolder(now)).toBe("2026-12-31");
    expect(
      expiredDayFolders(["2026-11-30", "2026-12-01", "2026-12-31", "notes"], now, 30),
    ).toEqual(["2026-11-30"]);
  });
});
