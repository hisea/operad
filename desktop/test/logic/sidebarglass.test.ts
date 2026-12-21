import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hasLiquidGlass, isTransparency, nudgedTransparency, sidebarLook, TRANSPARENCY_DEFAULT } from "../../src/logic/sidebarglass";
import { transparencyOf, withTransparency } from "../../src/logic/settings";
import type { Rgba } from "../../src/logic/theme";
import { WORDS, WORD_TABLES } from "../../src/logic/words";

const DESKTOP = join(import.meta.dir, "..", "..");
const GROUND = { light: "#e7e7ec", dark: "#09090b", paper: "#e7dfd2", "paper-dark": "#0d0b09" } as const;
const rgba = (text: string): Rgba => {
  const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(text);
  if (match === null) throw new Error(`not an rgba: ${text}`);
  return { r: Number(match[1]) / 255, g: Number(match[2]) / 255, b: Number(match[3]) / 255, a: Number(match[4]) };
};

describe("the slider's place, words and default", () => {
  test("the default is 50, the middle of 0 to 100, and a value outside the whole numbers 0 to 100 is not one", () => {
    expect(TRANSPARENCY_DEFAULT).toBe(50);
    for (const good of [0, 1, 50, 99, 100]) expect(isTransparency(good)).toBe(true);
    for (const bad of [-1, 101, 50.5, "50", null, undefined, Number.NaN]) expect(isTransparency(bad)).toBe(false);
  });

  test("the words, in English and in Chinese, are those of ADR 0002 D2", () => {
    expect(WORD_TABLES.en.transparency).toBe("Transparency");
    expect(WORD_TABLES.en.transparencyLine).toBe("How much of what is behind the window shows through the sidebar.");
    expect(WORD_TABLES["zh-Hans"].transparency).toBe("透明度");
    expect(WORD_TABLES["zh-Hans"].transparencyLine).toBe("侧栏透出多少窗口后面的内容。");
    expect(WORDS.transparency.length).toBeGreaterThan(0);
    const adr = readFileSync(join(DESKTOP, "..", "docs", "adr", "0002-core-boundary.md"), "utf8");
    expect(adr).toContain("| Transparency | 透明度 |");
    expect(adr).toContain("| How much of what is behind the window shows through the sidebar. | 侧栏透出多少窗口后面的内容。 |");
  });
});

describe("the default draws today's look exactly", () => {
  for (const [id, ground] of Object.entries(GROUND)) {
    test(`${id}: the sidebar material under bg-ground/68, no style, on the window's own sidebar material`, () => {
      for (const glass of [true, false]) {
        expect(sidebarLook(TRANSPARENCY_DEFAULT, ground, glass)).toEqual({
          windowBackdrop: "sidebar",
          transparent: false,
          backdrop: { material: "sidebar", blending: "behindWindow" },
          groundClass: "bg-ground/68",
          style: {},
        });
      }
    });
  }
});

