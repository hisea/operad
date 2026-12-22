// The icons of the three apps: the desktop's and the phone's nsh.json and the
// Swift app's asset catalog. It runs with the desktop's tests and, for a change
// to the phone alone, from scripts/verify-ios-nsh.sh.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { LOOKS, macosIcon, readPng, shapedOf, shippedOf, sourceOf } from "../../scripts/macos-icon.ts";
import { APP_ICONS } from "../../src/logic/appicon.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const PHONE_ICONS = join(ROOT, "ios", "icon");
const SWIFT_SET = join(ROOT, "ios", "Operad", "Assets.xcassets", "AppIcon.appiconset");

/** The width and height in a PNG's header; throws when the file is missing or not a PNG. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The file an app's nsh.json names as its icon. */
function namedIcon(app: string): string {
  const { icon } = JSON.parse(readFileSync(join(ROOT, app, "nsh.json"), "utf8")) as { icon?: unknown };
  if (typeof icon !== "string") throw new Error(`${app}/nsh.json has no icon path`);
  return join(ROOT, app, icon);
}

const SQUARE = { width: 1024, height: 1024 };

describe("app icons", () => {
  test("the desktop app and the phone app are built with the dark look, a 1024×1024 PNG", () => {
    expect(namedIcon("desktop/app")).toBe(shapedOf("dark"));
    expect(namedIcon("ios/app")).toBe(join(PHONE_ICONS, "dark", "AppIcon-1024.png"));
    for (const app of ["desktop/app", "ios/app"]) expect(pngSize(namedIcon(app))).toEqual(SQUARE);
  });

  test("there is a folder for each look Settings offers, and the phone has the same marks", () => {
    expect([...LOOKS]).toEqual([...APP_ICONS]);
    for (const folder of [join(ROOT, "desktop", "assets", "icon"), PHONE_ICONS]) expect(readdirSync(folder).filter((name) => !name.startsWith(".")).sort()).toEqual([...LOOKS].sort());
    for (const look of LOOKS) expect(readFileSync(join(PHONE_ICONS, look, "AppIcon-1024.png")).equals(readFileSync(sourceOf(look)))).toBe(true);
  });

  for (const look of LOOKS) {
    test(`the desktop's ${look} icon has macOS's shape: transparent margin and corners, an opaque 824 body`, () => {
      const image = readPng(shapedOf(look));
      expect({ width: image.width, height: image.height }).toEqual(SQUARE);
      const alpha = (x: number, y: number): number => image.pixels[(y * 1024 + x) * 4 + 3] ?? -1;
      // The outer ring, past the reach of the shadow, is empty.
      for (let i = 0; i < 1024; i++) {
        for (let depth = 0; depth < 44; depth++) {
          if (alpha(i, depth) + alpha(i, 1023 - depth) + alpha(depth, i) + alpha(1023 - depth, i) !== 0) throw new Error(`the margin is not empty at ${i}, ${depth}`);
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

    test(`the desktop's ${look} icon is the one scripts/macos-icon.ts makes from the full-bleed source`, () => {
      const made = macosIcon(readPng(sourceOf(look))).pixels;
      expect(Buffer.from(made).equals(Buffer.from(readPng(shapedOf(look)).pixels))).toBe(true);
      // The app ships the same file.
      expect(readFileSync(shippedOf(look)).equals(readFileSync(shapedOf(look)))).toBe(true);
    });
  }

  test("the Swift app's set has the dark look alone, for every appearance of the system", () => {
    const { images } = JSON.parse(readFileSync(join(SWIFT_SET, "Contents.json"), "utf8")) as { images: { filename: string; appearances?: unknown }[] };
    expect(images.map((image) => [image.filename, image.appearances])).toEqual([["AppIcon-1024.png", undefined]]);
    expect(readdirSync(SWIFT_SET).sort()).toEqual(["AppIcon-1024.png", "Contents.json"]);
    expect(readFileSync(join(SWIFT_SET, "AppIcon-1024.png")).equals(readFileSync(sourceOf("dark")))).toBe(true);
  });
});
