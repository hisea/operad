// The menu bar's panel (the MenuBar board): the text and bar colors it puts on
// its surfaces, in the four themes. Text at 4.5:1, bars at 3:1 on their track.
// A row under the mouse is a 6% `ink` tint over the card, as every row on a
// `menu` ground (owner, 2026-12-23; the board has 3%). The row the keyboard is
// on is measured in `menu-contrast.test.ts`.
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

/** The card (the panel is on the `menu` surface) with the hover tint on it: 6% of `ink` over `menu`. */
function hovered(theme: ResolvedTheme): Rgba {
  const menu = opaque(theme, "menu");
  const ink = opaque(theme, "ink");
  const mix = (a: number, b: number): number => a * 0.94 + b * 0.06;
  return { r: mix(menu.r, ink.r), g: mix(menu.g, ink.g), b: mix(menu.b, ink.b), a: 1 };
}

describe("the panel's surfaces", () => {
  test("its text is at 4.5:1 on the card (menu) and on a hovered row (6% ink over it), in all four themes", () => {
    for (const id of IDS) {
      const theme = themeOf(id);
      // Titles and names ink, the reason and shares mid, ages, times, notes and shortcuts weak, a low share warn.
      for (const text of ["ink", "mid", "weak", "warn"] as const) {
        const onCard = ratio(theme, text, "menu");
        expect(`${id} ${text} on menu: ${onCard >= 4.5}`).toBe(`${id} ${text} on menu: true`);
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

  test("the track itself shows against the card: faint on menu is at least 1.2:1 in every theme", () => {
    for (const id of IDS) {
      const value = ratio(themeOf(id), "faint", "menu");
      expect(`${id} faint on menu: ${value >= 1.2}`).toBe(`${id} faint on menu: true`);
    }
  });

  test("the focus ring (now) is at 3:1 on the card and on a hovered row", () => {
    for (const id of IDS) {
      const theme = themeOf(id);
      expect(`${id} now on menu: ${ratio(theme, "now", "menu") >= 3}`).toBe(`${id} now on menu: true`);
      expect(`${id} now on hover: ${contrastRatio(opaque(theme, "now"), hovered(theme)) >= 3}`).toBe(`${id} now on hover: true`);
    }
  });

  test("the card's shadow is the theme's pop shadow", () => {
    for (const id of IDS) expect(themeOf(id).shadow.pop.length).toBeGreaterThan(0);
    expect(themeOf("light").shadow.pop).toBe("0 0 0 1px rgba(20,20,30,.08),0 8px 24px rgba(20,20,30,.10)");
  });
});