describe("the two ends", () => {
  test("the left end is the ground opaque: no material, no glass, no transparent window", () => {
    expect(sidebarLook(0, GROUND.light, true)).toEqual({ windowBackdrop: "none", transparent: false, groundClass: "bg-ground", style: {} });
    expect(sidebarLook(0, GROUND.light, false)).toEqual(sidebarLook(0, GROUND.light, true));
  });

  test("between the left end and the default the ground falls from 100% to 68% over the sidebar material", () => {
    const percents = [1, 10, 25, 49].map((value) => Number(/\/(\d+)$/.exec(sidebarLook(value, GROUND.light, true).groundClass)?.[1]));
    expect(percents).toEqual([99, 94, 84, 69]);
    for (const value of [1, 25, 49]) expect(sidebarLook(value, GROUND.light, true).backdrop?.material).toBe("sidebar");
  });

  test("the right end on a light ground is look C: glass on the root, the ground's tint at 0.28 and the wash 0.56 of the ground mixed 55% toward white", () => {
    const look = sidebarLook(100, GROUND.light, true);
    expect(look).toEqual({
      windowBackdrop: "none",
      transparent: true,
      groundClass: "",
      style: { glassEffect: "regular", glassTintColor: "rgba(231, 231, 236, 0.28)", backgroundColor: "rgba(244, 244, 246, 0.56)" },
    });
    // Only glass: a backdrop would win over it.
    expect(look.backdrop).toBeUndefined();
  });

  test("the right end on a dark ground is the glass with no tint under a wash of the ground at 0.72", () => {
    const look = sidebarLook(100, GROUND.dark, true);
    expect(look.style).toEqual({ glassEffect: "regular", glassTintColor: "rgba(9, 9, 11, 0)", backgroundColor: "rgba(9, 9, 11, 0.72)" });
    expect(look.backdrop).toBeUndefined();
    expect(look.windowBackdrop).toBe("none");
    expect(look.transparent).toBe(true);
  });

  test("each of the four themes is dark or light as its ground is, at the right end", () => {
    for (const id of ["light", "paper"] as const) expect(sidebarLook(100, GROUND[id], true).style.glassTintColor).toContain(", 0.28)");
    for (const id of ["dark", "paper-dark"] as const) expect(sidebarLook(100, GROUND[id], true).style.glassTintColor).toContain(", 0)");
  });

  test("right of the default the wash thins at every step on every ground, and only a light ground's glass takes a tint", () => {
    for (const glass of [true, false]) {
      for (const [id, ground] of Object.entries(GROUND)) {
        let tint = 0;
        let wash = 1;
        for (let value = 51; value <= 100; value++) {
          const style = sidebarLook(value, ground, glass).style;
          const nextWash = rgba(style.backgroundColor ?? "").a;
          const nextTint = style.glassTintColor === undefined ? 0 : rgba(style.glassTintColor).a;
          expect(nextWash).toBeLessThanOrEqual(wash);
          expect(nextTint).toBeGreaterThanOrEqual(tint);
          if (id.endsWith("dark")) expect(nextTint).toBe(0);
          wash = nextWash;
          tint = nextTint;
        }
      }
    }
  });
});

describe("before macOS 26 there is no glass", () => {
  test("Liquid Glass is from macOS 26", () => {
    expect(hasLiquidGlass("26.0")).toBe(true);
    expect(hasLiquidGlass("27.1")).toBe(true);
    expect(hasLiquidGlass("15.6")).toBe(false);
    expect(hasLiquidGlass("14.0")).toBe(false);
  });

  test("the right part of the range is the underWindowBackground blur, with a wash and never glass or a see-through ground without blur", () => {
    for (const value of [51, 75, 100]) {
      for (const ground of Object.values(GROUND)) {
        const look = sidebarLook(value, ground, false);
        expect(look.backdrop).toEqual({ material: "underWindowBackground", blending: "behindWindow" });
        expect(look.style.glassEffect).toBeUndefined();
        expect(look.style.glassTintColor).toBeUndefined();
        expect(look.transparent).toBe(true);
        expect(look.style.backgroundColor).toBeDefined();
      }
    }
    expect(sidebarLook(100, GROUND.light, false).style.backgroundColor).toBe("rgba(244, 244, 246, 0.56)");
    expect(sidebarLook(100, GROUND.dark, false).style.backgroundColor).toBe("rgba(9, 9, 11, 0.55)");
  });

  test("a look never has a backdrop and glass together, at any value", () => {
    for (let value = 0; value <= 100; value++) {
      for (const glass of [true, false]) {
        const look = sidebarLook(value, GROUND.dark, glass);
        expect(look.backdrop !== undefined && look.style.glassEffect !== undefined).toBe(false);
        // Every look that is see-through has a blur under it: a backdrop or glass.
        if (look.transparent) expect(look.backdrop !== undefined || look.style.glassEffect !== undefined).toBe(true);
      }
    }
  });
});

