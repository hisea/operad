// The colors of a Mermaid picture, made from the theme in force, so a built-in
// and an imported theme go the same way. `nsh-mermaid` takes seven hex colors
// and custom CSS. It gives blocks (pie slices, gantt bars, journey boxes)
// colors of its own, derived from `accent`, and one text color for them all,
// which cannot be read on some. The CSS here gives the text on a pie slice and
// a gantt bar the theme's dark or light color, whichever reads. A journey's
// boxes keep the theme's text color instead, and a box it does not read on is
// drawn paler: see `blockText`.
//
// To know what a block is filled with, this file repeats how nsh-mermaid
// 0.8.0 derives it (src/theme/color.rs and src/theme/directive.rs there).
// The view test "the fills the text colors are chosen for are the package's
// own" fails when a newer package derives them differently.
import { contrastRatio, over, parseColor, type ResolvedTheme, type Rgba } from "./theme";

export interface DiagramColors {
  readonly bg: string;
  readonly fg: string;
  readonly line: string;
  readonly accent: string;
  readonly muted: string;
  readonly surface: string;
  readonly border: string;
}

export interface DiagramStyle {
  readonly colors: DiagramColors;
  readonly customCss: string;
}

/** The token a picture stands on. */
export type DiagramGround = "sheet" | "fill";

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
const TEXT_CONTRAST = 4.5;
/** How far above the minimum a color of the theme must be, for the last bit of the package's rounding. */
const MARGIN = 0.1;
/** The most labels one pie has: the package draws no slice under one hundredth of the whole. */
const PIE_SLICES = 100;
/** The block colors the package derives from the accent. */
const CATEGORIES = 12;

const byte = (part: number): number => Math.round(Math.min(1, Math.max(0, part)) * 255);
const hex = (color: Rgba): string => `#${[color.r, color.g, color.b].map((part) => byte(part).toString(16).padStart(2, "0")).join("")}`;

function colorOf(text: string): Rgba {
  const color = parseColor(text);
  if (color === undefined) throw new Error(`not a color: ${text}`);
  return color;
}

/** `top` mixed into `under` by `weight`, in whole bytes as the package does. */
function mix(top: Rgba, under: Rgba, weight: number): Rgba {
  const part = (front: number, back: number): number => Math.round(byte(front) * weight + byte(back) * (1 - weight)) / 255;
  return { r: part(top.r, under.r), g: part(top.g, under.g), b: part(top.b, under.b), a: 1 };
}

function isDark(color: Rgba): boolean {
  return 0.299 * byte(color.r) + 0.587 * byte(color.g) + 0.114 * byte(color.b) < 128;
}

function hsl(color: Rgba): { readonly hue: number; readonly saturation: number } {
  const max = Math.max(color.r, color.g, color.b);
  const min = Math.min(color.r, color.g, color.b);
  const delta = max - min;
  if (delta === 0) return { hue: 0, saturation: 0 };
  const saturation = (max + min) / 2 > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  const sixth = max === color.r ? (((color.g - color.b) / delta) % 6 + 6) % 6 : max === color.g ? (color.b - color.r) / delta + 2 : (color.r - color.g) / delta + 4;
  return { hue: 60 * sixth, saturation };
}

function fromHsl(hue: number, saturation: number, lightness: number): Rgba {
  const turn = (((hue % 360) + 360) % 360) / 360;
  const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const channel = (at: number): number => {
    const t = ((at % 1) + 1) % 1;
    const value = t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return byte(value) / 255;
  };
  return { r: channel(turn + 1 / 3), g: channel(turn), b: channel(turn - 1 / 3), a: 1 };
}

/** The package's block colors (`categorical_hexes`): hues spread from the accent's, a grey accent's from blue. */
export function blockColors(accent: string, bg: string): readonly Rgba[] {
  const seed = hsl(colorOf(accent));
  const grey = seed.saturation < 0.25;
  const hue = grey ? 210 : seed.hue;
  const saturation = grey ? 0.62 : Math.min(0.72, Math.max(0.5, seed.saturation));
  const base = isDark(colorOf(bg)) ? 0.62 : 0.44;
  return Array.from({ length: CATEGORIES }, (_, at) =>
    fromHsl(hue + (360 / CATEGORIES) * at, Math.min(0.78, saturation + (at % 3 === 0 ? 0.04 : 0)), base + (at % 2 === 0 ? 0.03 : -0.03)),
  );
}

/**
 * The text color on a block filled with `fill`: of the theme's two, the one
 * that reads better, if it reads at 4.5:1; else black or white, one of which
 * reads on any color.
 */
