// The icons of the three apps: the desktop's and the phone's nsh.json and the
// Swift app's asset catalog. It runs with the desktop's tests and, for a change
// to the phone alone, from scripts/verify-ios-nsh.sh.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { macosIcon, readPng, SHAPED, SOURCE } from "../../scripts/macos-icon.ts";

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

  test("the desktop's icon has macOS's shape: transparent margin and corners, an opaque 824 body", () => {
    const { icon } = JSON.parse(readFileSync(join(ROOT, "desktop", "app", "nsh.json"), "utf8")) as { icon: string };
    expect(join(ROOT, "desktop", "app", icon)).toBe(SHAPED);
    const image = readPng(SHAPED);
    expect({ width: image.width, height: image.height }).toEqual(SQUARE);
    const alpha = (x: number, y: number): number => image.pixels[(y * 1024 + x) * 4 + 3] ?? -1;
    // The outer ring, past the reach of the shadow, is empty.
    for (let i = 0; i < 1024; i++) {
      for (let depth = 0; depth < 44; depth++) {
        expect([alpha(i, depth), alpha(i, 1023 - depth), alpha(depth, i), alpha(1023 - depth, i)]).toEqual([0, 0, 0, 0]);
      }
    }
    // The body reaches from 100 to 924; beside it there is only shadow.
    for (const [x, y] of [[100, 512], [923, 512], [512, 100], [512, 923], [512, 512]] as const) expect(alpha(x, y)).toBe(255);
    for (const [x, y] of [[99, 512], [924, 512], [512, 99], [512, 924]] as const) expect(alpha(x, y)).toBeLessThan(128);
    // The corners of the body's square are cut away.
    for (const [x, y] of [[104, 104], [919, 104], [104, 919], [919, 919]] as const) expect(alpha(x, y)).toBeLessThan(128);
    // The shadow falls downwards.
    expect(alpha(512, 930)).toBeGreaterThan(alpha(512, 93));
  });

  test("the desktop's icon is the one scripts/macos-icon.ts makes from the full-bleed source", () => {
    const made = macosIcon(readPng(SOURCE)).pixels;
    expect(Buffer.from(made).equals(Buffer.from(readPng(SHAPED).pixels))).toBe(true);
  });

  test("the Swift app's set has a 1024×1024 PNG for the plain, dark and tinted looks", () => {
    const { images } = JSON.parse(readFileSync(join(SWIFT_SET, "Contents.json"), "utf8")) as {
      images: { filename: string; appearances?: { value: string }[] }[];
    };
    expect(images.map((image) => image.appearances?.[0]?.value ?? "plain")).toEqual(["plain", "dark", "tinted"]);
    for (const image of images) expect(pngSize(join(SWIFT_SET, image.filename))).toEqual(SQUARE);
  });
});
