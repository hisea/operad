// A task's id pill (6% ink, 11% under the pointer) on every surface it stands on, in the four built-in themes: its text at rest (mid) and under the pointer (ink) is 4.5:1.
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

// What a pill stands on: the sheet (a toolbar, the Inbox sheet), the ground (the list beside the sheet), a
// well (the Tasks table's rows, a project's list), a selected row (lift), and a row's 3% ink hover over the
// first three (a selected row takes none).
function surfaces(id: (typeof IDS)[number]): readonly (readonly [string, Rgba])[] {
  const theme = themeOf(id);
  const ink = color(theme.color.ink);
  const all: (readonly [string, Rgba])[] = [];
  for (const name of ["sheet", "ground", "well", "lift"] as const) {
    const base = color(theme.color[name]);
    all.push([`${id}: on ${name}`, base]);
    if (name !== "lift") all.push([`${id}: on ${name} under a hovered row`, tint(ink, 0.03, base)]);
  }
  return all;
}

// `ok` in the copied state is not tested here: 22 of its pairs are below 4.5:1 (the lowest is 3.30:1, light
// on a hovered ground) and wait for the owner's decision on the colour of the copied text. No color and no
// limit is changed and the failures are not pinned as expected; the test is added with the decision.
describe("the pill's text is 4.5:1 on every surface it stands on", () => {
  for (const id of IDS) {
    const theme = themeOf(id);
    const ink = color(theme.color.ink);
    for (const [label, surface] of surfaces(id)) {
      test(`${label}: at rest, mid on ink 6%`, () => {
        expect(contrastRatio(color(theme.color.mid), tint(ink, 0.06, surface))).toBeGreaterThanOrEqual(4.5);
      });
      test(`${label}: under the pointer, ink on ink 11%`, () => {
        expect(contrastRatio(ink, tint(ink, 0.11, surface))).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});