describe("what was measured on real test windows", () => {
  // Task 261220-nr23 (2026-12-20), on macOS 27 with Liquid Glass, over a busy and a plain light backdrop, at 0, 10, ..., 100.
  // The test windows were not the active window.
  //
  // SHOWN: how much of the backdrop shows, as the mean difference per color channel (0 to 255) between the two backdrops'
  // pictures of the sidebar strip, the labels masked out. In the light theme at 50 and left of it the difference is about one
  // level and repeated runs differ by up to 0.4, so those are the medians of the runs (five from 20 up, two at 10).
  //
  // LABELS: of the six weak labels (Tasks, Terminal, Scout, Alpha, Release notes, Settings), the weakest one's median contrast
  // ratio over the busy and over the plain backdrop, then the worst place (the pixels nearest the text color) over each.
  const VALUES = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] as const;
  const SHOWN = {
    light: [0, 0.14, 0.54, 0.59, 0.79, 0.99, 10.95, 11.6, 12.21, 12.74, 13.27],
    paper: [0, 0.33, 0.56, 0.76, 0.99, 1.17, 10.92, 11.48, 12.12, 12.76, 13.02],
    dark: [0, 1.21, 2.56, 4.04, 5.48, 6.2, 6.84, 7.65, 8.1, 8.92, 9.74],
    "paper-dark": [0, 1.12, 3.12, 4.12, 4.81, 6.33, 6.81, 7.73, 8.37, 8.99, 9.47],
  } as const;
  const LABELS = {
    light: [
      [5.45, 5.45, 2.65, 2.65],
      [5.43, 5.44, 2.65, 2.65],
      [5.4, 5.44, 2.64, 2.65],
      [5.35, 5.39, 2.61, 2.62],
      [5.33, 5.43, 2.61, 2.64],
      [5.36, 5.42, 2.63, 2.64],
      [5.09, 5.59, 2.59, 2.71],
      [5.08, 5.64, 2.6, 2.71],
      [5.08, 5.69, 2.62, 2.74],
      [5.1, 5.74, 2.62, 2.74],
      [5.08, 5.74, 2.63, 2.74],
    ],
    paper: [
      [5.59, 5.59, 2.69, 2.69],
      [5.61, 5.63, 2.71, 2.72],
      [5.59, 5.63, 2.71, 2.72],
      [5.58, 5.64, 2.71, 2.72],
      [5.56, 5.64, 2.71, 2.72],
      [5.55, 5.63, 2.71, 2.72],
      [5.35, 5.9, 2.7, 2.79],
      [5.39, 5.99, 2.73, 2.82],
      [5.47, 6.1, 2.76, 2.86],
      [5.49, 6.16, 2.76, 2.86],
      [5.53, 6.21, 2.8, 2.89],
    ],
    dark: [
      [7.4, 7.4, 2.06, 2.06],
      [7.23, 7.22, 2.03, 2.02],
      [7, 6.96, 1.97, 1.97],
      [6.75, 6.6, 1.94, 1.91],
      [6.42, 6.19, 1.91, 1.86],
      [6.01, 5.83, 1.85, 1.83],
      [5.64, 5.83, 1.82, 1.83],
      [5.44, 5.62, 1.8, 1.8],
      [5.19, 5.34, 1.77, 1.78],
      [4.99, 5.19, 1.74, 1.75],
      [4.74, 5.04, 1.72, 1.73],
    ],
    "paper-dark": [
      [7.5, 7.5, 2.03, 2.03],
      [7.3, 7.29, 2, 2],
      [6.95, 6.84, 1.94, 1.94],
      [6.68, 6.51, 1.91, 1.89],
      [6.33, 6.15, 1.87, 1.86],
      [6.04, 5.79, 1.83, 1.81],
      [5.64, 5.78, 1.8, 1.81],
      [5.35, 5.59, 1.77, 1.78],
      [5.19, 5.38, 1.75, 1.77],
      [4.95, 5.16, 1.72, 1.73],
      [4.78, 4.97, 1.71, 1.72],
    ],
  } as const;
  // Before macOS 26: the same Mac made to draw the look without glass, at 0, 50, 51, 75 and 100. Only the dark themes are
  // held: in the light themes the whole range is within two levels, inside the noise.
  const SHOWN_WITHOUT_GLASS = {
    dark: [0, 5.85, 6.42, 7.68, 8.24],
    "paper-dark": [0, 6, 6.95, 7.83, 9.89],
  } as const;

  // The looks the windows right of the default were drawn with, as [glass tint, wash]; a change of one makes the numbers
  // above stale. The default and left of it are the ground's class over the sidebar material.
  const DRAWN_PERCENT = [100, 94, 87, 81, 74, 68] as const;
  const LIGHT = [
    ["rgba(231, 231, 236, 0.056)", "rgba(234, 234, 238, 0.656)"],
    ["rgba(231, 231, 236, 0.112)", "rgba(236, 236, 240, 0.632)"],
    ["rgba(231, 231, 236, 0.168)", "rgba(239, 239, 242, 0.608)"],
    ["rgba(231, 231, 236, 0.224)", "rgba(242, 242, 244, 0.584)"],
    ["rgba(231, 231, 236, 0.28)", "rgba(244, 244, 246, 0.56)"],
  ] as const;
  const PAPER = [
    ["rgba(231, 223, 210, 0.056)", "rgba(234, 227, 215, 0.656)"],
    ["rgba(231, 223, 210, 0.112)", "rgba(236, 230, 220, 0.632)"],
    ["rgba(231, 223, 210, 0.168)", "rgba(239, 234, 225, 0.608)"],
    ["rgba(231, 223, 210, 0.224)", "rgba(242, 237, 230, 0.584)"],
    ["rgba(231, 223, 210, 0.28)", "rgba(244, 241, 235, 0.56)"],
  ] as const;
  const DARK_WASHES = [0.808, 0.786, 0.764, 0.742, 0.72] as const;
  const DRAWN = {
    light: LIGHT,
    paper: PAPER,
    dark: DARK_WASHES.map((wash) => ["rgba(9, 9, 11, 0)", `rgba(9, 9, 11, ${wash})`] as const),
    "paper-dark": DARK_WASHES.map((wash) => ["rgba(13, 11, 9, 0)", `rgba(13, 11, 9, ${wash})`] as const),
  };
  const IDS = ["light", "paper", "dark", "paper-dark"] as const;

  test("the mapping still makes the looks that were measured", () => {
    for (const id of IDS) {
      const drawn = VALUES.slice(1).map((value) => {
        const look = sidebarLook(value, GROUND[id], true);
        return value <= TRANSPARENCY_DEFAULT ? look.groundClass : [look.style.glassTintColor, look.style.backgroundColor];
      });
      const expected: unknown[] = [...DRAWN_PERCENT.slice(1).map((percent) => `bg-ground/${percent}`), ...DRAWN[id]];
      expect<unknown[]>(drawn, id).toEqual(expected);
    }
    for (const [id, ground, color] of [["dark", GROUND.dark, "9, 9, 11"], ["paper-dark", GROUND["paper-dark"], "13, 11, 9"]] as const) {
      const washes = [51, 75, 100].map((value) => sidebarLook(value, ground, false).style.backgroundColor);
      expect(washes, id).toEqual([`rgba(${color}, 0.648)`, `rgba(${color}, 0.6)`, `rgba(${color}, 0.55)`]);
    }
  });

  test("what shows never falls from one value to the next, and the right end shows clearly more than the default", () => {
    for (const id of IDS) {
      const shown: readonly number[] = SHOWN[id];
      expect(shown.length).toBe(VALUES.length);
      expect(shown, id).toEqual([...shown].sort((a, b) => a - b));
      expect(shown[10] ?? 0, id).toBeGreaterThan(1.4 * (shown[5] ?? Number.POSITIVE_INFINITY));
    }
    for (const shown of Object.values(SHOWN_WITHOUT_GLASS)) {
      expect<readonly number[]>(shown).toEqual([...shown].sort((a, b) => a - b));
      expect(shown[4]).toBeGreaterThan(1.3 * shown[1]);
    }
  });

  test("the weakest text's median holds 4.5:1 at every value, over both backdrops, in all four themes", () => {
    for (const id of IDS) {
      expect(LABELS[id].length).toBe(VALUES.length);
      for (const [busy, plain] of LABELS[id]) expect(Math.min(busy, plain), id).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the worst place stays at 1.7:1 or more in the dark themes and 2.5:1 or more in the light, 2.6:1 at the right end", () => {
    for (const id of IDS) {
      const dark = id.endsWith("dark");
      for (const [, , busy, plain] of LABELS[id]) expect(Math.min(busy, plain), id).toBeGreaterThanOrEqual(dark ? 1.7 : 2.5);
      const [, , busy = 0, plain = 0] = LABELS[id][10] ?? [];
      expect(Math.min(busy, plain), id).toBeGreaterThanOrEqual(dark ? 1.7 : 2.6);
    }
  });
});

