// The colors of a Mermaid picture, made from the theme in force, so a built-in
// and an imported theme go the same way. `nsh-mermaid` takes seven hex colors
// and custom CSS. It gives blocks (pie slices, journey boxes, gantt bars, the
// series of a chart) colors of its own, made from `accent` by turning its hue,
// and no option sets them. The CSS here replaces them with colors made from the
// theme's own `now`, `ok`, `warn`, `err` and `step`, and lighter and deeper
// steps of those:
//
// - a block that carries text (a pie slice, a journey box) is a tint the
//   theme's `ink` reads on, so one text color serves them all (in a theme too
//   dim for that, the text on them is black or white);
// - a mark that carries none (a chart's series, a journey's dots) is the
//   token itself and then its steps;
// - a gantt's critical bar is `err`, its active one `step`, its done one a
//   tint of `past`.
//
// Colors are kept only where they are far enough from each other (`apart`), so
// a theme whose colors are all alike is told apart by lightness: more steps of
// its one color, and greys between `ink` and the ground.
//
// A pie's slices and legend and a chart's series have no class that says which
// color is theirs, so the CSS selects them by the color the package drew them
// with. To know it, this file repeats how nsh-mermaid 0.9.0 derives it
// (`categorical_hexes` and `monochromatic_series_hexes` in src/theme/color.rs
// there). The view test "the fills the text colors are chosen for are the
// package's own" fails when a newer package derives them differently.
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

/** What the blocks and marks of a picture are filled with. */
export interface DiagramFills {
  /** Pie slices, their legend and journey boxes, in turn. */
  readonly blocks: readonly Rgba[];
  /** The text on every one of `blocks`: the theme's `ink`, save in a dim theme. */
  readonly blockText: string;
  /** The series of a chart and the dots of a journey's people, in turn. */
  readonly marks: readonly Rgba[];
  readonly active: Rgba;
  readonly done: Rgba;
  readonly critical: Rgba;
  /** The package's grey behind a note and a box around others. */
  readonly group: Rgba;
}

export interface DiagramStyle {
  readonly colors: DiagramColors;
  readonly fills: DiagramFills;
  readonly customCss: string;
}

/** The token a picture stands on. */
export type DiagramGround = "sheet" | "fill";

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
const TEXT_CONTRAST = 4.5;
/** How far above the minimum a color of the theme must be, for the last bit of the package's rounding. */
const MARGIN = 0.1;
/** The colors the package derives from the accent, for blocks and for a chart's series alike. */
export const CATEGORIES = 12;
/** How far apart (`apart`) two blocks, two marks and a block or a mark and its ground are at least. */
export const BLOCKS_APART = 0.04;
export const MARKS_APART = 0.07;
const BLOCK_OFF_GROUND = 0.035;
const MARK_OFF_GROUND = 0.2;
/** Under this many tints that `ink` reads on, the text on a block is not `ink`. */
const FEWEST_BLOCKS = 4;
/** Under this many marks of the theme's own colors, steps of black and white join them. */
const FEWEST_MARKS = 6;
/** How much of the ink the package mixes into the ground behind a note or a box around others. */
const GROUP_WEIGHT = 0.07;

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

