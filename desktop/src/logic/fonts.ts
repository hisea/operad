/**
 * The person's fonts and the interface scale (the Settings page's Fonts
 * section), kept in `desktop.json` as `fonts` and `scale`. Each of the three
 * parts of the interface (Interface, Reading, Code) has a family, a size and,
 * for Reading and Code, a weight. A part the person has not set follows the
 * theme; a part they set stays when the theme changes.
 *
 * What nsh cannot do shapes this module: it cannot list the families the
 * system has, so the picker offers the families the app ships and the
 * system's own generic ones (and a family written in the file by hand); it
 * has no whole-window scale in TypeScript, so the scale multiplies the sizes
 * the theme gives (`scaleTokens`) and the text size (`nsh`'s `setFontScale`).
 */

export const FONT_PARTS = ["interface", "reading", "code"] as const;
export type FontPart = (typeof FONT_PARTS)[number];

/** The weights offered, lightest first. */
export const WEIGHTS = [300, 400, 500, 600] as const;
export type FontWeight = (typeof WEIGHTS)[number];

/** What the person set for one part; a part with nothing set follows the theme. */
export interface PartChoice {
  readonly family?: string;
  readonly size?: number;
  readonly weight?: FontWeight;
}

export type FontChoice = Readonly<Partial<Record<FontPart, PartChoice>>>;

/** The lowest and highest size of each part, in points: no text is under 12. */
export const SIZE_LIMITS: Readonly<Record<FontPart, { readonly min: number; readonly max: number }>> = {
  interface: { min: 12, max: 16 },
  reading: { min: 13, max: 20 },
  code: { min: 12, max: 16 },
};

/** The size of the Interface and the Code part before the person chooses (the design's 13). */
export const BASE_SIZE = 13;

/** A size brought into its part's limits, whole; a value that is not a number is undefined. */
export function clampSize(part: FontPart, size: unknown): number | undefined {
  if (typeof size !== "number" || !Number.isFinite(size)) return undefined;
  const { min, max } = SIZE_LIMITS[part];
  return Math.min(Math.max(Math.round(size), min), max);
}

/** Whether a part has a weight to choose: Interface does not. */
export function hasWeight(part: FontPart): boolean {
  return part !== "interface";
}

/** The interface scales, in percent, as `desktop.json` keeps them. */
export const SCALES = [90, 100, 110, 125] as const;
export type Scale = (typeof SCALES)[number];

export function isScale(value: unknown): value is Scale {
  return typeof value === "number" && (SCALES as readonly number[]).includes(value);
}

/** The families the app ships (`app/fonts/`), then the system's own generic ones. */
export const SHIPPED_FAMILIES = ["Geist", "Newsreader", "JetBrains Mono"] as const;
export const SYSTEM_FAMILIES = ["system-ui", "sans-serif", "serif", "monospace"] as const;

const WEIGHTS_OF: Readonly<Record<string, readonly FontWeight[]>> = {
  // The faces in `app/fonts/`.
  Geist: [400, 500, 600],
  Newsreader: [400, 600],
  "JetBrains Mono": [400],
  // The system's own: its sans has all four; the others only the regular face.
  "system-ui": [300, 400, 500, 600],
  "sans-serif": [300, 400, 500, 600],
  serif: [400],
  monospace: [400],
};

/**
 * The weights `family` has, as far as the app knows: the shipped families by
 * their faces, the system's generic ones as above. A family written in the
 * file by hand is not known, and offers all four (the system draws the
 * nearest face it has).
 */
export function weightsOf(family: string): readonly FontWeight[] {
  return WEIGHTS_OF[family] ?? WEIGHTS;
}