describe("a screen reader", () => {
  test("hears the value as a percentage and steps it by one with increment and decrement, held to 0 and 100", () => {
    expect(nudgedTransparency(50, "increment")).toBe(51);
    expect(nudgedTransparency(50, "decrement")).toBe(49);
    expect(nudgedTransparency(100, "increment")).toBe(100);
    expect(nudgedTransparency(0, "decrement")).toBe(0);
    expect(nudgedTransparency(50, "other")).toBe(50);
  });
});

describe("saved and read back", () => {
  test("a missing, broken or out-of-range value is the default; a good one is read", () => {
    expect(transparencyOf(undefined)).toBe(50);
    expect(transparencyOf("not json")).toBe(50);
    expect(transparencyOf(JSON.stringify({ transparency: 101 }))).toBe(50);
    expect(transparencyOf(JSON.stringify({ transparency: "80" }))).toBe(50);
    expect(transparencyOf(JSON.stringify({ transparency: 0 }))).toBe(0);
    expect(transparencyOf(JSON.stringify({ transparency: 80 }))).toBe(80);
  });

  test("writing keeps every other key and reads back", () => {
    const text = withTransparency(JSON.stringify({ askedService: true, scale: 110, theme: { light: "paper" } }), 73);
    expect(JSON.parse(text)).toEqual({ askedService: true, scale: 110, theme: { light: "paper" }, transparency: 73 });
    expect(transparencyOf(text)).toBe(73);
    expect(transparencyOf(withTransparency(undefined, 0))).toBe(0);
  });
});