/** A color in OKLab, where equal distances look about equally different. */
function lab(color: Rgba): readonly [number, number, number] {
  const linear = (part: number): number => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [linear(color.r), linear(color.g), linear(color.b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** How different two colors look: the distance between them in OKLab. */
export function apart(one: Rgba, two: Rgba): number {
  const [a, b] = [lab(one), lab(two)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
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

/** The colors the package itself gives pie slices and their legend (`categorical_hexes`). */
export function packageBlocks(colors: DiagramColors): readonly Rgba[] {
  const seed = hsl(colorOf(colors.accent));
  const grey = seed.saturation < 0.25;
  const hue = grey ? 210 : seed.hue;
  const saturation = grey ? 0.62 : Math.min(0.72, Math.max(0.5, seed.saturation));
  const base = isDark(colorOf(colors.bg)) ? 0.62 : 0.44;
  return Array.from({ length: CATEGORIES }, (_, at) =>
    fromHsl(hue + (360 / CATEGORIES) * at, Math.min(0.78, saturation + (at % 3 === 0 ? 0.04 : 0)), base + (at % 2 === 0 ? 0.03 : -0.03)),
  );
}

/** The colors the package itself gives the series of a chart (`monochromatic_series_hexes`): shades of the accent, a grey one's of a blue. */
export function packageSeries(colors: DiagramColors): readonly Rgba[] {
  const given = colorOf(colors.accent);
  const accent = hsl(given).saturation >= 0.25 ? given : colorOf("#3b82f6");
  const { hue, saturation } = hsl(accent);
  const chroma = Math.min(0.85, Math.max(0.55, saturation));
  const bg = colorOf(colors.bg);
  const darkGround = (Math.max(bg.r, bg.g, bg.b) + Math.min(bg.r, bg.g, bg.b)) / 2 < 0.5;
  return Array.from({ length: CATEGORIES }, (_, at) => {
    if (at === 0) return accent;
    const tier = Math.ceil(at / 2);
    const darker = darkGround ? at % 2 === 0 : at % 2 === 1;
    const lightness = darker ? Math.max(25, 48 - tier * 13) / 100 : Math.min(78, 55 + tier * 11) / 100;
    return fromHsl(hue + (darker ? -8 : 12) * tier, chroma, lightness);
  });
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

/** `block`, or if `text` does not read on it, the most of it over `bg` that `text` does read on. */
function under(block: Rgba, bg: Rgba, text: Rgba): Rgba {
  for (let twentieths = 20; twentieths > 0; twentieths -= 1) {
    const fill = mix(block, bg, twentieths / 20);
    if (contrastRatio(text, fill) >= TEXT_CONTRAST + MARGIN) return fill;
  }
  return bg;
}

/** The first `CATEGORIES` of `candidates` that stand off `bg` and apart from those already kept; `bg` if none does. */
function distinct(candidates: readonly Rgba[], bg: Rgba, off: number, between: number): readonly Rgba[] {
  const kept: Rgba[] = [];
  for (const one of candidates) {
    if (kept.length < CATEGORIES && apart(one, bg) >= off && kept.every((other) => apart(one, other) >= between)) kept.push(one);
  }
  return kept.length === 0 ? [bg] : kept;
}

/** The `at`th of `colors`; past the last they go round without the first, which a pie puts beside its last slice. */
export function inTurn(colors: readonly Rgba[], at: number): Rgba {
  const rest = colors.length - 1;
  return colors[at < colors.length || rest === 0 ? at % colors.length : 1 + ((at - colors.length) % rest)] ?? BLACK;
}

function fillsOf(theme: ResolvedTheme, solid: (text: string) => Rgba, bg: Rgba, ink: Rgba): DiagramFills {
  const { color } = theme;
  const hues = [color.now, color.ok, color.warn, color.err, color.step].map(solid);
  const greys = (weights: readonly number[]): readonly Rgba[] => weights.map((weight) => mix(ink, bg, weight));
  const tints = [...[0.6, 0.3, 0.85, 0.15, 0.45, 0.22, 0.38, 0.52, 0.08].flatMap((weight) => hues.map((hue) => mix(hue, bg, weight))), ...greys([0.4, 0.2, 0.55, 0.1, 0.3])];
  const apartOnes = (candidates: readonly Rgba[], text: Rgba): readonly Rgba[] =>
    distinct(
      candidates.map((one) => under(one, bg, text)),
      bg,
      BLOCK_OFF_GROUND,
      BLOCKS_APART,
    );
  // Where `ink` reads on so few tints that neighbours would share one (a dim theme), the text on a block is black or
  // white, whichever leaves more of them, which on a middle tone is not told by the ground being dark or light.
  let text = ink;
  let blocks = apartOnes(tints, ink);
  if (blocks.length < FEWEST_BLOCKS) {
    const [white, black] = [apartOnes(tints, WHITE), apartOnes(tints, BLACK)];
    const whiter = white.length === black.length ? isDark(bg) : white.length > black.length;
    [text, blocks] = whiter ? [WHITE, white] : [BLACK, black];
    // Where neither does (every color of the theme is near the ground's), lighter and darker steps of the ground join
    // in, so that no slice or box is left in the ground's own color.
    if (blocks.length < FEWEST_BLOCKS) {
      const steps = [0.1, 0.2, 0.3, 0.45, 0.6, 0.8, 1].flatMap((weight) => [mix(WHITE, bg, weight), mix(BLACK, bg, weight)]);
      blocks = apartOnes([...tints, ...steps], text);
    }
  }
  const marksOf = (candidates: readonly Rgba[]): readonly Rgba[] => distinct(candidates, bg, MARK_OFF_GROUND, MARKS_APART);
  const toned = [...hues, ...hues.map((hue) => mix(hue, bg, 0.6)), ...hues.map((hue) => mix(hue, ink, 0.55)), ...greys([0.7, 0.4, 0.55, 0.85, 1])];
  let marks = marksOf(toned);
  // Colors all to one side of the ground (white on a middle grey) are too few: steps to black and to white join, last.
  if (marks.length < FEWEST_MARKS) marks = marksOf([...toned, ...[0.2, 0.4, 0.6, 0.8, 1].flatMap((weight) => [mix(BLACK, bg, weight), mix(WHITE, bg, weight)])]);
  const critical = solid(color.err);
  const step = solid(color.step);
  return {
    blocks,
    blockText: hex(text),
    marks,
    // The bar of the work going on is told apart from the critical one, also where a theme's `step` is as red as its `err`.
    active: [step, ...marks].find((one) => apart(one, critical) >= MARKS_APART) ?? step,
    done: mix(solid(color.past), bg, 0.45),
    critical,
    group: mix(ink, bg, GROUP_WEIGHT),
  };
}

// The package's own rules are `#merman .name` and come after these in the SVG. The renderer (usvg) applies rules from
// the least specific to the most, and of two `!important` ones the FIRST stays, unlike a browser. So:
// - to replace a rule of the package that is not `!important`, a selector here is more specific;
// - to replace one that is, the rule here is `!important` and no more specific than it (`#merman .name`), so that,
//   coming first, it is the one that stays. Among these rules too, an earlier one wins.
// A color the package writes on an element itself (`fill="…"`) gives way to any rule; one in its `style` only to an
// `!important` one.
const rule = (selectors: readonly string[], body: string): string => `${selectors.map((one) => `#merman ${one}`).join(",")}{${body}}`;
const fill = (selectors: readonly string[], color: string, important = false): string => rule(selectors, `fill:${color}${important ? "!important" : ""}`);
/** A chart drawn by the package's own renderer has no id to select under. */
const attribute = (selectors: readonly string[], property: "fill" | "stroke", color: string): string => `${selectors.join(",")}{${property}:${color}}`;

const rgbText = (color: Rgba): string => `rgb(${byte(color.r)}, ${byte(color.g)}, ${byte(color.b)})`;

/** A pie's slices and legend, and the text on a slice. */
function pieRules(colors: DiagramColors, fills: DiagramFills): string {
  // The package leaves out a slice under one hundredth of the whole but not its color or its legend, so a slice is
  // told by the color it was drawn with, not by its place.
  const drawnAs = packageBlocks(colors);
  // Merman writes a legend swatch's `style` as `fill: …; stroke: …;`, but its resvg-safe pipeline, which every picture
  // goes through, writes it again without those spaces (`sanitize_style_attribute` in merman-render-core).
  const swatch = (drawn: Rgba): string => `rect[style="fill:${rgbText(drawn)};stroke:${rgbText(drawn)}"]`;
  const painted = (own: Rgba): string => `fill:${hex(own)}!important;stroke:${hex(own)}!important`;
  const slices = drawnAs.flatMap((drawn, at) => {
    const own = inTurn(fills.blocks, at);
    return [rule([`path.pieCircle[fill="${hex(drawn)}"]`], `fill:${hex(own)}`), rule([swatch(drawn)], painted(own))];
  });
  return [...slices, ...wrapRules(drawnAs, fills, swatch, painted), fill(["text.slice"], fills.blockText)].join("");
}

/**
 * The package draws slice 13, 25 and so on in the color of the first, beside the
 * 12th before it and, when it is the last, the first after it. Those get a color
 * of their own: each is drawn in the package's first color and is not the first.
 *
 * Two equal colors can still meet where left-out slices bring them together,
 * which no selector sees: the package's edge of 2px in the ground's color keeps
 * them two. And should all of the first twelve be left out, the 13th is the
 * first path, so it keeps the first color while its legend has the other one.
 */
function wrapRules(drawnAs: readonly Rgba[], fills: DiagramFills, swatch: (drawn: Rgba) => string, painted: (own: Rgba) => string): readonly string[] {
  const [first] = drawnAs;
  const beside = [CATEGORIES - 1, 0, 1].map((at) => hex(inTurn(fills.blocks, at)));
  const other = fills.blocks.find((block) => !beside.includes(hex(block)));
  if (first === undefined || other === undefined) return [];
  return [
    rule([`path.pieCircle+path.pieCircle[fill="${hex(first)}"]`], `fill:${hex(other)}`),
    // Less specific than the legend's rule above, with no `#merman`: of the two `!important` ones it comes first, so it stays.
    `g.legend+g.legend ${swatch(first)}{${painted(other)}}`,
  ];
}

/** A journey's boxes, the text on them and the dots of its people. */
function journeyRules(colors: DiagramColors, fills: DiagramFills): string {
  const boxes = Array.from({ length: 8 }, (_, at) => {
    const box = hex(inTurn(fills.blocks, at));
    return fill([`rect.section-type-${at}`, `rect.task-type-${at}`], box) + fill([`circle.actor-${at}`], hex(inTurn(fills.marks, at)));
  });
  // The package writes the theme's `ink` on a box's text, in its `style`.
  if (fills.blockText !== colors.fg) boxes.push(fill(["text.task", "text.journey-section"], fills.blockText, true));
  return boxes.join("");
}

/** A gantt's bars, the text on them, and a task's label beside its bar. */
function ganttRules(colors: DiagramColors, fills: DiagramFills, own: readonly Rgba[]): string {
  // A task's classes are numbered by its section, from 0 to 3.
  const numbered = (name: string): string[] => [0, 1, 2, 3].map((section) => `.${name}${section}`);
  const bars = (name: string): string[] => numbered(name).map((one) => `rect${one}`);
  const bar = (name: string, body: Rgba, edge: Rgba): string => rule(bars(name), `fill:${hex(body)};stroke:${hex(edge)}`);
  return [
    bar("active", fills.active, fills.active),
    bar("done", fills.done, mix(fills.done, colorOf(colors.fg), 0.7)),
    bar("crit", fills.critical, fills.critical),
    // A critical task that is going on or done keeps that bar, edged as critical.
    bar("activeCrit", fills.active, fills.critical),
    bar("doneCrit", fills.done, fills.critical),
    // The label of a bar too narrow for it stands on the ground. First, so it stays whatever the task's state.
    fill([".taskTextOutsideLeft", ".taskTextOutsideRight"], colors.fg, true),
    // A critical task that is active or done has both classes, so the rules of those two come before the critical ones.
    fill([...numbered("activeText"), ...numbered("activeCritText")], textOn(fills.active, own), true),
    fill([...numbered("doneText"), ...numbered("doneCritText")], textOn(fills.done, own), true),
    fill(numbered("critText"), textOn(fills.critical, own), true),
    // The package draws the dates at 80%, on which a `mid` that barely reads would not.
    rule([".grid g.tick"], "opacity:1"),
  ].join("");
}

/** The series of a chart: its bars (a paler fill in a stroke of the color), lines, dots and legend. */
function chartRules(colors: DiagramColors, fills: DiagramFills): string {
  const bg = colorOf(colors.bg);
  const seen = new Set<string>();
  return packageSeries(colors)
    .map((drawn, at) => {
      const was = hex(drawn);
      // Two shades of the package may be one color: the first rule for it stands.
      if (seen.has(was)) return "";
      seen.add(was);
      const own = inTurn(fills.marks, at);
      const bar = hex(mix(drawn, bg, 0.25));
      return [
        attribute([`path[stroke="${was}"]`, `line[stroke="${was}"]`, `rect[stroke="${was}"]`], "stroke", hex(own)),
        attribute([`circle[fill="${was}"]`], "fill", hex(own)),
        attribute([`path[fill="${bar}"]`, `rect[fill="${bar}"]`], "fill", hex(mix(own, bg, 0.25))),
      ].join("");
    })
    .join("");
}

/**
 * The rows of an entity, in turn the ground and the theme's `fill`: the package
 * fills them with greys of its own. The other path of a row is its outline,
 * which stays unfilled.
 */
function rowRules(colors: DiagramColors): string {
  return fill([`g.row-rect-odd path[stroke="none"]`], colors.bg) + fill([`g.row-rect-even path[stroke="none"]`], colors.surface);
}

/**
 * A note and a box around others stand on a grey the package makes, on which a
 * theme's `ink` or `mid` may not read: they then stand on the ground.
 */
function groupRules(colors: DiagramColors, fills: DiagramFills): string {
  const reads = [colors.fg, colors.muted].every((text) => contrastRatio(colorOf(text), fills.group) >= TEXT_CONTRAST + MARGIN);
  if (reads) return "";
  return fill(["rect.note", `g.statediagram-note path[stroke="none"]`, "g.cluster rect", ".statediagram-cluster rect.inner", "rect.section"], colors.bg, true);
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
  const fills = fillsOf(theme, solid, colorOf(colors.bg), colorOf(colors.fg));
  const own = [solid(theme.color.ink), sheet];
  const customCss = [pieRules(colors, fills), journeyRules(colors, fills), ganttRules(colors, fills, own), chartRules(colors, fills), rowRules(colors), groupRules(colors, fills)].join("");
  return { colors, fills, customCss };
}
