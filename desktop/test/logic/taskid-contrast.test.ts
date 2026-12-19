// A task's id pill (6% ink, 11% under the pointer) on every surface it stands on, in the four built-in themes: its text is 4.5:1.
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

// `ok` in the copied state, on the pill at rest (ink 6%) and under the pointer (ink 11%: the pointer is still
// over the pill just after the click). Some of these pairs are below 4.5:1 and are put to the owner as a
// question: no color and no limit is changed here. This list is what is known to fail; a pair that starts or
// stops failing (a theme's `ok`, `ink` or a surface changes) fails the test, so the question is looked at again.
const OPEN_QUESTION: readonly string[] = [
  "light: on sheet: ok on ink 11%",
  "light: on sheet under a hovered row: ok on ink 6%",
  "light: on sheet under a hovered row: ok on ink 11%",
  "light: on ground: ok on ink 6%",
  "light: on ground: ok on ink 11%",
  "light: on ground under a hovered row: ok on ink 6%",
  "light: on ground under a hovered row: ok on ink 11%",
  "light: on well: ok on ink 6%",
  "light: on well: ok on ink 11%",
  "light: on well under a hovered row: ok on ink 6%",
  "light: on well under a hovered row: ok on ink 11%",
  "light: on lift: ok on ink 11%",
  "dark: on lift: ok on ink 11%",
  "paper: on sheet under a hovered row: ok on ink 11%",
  "paper: on ground: ok on ink 6%",
  "paper: on ground: ok on ink 11%",
  "paper: on ground under a hovered row: ok on ink 6%",
  "paper: on ground under a hovered row: ok on ink 11%",
  "paper: on well: ok on ink 11%",
  "paper: on well under a hovered row: ok on ink 6%",
  "paper: on well under a hovered row: ok on ink 11%",
  "paper-dark: on lift: ok on ink 11%",
];

describe("ok in the copied state", () => {
  test("the pairs below 4.5:1 are exactly the ones put to the owner", () => {
    const below: string[] = [];
    for (const id of IDS) {
      const theme = themeOf(id);
      const ink = color(theme.color.ink);
      for (const [label, surface] of surfaces(id)) {
        for (const [alpha, name] of [[0.06, "6%"], [0.11, "11%"]] as const) {
          if (contrastRatio(color(theme.color.ok), tint(ink, alpha, surface)) < 4.5) below.push(`${label}: ok on ink ${name}`);
        }
      }
    }
    expect(below).toEqual([...OPEN_QUESTION]);
  });
});
