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

  test("the right end on a dark ground is the glass tinted 0.65 under a wash of the ground raised to 0.75", () => {
    const look = sidebarLook(100, GROUND.dark, true);
    expect(look.style).toEqual({ glassEffect: "regular", glassTintColor: "rgba(9, 9, 11, 0.65)", backgroundColor: "rgba(9, 9, 11, 0.75)" });
    expect(look.backdrop).toBeUndefined();
    expect(look.windowBackdrop).toBe("none");
    expect(look.transparent).toBe(true);
  });

  test("each of the four themes is dark or light as its ground is, at the right end", () => {
    for (const id of ["light", "paper"] as const) expect(sidebarLook(100, GROUND[id], true).style.glassTintColor).toContain(", 0.28)");
    for (const id of ["dark", "paper-dark"] as const) expect(sidebarLook(100, GROUND[id], true).style.glassTintColor).toContain(", 0.65)");
  });

  test("between the default and the right end the wash thins (light) and the tint grows, a step at a time, never past the ends", () => {
    let tint = 0;
    let wash = 0.68;
    for (let value = 51; value <= 100; value++) {
      const look = sidebarLook(value, GROUND.light, true);
      const nextTint = rgba(look.style.glassTintColor ?? "rgba(0, 0, 0, 0)").a;
      const nextWash = rgba(look.style.backgroundColor ?? "rgba(0, 0, 0, 0)").a;
      expect(nextTint).toBeGreaterThanOrEqual(tint);
      expect(nextWash).toBeLessThanOrEqual(wash);
      tint = nextTint;
      wash = nextWash;
    }
    expect([tint, wash]).toEqual([0.28, 0.56]);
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

describe("the weakest text at the right end", () => {
  // Measured on real test windows (2026-12-20, task 261220-95gn) as the trial 261220-u67d measured: the sidebar's six weak
  // labels (Tasks, Terminal, Scout, Alpha, Release notes, Settings) over a busy and a plain light backdrop; for each picture the
  // weakest label's median contrast ratio, and the worst place (the pixels nearest the text colour) of the weakest.
  // The window was drawn with the wash and tint below; a change of either makes these numbers stale, so the test holds them together.
  const MEASURED_WITH = {
    light: { glassTint: "rgba(231, 231, 236, 0.28)", wash: "rgba(244, 244, 246, 0.56)" },
    dark: { glassTint: "rgba(9, 9, 11, 0.65)", wash: "rgba(9, 9, 11, 0.75)" },
  } as const;
  const WEAKEST_MEDIAN = [
    { theme: "light", busy: 5.08, plain: 5.74, worstBusy: 2.63, worstPlain: 2.74 },
    { theme: "paper", busy: 5.53, plain: 6.21, worstBusy: 2.8, worstPlain: 2.89 },
    { theme: "dark", busy: 4.73, plain: 4.9, worstBusy: 1.72, worstPlain: 1.73 },
    { theme: "paper-dark", busy: 4.71, plain: 4.87, worstBusy: 1.7, worstPlain: 1.71 },
  ] as const;

  test("the right end was drawn with the wash the measurement used", () => {
    expect(sidebarLook(100, GROUND.light, true).style).toMatchObject({ glassTintColor: MEASURED_WITH.light.glassTint, backgroundColor: MEASURED_WITH.light.wash });
    expect(sidebarLook(100, GROUND.dark, true).style).toMatchObject({ glassTintColor: MEASURED_WITH.dark.glassTint, backgroundColor: MEASURED_WITH.dark.wash });
  });

  test("the weakest text's median holds 4.5:1 over the busy and the plain light backdrop in all four themes", () => {
    for (const row of WEAKEST_MEDIAN) {
      expect(row.busy).toBeGreaterThanOrEqual(4.5);
      expect(row.plain).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("the worst place stays at 1.7:1 or more in the dark themes and 2.6:1 or more in the light (the look before the setting measured 1.8 and 2.6)", () => {
    for (const row of WEAKEST_MEDIAN) {
      const floor = row.theme === "dark" || row.theme === "paper-dark" ? 1.7 : 2.6;
      expect(row.worstBusy).toBeGreaterThanOrEqual(floor);
      expect(row.worstPlain).toBeGreaterThanOrEqual(floor);
    }
  });

  test("the trial's dark wash of 0.66 is the one that fell under 4.5:1 (3.91 and 3.94 busy, 3.97 and 3.95 plain); the raised 0.75 is not below it", () => {
    const wash = (id: keyof typeof GROUND): number => rgba(sidebarLook(100, GROUND[id], true).style.backgroundColor ?? "").a;
    expect(wash("dark")).toBeGreaterThan(0.66);
    expect(wash("paper-dark")).toBeGreaterThan(0.66);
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
