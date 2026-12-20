// The menu bar's panel (the MenuBar board): the text and bar colors it puts on
// its surfaces, in the four themes. Text at 4.5:1, bars at 3:1 on their track.
// The board's last `.rw:hover` rule is a 3% `ink` tint over the card, as the
// app's own rows have, so a hovered row is that tint and not `hov`.
import { describe, expect, test } from "bun:test";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { contrastRatio, loadThemes, pairRatio, parseColor, type ColorToken, type ResolvedTheme, type Rgba } from "../../src/logic/theme";

const set = loadThemes(builtInThemes(), new Map());
const IDS = ["light", "dark", "paper", "paper-dark"] as const;

function themeOf(id: string): ResolvedTheme {
  const theme = set.themes.get(id);
  if (theme === undefined) throw new Error(`no theme ${id}`);
  return theme;
}

// The ratio of one token over another in a theme: the app's own check of a contrast pair.
const ratio = (theme: ResolvedTheme, front: ColorToken, back: ColorToken): number => pairRatio(theme, { text: front, on: back, min: 0 });

/** A token's color over the card, opaque. */
function opaque(theme: ResolvedTheme, token: ColorToken): Rgba {
  const color = parseColor(theme.color[token]);
  if (color === undefined) throw new Error(`unreadable ${token}`);
  return color;
}

/** The card with the hover tint on it: 3% of `ink` over `sheet`. */
function hovered(theme: ResolvedTheme): Rgba {
  const sheet = opaque(theme, "sheet");
  const ink = opaque(theme, "ink");
  const mix = (a: number, b: number): number => a * 0.97 + b * 0.03;
  return { r: mix(sheet.r, ink.r), g: mix(sheet.g, ink.g), b: mix(sheet.b, ink.b), a: 1 };
}

describe("the panel's surfaces", () => {
  test("its text is at 4.5:1 on the card (sheet) and on a hovered row (3% ink over it), in all four themes", () => {
    for (const id of IDS) {
      const theme = themeOf(id);
      // Titles and names ink, the reason and shares mid, ages, times, notes and shortcuts weak, a low share warn.
      for (const text of ["ink", "mid", "weak", "warn"] as const) {
        const onCard = ratio(theme, text, "sheet");
        expect(`${id} ${text} on sheet: ${onCard >= 4.5}`).toBe(`${id} ${text} on sheet: true`);
        const onHover = contrastRatio(opaque(theme, text), hovered(theme));
        expect(`${id} ${text} on a hovered row: ${onHover >= 4.5}`).toBe(`${id} ${text} on a hovered row: true`);
      }
    }
  });

  test("its bars are at 3:1 on their faint track: the fill in ink, weak or warn", () => {
    for (const id of IDS) {
      const theme = themeOf(id);
      for (const fill of ["ink", "weak", "warn"] as const) {
        const value = ratio(theme, fill, "faint");
        expect(`${id} ${fill} bar on faint: ${value >= 3}`).toBe(`${id} ${fill} bar on faint: true`);
      }
    }
  });

  test("the track itself shows against the card: faint on sheet is at least 1.2:1 in every theme", () => {
    for (const id of IDS) {
      const value = ratio(themeOf(id), "faint", "sheet");
      expect(`${id} faint on sheet: ${value >= 1.2}`).toBe(`${id} faint on sheet: true`);
    }
  });

  test("the focus ring (now) is at 3:1 on the card and on a hovered row", () => {
    for (const id of IDS) {
      const theme = themeOf(id);
      expect(`${id} now on sheet: ${ratio(theme, "now", "sheet") >= 3}`).toBe(`${id} now on sheet: true`);
      expect(`${id} now on hover: ${contrastRatio(opaque(theme, "now"), hovered(theme)) >= 3}`).toBe(`${id} now on hover: true`);
    }
  });

  test("the card's shadow is the theme's pop shadow", () => {
    for (const id of IDS) expect(themeOf(id).shadow.pop.length).toBeGreaterThan(0);
    expect(themeOf("light").shadow.pop).toBe("0 0 0 1px rgba(20,20,30,.07),0 12px 32px rgba(20,20,30,.14)");
  });
});
