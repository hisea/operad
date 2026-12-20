// The id chip of a chat's text (fill at rest, ink 11% under the pointer) on the surfaces a chat's text stands on, in the
// four built-in themes: its id, in ink, is 4.5:1; the copy mark (ink) and the check mark (ok) are graphics, 3:1; Copy
// in the chip's menu, ink on the sheet-colored popup, is 4.5:1.
import { describe, expect, test } from "bun:test";
import { builtInThemes } from "../../src/logic/builtin-themes";
import { contrastRatio, loadThemes, parseColor, type Rgba } from "../../src/logic/theme";

const set = loadThemes(builtInThemes(), new Map());
const IDS = ["light", "dark", "paper", "paper-dark"] as const;

function color(text: string | undefined): Rgba {
  const parsed = parseColor(text ?? "");
  if (parsed === undefined) throw new Error(`unreadable color ${text}`);
  return parsed;
}

/** `front` at `alpha` over the opaque `back`. */
function tint(front: Rgba, alpha: number, back: Rgba): Rgba {
  const mix = (a: number, b: number): number => a * alpha + b * (1 - alpha);
  return { r: mix(front.r, back.r), g: mix(front.g, back.g), b: mix(front.b, back.b), a: 1 };
}

function themeOf(id: (typeof IDS)[number]) {
  const theme = set.themes.get(id);
  if (theme === undefined) throw new Error(`no theme ${id}`);
  return theme;
}

// What a chip stands on: the sheet (an agent's reply, the person's messages' column) and `fill` (the person's
// message and operad's messages, whose box is `fill`).
const SURFACES = ["sheet", "fill"] as const;

for (const id of IDS) {
  const theme = themeOf(id);
  const ink = color(theme.color.ink);
  describe(`${id}: the chip`, () => {
    for (const name of SURFACES) {
      const surface = color(theme.color[name]);
      const states = [
        ["at rest, on fill", color(theme.color.fill)],
        ["under the pointer, ink 11%", tint(ink, 0.11, surface)],
      ] as const;
      for (const [state, chip] of states) {
        test(`on ${name}, ${state}: the id in ink is 4.5:1`, () => {
          expect(contrastRatio(ink, chip)).toBeGreaterThanOrEqual(4.5);
        });
        test(`on ${name}, ${state}: the copy mark in ink is 3:1`, () => {
          expect(contrastRatio(ink, chip)).toBeGreaterThanOrEqual(3);
        });
        test(`on ${name}, ${state}: the check mark in ok is 3:1`, () => {
          expect(contrastRatio(color(theme.color.ok), chip)).toBeGreaterThanOrEqual(3);
        });
      }
    }
    test("Copy in the menu, ink on the popup", () => {
      expect(contrastRatio(ink, color(theme.color.sheet))).toBeGreaterThanOrEqual(4.5);
    });
  });
}
