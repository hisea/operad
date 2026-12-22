// The icons of the two apps: the desktop's and the phone's nsh.json. It runs with the desktop's tests and, for a change
// to the phone alone, from scripts/verify-ios-nsh.sh.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { LOOKS, macosIcon, readPng, shapedOf, shippedOf, sourceOf } from "../../scripts/macos-icon.ts";
import { APP_ICONS } from "../../src/logic/appicon.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const PHONE_ICONS = join(ROOT, "ios", "app", "icons");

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
    expect(namedIcon("ios/app")).toBe(join(PHONE_ICONS, "dark.png"));
    for (const app of ["desktop/app", "ios/app"]) expect(pngSize(namedIcon(app))).toEqual(SQUARE);
  });

  test("there is a picture for each look Settings offers, and the phone has the same marks", () => {
    expect([...LOOKS]).toEqual([...APP_ICONS]);
    const listed = (folder: string): string[] => readdirSync(folder).filter((name) => !name.startsWith(".")).sort();
    expect(listed(join(ROOT, "desktop", "assets", "icon"))).toEqual([...LOOKS].sort());
    expect(listed(PHONE_ICONS)).toEqual(LOOKS.map((look) => `${look}.png`).sort());
    for (const look of LOOKS) expect(readFileSync(join(PHONE_ICONS, `${look}.png`)).equals(readFileSync(sourceOf(look)))).toBe(true);
  });

  // iOS takes an icon as a full square: it cuts the corners itself and allows no transparency.
  test("the phone's pictures have no transparency: 8-bit RGB, no transparent colour", () => {
    for (const look of LOOKS) {
      const bytes = readFileSync(join(PHONE_ICONS, `${look}.png`));
      expect([bytes[24], bytes[25]]).toEqual([8, 2]);
      expect(bytes.includes("tRNS")).toBe(false);
    }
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
});
