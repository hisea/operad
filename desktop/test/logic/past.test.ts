// Finished steps use `past`: the token, its real bar surfaces and their contrast (3:1).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { contrastRatio, loadThemes, pairRatio, parseColor } from "../../src/logic/theme";

const DESKTOP = join(import.meta.dir, "..", "..");
const set = loadThemes(builtInThemes(), new Map());

const EXPECTED = {
  light: "#7E7E88",
  dark: "#85858F",
  paper: "#2B2722",
  "paper-dark": "#E8E0D4",
} as const;

// The surfaces a step bar stands on: the row's sheet or ground, a selected row
// (lift), a table row in a well, the fill used in the list, and the window ground.
const SURFACES = ["ground", "sheet", "fill", "lift", "well"] as const;

describe("the past token", () => {
  test("has the owner's values in the four themes and the design system", () => {
    const design = JSON.parse(readFileSync(join(DESKTOP, "design", "system", "tokens.json"), "utf8")) as {
      color: { tokens: { name: string; value: Record<string, string> }[] };
    };
    const designed = design.color.tokens.find((token) => token.name === "past");
    for (const [id, color] of Object.entries(EXPECTED)) {
      expect(set.themes.get(id)?.color.past).toBe(color);
      expect(designed?.value[id]).toBe(color);
    }
  });

  test("is at 3:1 or better on every real bar surface in all four themes", () => {
    for (const id of ["light", "dark", "paper", "paper-dark"] as const) {
      const theme = set.themes.get(id);
      if (theme === undefined) throw new Error(`no theme ${id}`);
      for (const on of SURFACES) {
        const ratio = pairRatio(theme, { text: "past", on, min: 3 });
        expect(`${id} past on ${on}: ${ratio >= 3}`).toBe(`${id} past on ${on}: true`);
      }
    }
  });

  test("light's ratios are the owner's: sheet 3.82, lift 4.02, fill 3.50, ground 3.26", () => {
    const light = set.themes.get("light");
    if (light === undefined) throw new Error("no light");
    expect(pairRatio(light, { text: "past", on: "sheet", min: 3 })).toBeCloseTo(3.82, 2);
    expect(pairRatio(light, { text: "past", on: "lift", min: 3 })).toBeCloseTo(4.02, 2);
    expect(pairRatio(light, { text: "past", on: "fill", min: 3 })).toBeCloseTo(3.50, 2);
    expect(pairRatio(light, { text: "past", on: "ground", min: 3 })).toBeCloseTo(3.26, 2);
  });

  test("a hovered row (3% ink over sheet or well) and a selected row (lift) keep 3:1", () => {
    for (const id of ["light", "dark", "paper", "paper-dark"] as const) {
      const theme = set.themes.get(id);
      if (theme === undefined) throw new Error(`no theme ${id}`);
      const ink = parseColor(theme.color.ink);
      const past = parseColor(theme.color.past);
      if (ink === undefined || past === undefined) throw new Error("unreadable");
      const hover = (base: string): ReturnType<typeof parseColor> => {
        const under = parseColor(base);
        if (under === undefined) throw new Error("unreadable");
        const mix = (front: number, back: number): number => front * 0.03 + back * 0.97;
        return { r: mix(ink.r, under.r), g: mix(ink.g, under.g), b: mix(ink.b, under.b), a: 1 };
      };
      for (const base of [theme.color.sheet, theme.color.well]) {
        const ground = hover(base);
        if (ground === undefined) throw new Error("unreadable");
        expect(`${id} hovered row: ${contrastRatio(past, ground) >= 3}`).toBe(`${id} hovered row: true`);
      }
    }
  });
});