describe("how the app uses the look", () => {
  const appSource = readFileSync(join(DESKTOP, "app", "App.tsx"), "utf8");
  const lookSource = readFileSync(join(DESKTOP, "app", "transparency.ts"), "utf8");
  const settingsSource = readFileSync(join(DESKTOP, "app", "settings.tsx"), "utf8");

  test("the window and the root view take their material and ground from the look, and only the root does", () => {
    const rootTag = /<View\s+testID="root"[\s\S]*?>/.exec(appSource)?.[0] ?? "";
    expect(rootTag).toContain("macos={{ backdrop: windowLook().backdrop }}");
    expect(rootTag).toContain("style={windowLook().style}");
    expect(rootTag).toContain("windowLook().groundClass");
    const sidebarTag = /<View\s+testID="sidebar"[\s\S]*?>/.exec(appSource)?.[0] ?? "";
    expect(sidebarTag).not.toContain("backdrop");
    expect(sidebarTag).not.toContain("windowLook");
    expect(appSource).toContain("backdrop={windowLook().windowBackdrop} transparent={windowLook().transparent}");
    // The sheet keeps its class: it is never given the look.
    expect(appSource).toContain("${FRAME.sheet}");
  });

  test("it is read before the window opens, the glass follows the system's version, and other systems keep the solid ground", () => {
    expect(appSource.indexOf("await loadTransparency()")).toBeGreaterThan(0);
    expect(appSource.indexOf("await loadTransparency()")).toBeLessThan(appSource.indexOf("mount(() =>"));
    expect(lookSource).toContain("hasLiquidGlass(platform.version)");
    expect(lookSource).toContain('platform.os !== "macos" ? ELSEWHERE');
  });

  test("the menu bar's panel and the menus do not use it", () => {
    for (const file of ["panel.tsx", "menubar.ts", "botmenu.tsx"]) expect(readFileSync(join(DESKTOP, "app", file), "utf8")).not.toContain("windowLook");
  });

  test("the slider is one nsh/base Slider from 0 to 100 by 1, named by its words, on macOS only", () => {
    expect(settingsSource).toContain("<Slider");
    expect(settingsSource).toContain("min={0}");
    expect(settingsSource).toContain("max={100}");
    expect(settingsSource).toContain("step={1}");
    expect(settingsSource).toContain("accessibilityLabel={WORDS.transparency}");
    expect(settingsSource).toContain("text: `${transparency()}%`");
    expect(settingsSource).toContain('platform.os === "macos" ? <TransparencyRow /> : null');
  });
});