/** The first family of a CSS list (`Geist, 'PingFang SC', sans-serif` is `Geist`), without its quotes. */
export function firstFamily(list: string): string {
  const first = list.split(",")[0]?.trim() ?? "";
  return first.replace(/^(["'])(.*)\1$/, "$2");
}

/** A family the app will put in a font list: a plain name, none of the characters that would end its quotes or the list. */
export function isFamilyName(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= 80 && !/["'`,;{}\\\u0000-\u001f]/u.test(value);
}

/** `family` as a font list over `fallback`: the family where the system has it, the theme's fonts for what it has not. */
export function familyList(family: string, fallback: string): string {
  const own = (SYSTEM_FAMILIES as readonly string[]).includes(family) ? family : `'${family}'`;
  return `${own}, ${fallback}`;
}

/** The families the picker of a part lists: the shipped ones, the system's, then the theme's own and the chosen one when they are none of those. */
export function familiesOffered(themeFamily: string, chosen: string | undefined): readonly string[] {
  const all: string[] = [...SHIPPED_FAMILIES, ...SYSTEM_FAMILIES];
  for (const extra of [themeFamily, chosen]) if (extra !== undefined && extra !== "" && !all.includes(extra)) all.push(extra);
  return all;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWeight(value: unknown): value is FontWeight {
  return typeof value === "number" && (WEIGHTS as readonly number[]).includes(value);
}

/**
 * The choice a `fonts` value of `desktop.json` holds. A field that is
 * missing, broken or unknown is left out (the theme's value is used); a size
 * out of range is brought into it.
 */
export function fontChoiceFrom(value: unknown): FontChoice {
  if (!isRecord(value)) return {};
  const out: Partial<Record<FontPart, PartChoice>> = {};
  for (const part of FONT_PARTS) {
    const raw = value[part];
    if (!isRecord(raw)) continue;
    const size = clampSize(part, raw.size);
    const family = isFamilyName(raw.family) ? raw.family.trim() : undefined;
    const weight = hasWeight(part) && isWeight(raw.weight) ? raw.weight : undefined;
    const one: PartChoice = {
      ...(family === undefined ? {} : { family }),
      ...(size === undefined ? {} : { size }),
      ...(weight === undefined ? {} : { weight }),
    };
    if (Object.keys(one).length > 0) out[part] = one;
  }
  return out;
}

/** Whether the person has set anything. */
export function hasFontChoice(choice: FontChoice): boolean {
  return FONT_PARTS.some((part) => choice[part] !== undefined);
}

function withPart(choice: FontChoice, part: FontPart, change: PartChoice): FontChoice {
  const next: PartChoice = { ...choice[part], ...change };
  const clean: PartChoice = {
    ...(next.family === undefined ? {} : { family: next.family }),
    ...(next.size === undefined ? {} : { size: next.size }),
    ...(next.weight === undefined ? {} : { weight: next.weight }),
  };
  const { [part]: _gone, ...others } = choice;
  return Object.keys(clean).length === 0 ? others : { ...others, [part]: clean };
}

/**
 * `family` chosen for `part`. The weight chosen stays as it is, whether the new family has it or not: what is
 * drawn is the family's nearest weight (`nearestWeight`), and the weight itself again on a family that has it.
 */
export function chooseFamily(choice: FontChoice, part: FontPart, family: string): FontChoice {
  return withPart(choice, part, { family });
}

/** The weight `family` has nearest to `chosen`: `chosen` itself when it has it; of two equally near, the heavier. */
export function nearestWeight(family: string, chosen: FontWeight): FontWeight {
  const has = weightsOf(family);
  let best: FontWeight = has[0] ?? chosen;
  for (const weight of has) {
    const gap = Math.abs(weight - chosen);
    const bestGap = Math.abs(best - chosen);
    if (gap < bestGap || (gap === bestGap && weight > best)) best = weight;
  }
  return best;
}

/** `size` chosen for `part`, brought into its limits. */
export function chooseSize(choice: FontChoice, part: FontPart, size: number): FontChoice {
  const clamped = clampSize(part, size);
  return clamped === undefined ? choice : withPart(choice, part, { size: clamped });
}

/** `weight` chosen for `part`; Interface has none. */
export function chooseWeight(choice: FontChoice, part: FontPart, weight: FontWeight): FontChoice {
  return hasWeight(part) ? withPart(choice, part, { weight }) : choice;
}

/**
 * The next size one step `direction` away, or undefined where that step leads out of the limits.
 * From a size already outside them (a theme's own) a step towards them goes to the nearest limit;
 * the one leading further away gives nothing.
 */
export function stepSize(part: FontPart, size: number, direction: -1 | 1): number | undefined {
  const { min, max } = SIZE_LIMITS[part];
  if (size > max) return direction === -1 ? max : undefined;
  if (size < min) return direction === 1 ? min : undefined;
  const next = size + direction;
  return next < min || next > max ? undefined : next;
}

/** What the theme gives the three parts: families as CSS lists and the reading sizes. */
export interface ThemeFonts {
  readonly font: { readonly sans: string; readonly read: string; readonly mono: string };
  readonly size: { readonly reading: number; readonly title: number; readonly question: number; readonly "reading-line": number };
}

/** The fonts in use: the person's choice over the theme's. */
export interface AppliedFonts {
  /** The font lists of the Interface, Reading and Code parts. */
  readonly sans: string;
  readonly read: string;
  readonly mono: string;
  /** The first family of each, as the picker names it. */
  readonly family: Readonly<Record<FontPart, string>>;
  /** The size of each part, in points before the interface scale. */
  readonly size: Readonly<Record<FontPart, number>>;
  /** The reading sizes: titles and questions grow with the chat text, by `readRatio`. */
  readonly readRatio: number;
  readonly title: number;
  readonly question: number;
  readonly readingLine: number;
  /** The weight drawn for a part the person chose one for: the weight chosen, or the nearest its family has. */
  readonly weight: Readonly<Partial<Record<"reading" | "code", FontWeight>>>;
  /** The weight the person chose, as the file keeps it. */
  readonly chosen: Readonly<Partial<Record<"reading" | "code", FontWeight>>>;
}

/** The theme's font lists and sizes, with each part the person set taken over them. */
export function applyFonts(theme: ThemeFonts, choice: FontChoice): AppliedFonts {
  const list = (part: FontPart, themeList: string): string => {
    const family = choice[part]?.family;
    return family === undefined ? themeList : familyList(family, themeList);
  };
  const familyOf = (part: FontPart, themeList: string): string => choice[part]?.family ?? firstFamily(themeList);
  const family = {
    interface: familyOf("interface", theme.font.sans),
    reading: familyOf("reading", theme.font.read),
    code: familyOf("code", theme.font.mono),
  };
  const reading = choice.reading?.size ?? theme.size.reading;
  const ratio = reading / theme.size.reading;
  const weight: { reading?: FontWeight; code?: FontWeight } = {};
  const chosenWeight: { reading?: FontWeight; code?: FontWeight } = {};
  for (const part of ["reading", "code"] as const) {
    const chosen = choice[part]?.weight;
    if (chosen === undefined) continue;
    chosenWeight[part] = chosen;
    weight[part] = nearestWeight(family[part], chosen);
  }
  return {
    sans: list("interface", theme.font.sans),
    read: list("reading", theme.font.read),
    mono: list("code", theme.font.mono),
    family,
    size: { interface: choice.interface?.size ?? BASE_SIZE, reading, code: choice.code?.size ?? BASE_SIZE },
    readRatio: ratio,
    title: round(theme.size.title * ratio),
    question: round(theme.size.question * ratio),
    readingLine: round(theme.size["reading-line"] * ratio),
    weight,
    chosen: chosenWeight,
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

const px = (value: number): string => `${round(value)}px`;

/** The Interface sizes the views name by their design size (`text-[13px]` is `fs-ui-13`), and the names of the three Tailwind sizes. */
const UI_SIZES: readonly (readonly [string, number])[] = [
  ["fs-ui-13", 13],
  ["fs-ui-14", 14],
  ["fs-ui-145", 14.5],
  ["fs-ui-15", 15],
  ["text-xs", 12],
  ["text-sm", 14],
  ["text-base", 16],
];

/** The nsh tokens the fonts in use set: the three font lists and every text size, each size in proportion to its part's size. */
export function fontTokens(applied: AppliedFonts): Record<string, string | number> {
  const out: Record<string, string | number> = {
    "font-sans": applied.sans,
    "font-read": applied.read,
    "font-mono": applied.mono,
    "size-reading": px(applied.size.reading),
    "size-title": px(applied.title),
    "size-question": px(applied.question),
    "size-reading-line": px(applied.readingLine),
    "fs-read-13": px(13 * applied.readRatio),
    "fs-code-12": px((12 * applied.size.code) / BASE_SIZE),
    "fs-code-13": px(applied.size.code),
  };
  for (const [name, design] of UI_SIZES) out[name] = px((design * applied.size.interface) / BASE_SIZE);
  return out;
}

/** The tokens the interface scale multiplies: controls, steps, rows, radii and spaces. The window's frame (title bar, sidebar, toolbar) and its columns keep their size. */
const SCALED = /^(size-(control|control-sm|control-input|table-row|step-w|step-h)|radius-\d+|radius|space-\d+|u)$/;

/** `tokens` with the sizes the scale multiplies multiplied by `scale` percent. */
export function scaleTokens(tokens: Record<string, string | number>, scale: Scale): Record<string, string | number> {
  if (scale === 100) return tokens;
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(tokens)) {
    const match = typeof value === "string" && SCALED.test(name) ? /^(-?\d+(?:\.\d+)?)px$/.exec(value) : null;
    out[name] = match?.[1] === undefined ? value : px((Number(match[1]) * scale) / 100);
  }
  return out;
}

/** The scale as the factor `setFontScale` takes. */
export function textScale(scale: Scale): number {
  return scale / 100;
}

/** The sample's two lines, as the board has them: a sentence in both scripts, and a command. */
export const SAMPLE_READING = "The server now refuses a revoked token at once. 手机显示了拒绝的提示。";
export const SAMPLE_CODE = "bash scripts/verify.sh";