export function textOn(fill: Rgba, theme: readonly Rgba[]): string {
  const best = (colors: readonly Rgba[]): Rgba => colors.reduce((kept, next) => (contrastRatio(next, fill) > contrastRatio(kept, fill) ? next : kept));
  const own = best(theme);
  return hex(contrastRatio(own, fill) >= TEXT_CONTRAST + MARGIN ? own : best([BLACK, WHITE]));
}

// The package's own rules are `#merman .name` and come after these in the SVG. The renderer (usvg) applies rules from
// the least specific to the most, and of two `!important` ones the FIRST stays, unlike a browser. So:
// - to replace a rule of the package that is not `!important`, a selector here is more specific;
// - to replace one that is, the rule here is `!important` and no more specific than it (`#merman .name`), so that,
//   coming first, it is the one that stays. Among these rules too, an earlier one wins.
const rule = (selectors: readonly string[], color: string, important = false): string =>
  `${selectors.map((one) => `#merman ${one}`).join(",")}{fill:${color}${important ? "!important" : ""}}`;

/** What the package fills the blocks of a picture with. */
export function blockFills(colors: DiagramColors): {
  /** Pie slices and journey boxes, in turn. */
  readonly categories: readonly Rgba[];
  readonly active: Rgba;
  readonly done: Rgba;
  readonly critical: Rgba;
} {
  const bg = colorOf(colors.bg);
  const accent = colorOf(colors.accent);
  return { categories: blockColors(colors.accent, colors.bg), active: accent, done: mix(accent, bg, 0.55), critical: mix(colorOf("#e11d48"), bg, 0.8) };
}

/** `block`, or if `text` does not read on it, the most of it over `bg` that `text` does read on. */
function under(block: Rgba, bg: Rgba, text: Rgba): Rgba {
  for (let twentieths = 20; twentieths > 0; twentieths -= 1) {
    const fill = mix(block, bg, twentieths / 20);
    if (contrastRatio(text, fill) >= TEXT_CONTRAST + MARGIN) return fill;
  }
  return bg;
}

/** The text on pie slices, gantt bars and journey boxes, and a gantt task's label beside its bar. */
function blockText(colors: DiagramColors, own: readonly Rgba[]): string {
  const bg = colorOf(colors.bg);
  const fills = blockFills(colors);
  const block = (at: number): Rgba => fills.categories[at % fills.categories.length] ?? fills.active;
  const rules: string[] = [];
  // The nth slice's label is the nth `text.slice` in a row; a longer row is more specific.
  for (let at = 0; at < PIE_SLICES; at += 1) {
    const chain = Array.from({ length: at + 1 }, () => "text.slice").join("+");
    // A slice is drawn at 95% over the ground.
    rules.push(rule([chain], textOn(mix(block(at), bg, 0.95), own)));
  }
  // The label of a bar too narrow for it stands on the ground. First, so it stays whatever the task's state.
  rules.push(rule([".taskTextOutsideLeft", ".taskTextOutsideRight"], colors.fg, true));
  // A task's text is numbered by its section, from 0 to 3. A critical task that is active or done has both classes,
  // so the rules of those two come before the critical ones.
  const bars = (name: string): string[] => [0, 1, 2, 3].map((section) => `.${name}${section}`);
  rules.push(rule([...bars("activeText"), ...bars("activeCritText")], textOn(fills.active, own), true));
  rules.push(rule([...bars("doneText"), ...bars("doneCritText")], textOn(fills.done, own), true));
  rules.push(rule(bars("critText"), textOn(fills.critical, own), true));
  // A journey task's text is in a group after its box and one dot for each of its people, however many, so no selector
  // here can tell which box it is on. The package's color for it and for the section headings stays, the theme's `ink`,
  // and a box `ink` does not read on is drawn paler. The theme loader has checked that `ink` reads on the ground.
  const ink = colorOf(colors.fg);
  for (let at = 0; at < 8; at += 1) {
    rules.push(rule([`rect.section-type-${at}`, `rect.task-type-${at}`], hex(under(block(at), bg, ink))));
  }
  return rules.join("");
}

/** What a picture on `ground` is drawn with. A color with alpha is laid over the sheet first. */
export function diagramStyle(theme: ResolvedTheme, ground: DiagramGround = "sheet"): DiagramStyle {
  const sheet = over(colorOf(theme.color.sheet), WHITE);
  const solid = (text: string): Rgba => over(colorOf(text), sheet);
  const colors: DiagramColors = {
    bg: hex(ground === "sheet" ? sheet : solid(theme.color[ground])),
    fg: hex(solid(theme.color.ink)),
    line: hex(solid(theme.color.weak)),
    accent: hex(solid(theme.color.now)),
    muted: hex(solid(theme.color.mid)),
    surface: hex(solid(theme.color.fill)),
    border: hex(solid(theme.color.past)),
  };
  return { colors, customCss: blockText(colors, [solid(theme.color.ink), sheet]) };
}
