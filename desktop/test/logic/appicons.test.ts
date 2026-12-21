// The icons of the three apps: the desktop's and the phone's nsh.json and the
// Swift app's asset catalog. It runs with the desktop's tests and, for a change
// to the phone alone, from scripts/verify-ios-nsh.sh.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { dirname, join } from "path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const SWIFT_SET = join(ROOT, "ios", "Operad", "Assets.xcassets", "AppIcon.appiconset");

/** The width and height in a PNG's header; throws when the file is missing or not a PNG. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const SQUARE = { width: 1024, height: 1024 };

describe("app icons", () => {
  for (const app of ["desktop/app", "ios/app"]) {
    test(`${app}/nsh.json names a 1024×1024 PNG`, () => {
      const config = join(ROOT, app, "nsh.json");
      const { icon } = JSON.parse(readFileSync(config, "utf8")) as { icon?: unknown };
      if (typeof icon !== "string") throw new Error(`${config} has no icon path`);
      expect(pngSize(join(dirname(config), icon))).toEqual(SQUARE);
    });
  }

  test("the Swift app's set has a 1024×1024 PNG for the plain, dark and tinted looks", () => {
    const { images } = JSON.parse(readFileSync(join(SWIFT_SET, "Contents.json"), "utf8")) as {
      images: { filename: string; appearances?: { value: string }[] }[];
    };
    expect(images.map((image) => image.appearances?.[0]?.value ?? "plain")).toEqual(["plain", "dark", "tinted"]);
    for (const image of images) expect(pngSize(join(SWIFT_SET, image.filename))).toEqual(SQUARE);
  });
});
