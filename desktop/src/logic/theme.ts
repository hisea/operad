/**
 * The app's themes: files in the W3C Design Tokens format (DTCG: `$value`,
 * `$type`, `$description`, aliases such as `{color.now}`), checked against
 * the contract in `desktop/theme.schema.json`. Four themes are built in
 * (`desktop/themes/`, from the design system); a person adds or overrides one
 * with `<id>.tokens` in the `themes` folder of the app's settings folder. A
 * file is read, checked, laid over the built-in theme it extends, its aliases
 * resolved, and every text-on-ground pair checked for contrast. A file that
 * fails any of these is refused with one line, and the built-in theme stays.
 * `desktop.json` chooses one theme for light and one for dark.
 */
import { applyFonts, fontTokens } from "./fonts";
import { cleanName } from "./untrusted";
import { THEME_REFUSAL_WORDS } from "./words";

/** The 33 semantic colors: the only color names components use and a theme may set. A standalone theme may leave out `menu`, which is then its `lift`. */
export const COLOR_TOKENS = [
  "ground",
  "sheet",
  "fill",
  "hov",
  "edge",
  "faint",
  "ink",
  "mid",
  "weak",
  "pri",
  "onpri",
  "now",
  "past",
  "step",
  "tint",
  "err",
  "onerr",
  "errbg",
  "warn",
  "ok",
  "lift",
  "well",
  "menu",
  "scrim",
  "addbg",
  "delbg",
  "syn-k",
  "syn-s",
  "syn-c",
  "syn-n",
  "tl-close",
  "tl-min",
  "tl-max",
] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];

export const FONT_TOKENS = ["sans", "read", "mono"] as const;
export type FontToken = (typeof FONT_TOKENS)[number];

export const SIZE_TOKENS = [
  "title",
  "question",
  "reading",
  "reading-line",
  "control",
  "control-sm",
  "control-input",
  "toolbar",
  "sidebar",
  "sidebar-icon",
  "list-column",
  "chat-column",
  "table-row",
  "step-w",
  "step-h",
] as const;
export const RADIUS_TOKENS = ["2", "6", "8", "10", "12", "14", "16", "20", "pill"] as const;
export const SPACE_TOKENS = ["2", "4", "6", "8", "10", "14", "16", "26", "32"] as const;
export const OPACITY_TOKENS = ["disabled"] as const;
/** The surfaces of the raised look: a raised thing, the well it sits in and the ground of menus, popovers and dialogs. */
export const SURFACE_TOKENS = ["lift", "well", "menu"] as const;
/** The shadows of the raised look: a control's, the primary button's highlight, the shadow of the message field and the question card, the pop shadow of menus, popovers and dialogs, and the card's (cards and raised blocks that hold other things). */
export const SHADOW_TOKENS = ["lift", "pri", "soft", "pop", "card"] as const;

/** Tokens a theme file may leave out: `menu` is then its `lift` surface and `card` its `lift` shadow (older theme files have neither). */
export const OPTIONAL_TOKENS: readonly string[] = ["color.menu", "surface.menu", "shadow.card"];

/** Tokens an earlier version of the app had, which a person's theme file may still name: they are ignored, not refused. */
export const RETIRED_TOKENS: readonly string[] = ["size.text-column"];

/** The groups of a theme file, each with its DTCG type and its token names. */
export const GROUPS = {
  color: { type: "color", names: COLOR_TOKENS },
  font: { type: "fontFamily", names: FONT_TOKENS },
  size: { type: "dimension", names: SIZE_TOKENS },
  radius: { type: "dimension", names: RADIUS_TOKENS },
  space: { type: "dimension", names: SPACE_TOKENS },
  opacity: { type: "number", names: OPACITY_TOKENS },
  surface: { type: "color", names: SURFACE_TOKENS },
  shadow: { type: "shadow", names: SHADOW_TOKENS },
} as const;
export type Group = keyof typeof GROUPS;
const GROUP_NAMES = Object.keys(GROUPS) as Group[];

export const BUILT_IN_IDS = ["light", "dark", "paper", "paper-dark"] as const;
export type BuiltInId = (typeof BUILT_IN_IDS)[number];

/** The key of the app's own `$extensions`. */
export const EXTENSION = "io.operad.desktop";

/** A theme file's name in the settings folder: `<id>.tokens` (old theme files there end in `.json`). */
export const THEME_FILE_SUFFIX = ".tokens";
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

const NUM = "[0-9]*\\.?[0-9]+";
const HEX = "#([0-9A-Fa-f]{3}|[0-9A-Fa-f]{4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})";
const OKLCH = `oklch\\(\\s*${NUM}%?\\s+${NUM}%?\\s+${NUM}(deg)?\\s*(/\\s*${NUM}%?\\s*)?\\)`;
const ALIAS = "\\{[a-z][a-z0-9-]*(\\.[a-z0-9][a-z0-9-]*)+\\}";
/** A color value as the schema's `$defs.color.pattern` writes it. */
export const COLOR_PATTERN = `^(${HEX}|${OKLCH}|${ALIAS})$`;
const COLOR_RE = new RegExp(COLOR_PATTERN);
const ALIAS_RE = new RegExp(`^${ALIAS}$`);
const LAYER = `(inset\\s+)?-?${NUM}(px)?\\s+-?${NUM}(px)?(\\s+${NUM}(px)?){0,2}\\s+(${HEX}|rgba?\\(\\s*[0-9.%]+(\\s*,\\s*[0-9.%]+){2,3}\\s*\\))`;
/** A shadow value as the schema's `$defs.shadow.pattern` writes it: one or more layers of `[inset] x y [blur [spread]] color`, or an alias. */
export const SHADOW_PATTERN = `^(${ALIAS}|${LAYER}(\\s*,\\s*${LAYER})*)$`;
const SHADOW_RE = new RegExp(SHADOW_PATTERN);
const PX_RE = new RegExp(`^(${NUM})px$`);

/** A theme with every token resolved: colors as CSS colors, sizes in points. */
export interface ResolvedTheme {
  readonly id: string;
  readonly name: string;
  readonly base?: BuiltInId;
  readonly color: Readonly<Record<ColorToken, string>>;
  readonly font: Readonly<Record<FontToken, string>>;
  readonly size: Readonly<Record<(typeof SIZE_TOKENS)[number], number>>;
  readonly radius: Readonly<Record<(typeof RADIUS_TOKENS)[number], number>>;
  readonly space: Readonly<Record<(typeof SPACE_TOKENS)[number], number>>;
  readonly opacity: Readonly<Record<(typeof OPACITY_TOKENS)[number], number>>;
  readonly surface: Readonly<Record<(typeof SURFACE_TOKENS)[number], string>>;
  /** CSS `box-shadow` text: layers separated by commas, `inset` first in a layer that has it. */
  readonly shadow: Readonly<Record<(typeof SHADOW_TOKENS)[number], string>>;
}

/** A theme file read and checked, before it is laid over its base: `group.name` → raw `$value`. */
export interface ThemeFile {
  readonly id: string;
  readonly name?: string;
  readonly extends?: BuiltInId;
  readonly values: ReadonlyMap<string, unknown>;
}

export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refuse<T>(reason: string): Checked<T> {
  return { ok: false, reason };
}

function isBuiltIn(id: string): id is BuiltInId {
  return (BUILT_IN_IDS as readonly string[]).includes(id);
}

/** Whether `value` is a valid `$value` for a token of `group`. */
function validValue(group: Group, value: unknown): boolean {
  if (typeof value === "string" && ALIAS_RE.test(value)) return true;
  if (group === "color" || group === "surface") return typeof value === "string" && COLOR_RE.test(value) && parseColor(value) !== undefined;
  if (group === "shadow") return typeof value === "string" && SHADOW_RE.test(value);
  if (group === "font") {
    if (typeof value === "string") return value.trim() !== "";
    return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string" && item.trim() !== "");
  }
  if (group === "opacity") return typeof value === "number" && value >= 0 && value <= 1;
  return dimensionOf(value) !== undefined;
}

function dimensionOf(value: unknown): number | undefined {
  if (typeof value === "string") {
    const match = PX_RE.exec(value);
    return match?.[1] === undefined ? undefined : Number(match[1]);
  }
  if (!isRecord(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 2 || value.unit !== "px" || typeof value.value !== "number" || value.value < 0) return undefined;
  return value.value;
}

function shown(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/**
 * Reads a theme file's text as the schema says: only the contract's groups
 * and names, each token an object with a valid `$value`, each group's
 * `$type` its own. `id` is the file's name without `.tokens`.
 */
export function parseThemeFile(id: string, text: string): Checked<ThemeFile> {
  if (!ID_PATTERN.test(id)) return refuse(THEME_REFUSAL_WORDS.nameNotLowercase(shown(id)));
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return refuse(THEME_REFUSAL_WORDS.notJson);
  }
  if (!isRecord(data)) return refuse(THEME_REFUSAL_WORDS.notObject);
  let name: string | undefined;
  let base: BuiltInId | undefined;
  const values = new Map<string, unknown>();
  for (const [key, entry] of Object.entries(data)) {
    if (key === "$schema" || key === "$description") {
      if (typeof entry !== "string") return refuse(THEME_REFUSAL_WORDS.notString(key));
      continue;
    }
    if (key === "$extensions") {
      if (!isRecord(entry)) return refuse(THEME_REFUSAL_WORDS.extensionsNotObject);
      const own = entry[EXTENSION];
      if (own === undefined) continue;
      if (!isRecord(own)) return refuse(THEME_REFUSAL_WORDS.ownExtensionsNotObject(EXTENSION));
      for (const [field, value] of Object.entries(own)) {
        if (field === "name" && typeof value === "string" && value.trim() !== "") name = value;
        else if (field === "extends" && typeof value === "string" && isBuiltIn(value)) base = value;
        else if (field === "extends") return refuse(THEME_REFUSAL_WORDS.extendsNotBuiltIn(shown(value), BUILT_IN_IDS.join(", ")));
        else return refuse(THEME_REFUSAL_WORDS.notAllowed(`$extensions.${EXTENSION}.${field}`));
      }
      continue;
    }
    if (!(GROUP_NAMES as readonly string[]).includes(key)) return refuse(THEME_REFUSAL_WORDS.notGroup(key));
    const group = key as Group;
    if (!isRecord(entry)) return refuse(THEME_REFUSAL_WORDS.notObjectAt(group));
    const spec = GROUPS[group];
    for (const [tokenName, token] of Object.entries(entry)) {
      if (tokenName === "$type") {
        if (token !== spec.type) return refuse(THEME_REFUSAL_WORDS.typeNot(group, spec.type));
        continue;
      }
      if (tokenName === "$description" || tokenName === "$extensions") continue;
      const path = `${group}.${tokenName}`;
      // A token an earlier version of the app had: a file that still names it loads with it ignored.
      if (RETIRED_TOKENS.includes(path)) continue;
      if (!(spec.names as readonly string[]).includes(tokenName)) return refuse(THEME_REFUSAL_WORDS.notToken(path));
      if (!isRecord(token) || !("$value" in token)) return refuse(THEME_REFUSAL_WORDS.noValueMarker(path));
      for (const field of Object.keys(token)) {
        if (!["$value", "$type", "$description", "$extensions"].includes(field)) return refuse(THEME_REFUSAL_WORDS.notAllowed(`${path}.${field}`));
      }
      if (token.$type !== undefined && token.$type !== spec.type) return refuse(THEME_REFUSAL_WORDS.typeNot(path, spec.type));
      const value = token.$value;
      if (!validValue(group, value)) {
        return refuse(THEME_REFUSAL_WORDS.invalidValue(path, shown(value), spec.type));
      }
      values.set(path, value);
    }
  }
  if (base === undefined && isBuiltIn(id)) base = id;
  return {
    ok: true,
    value: { id, values, ...(name === undefined ? {} : { name }), ...(base === undefined ? {} : { extends: base }) },
  };
}

function allPaths(): string[] {
  return GROUP_NAMES.flatMap((group) => GROUPS[group].names.map((name) => `${group}.${name}`));
}

/** Follows aliases (`{color.now}`) to a value, refusing a missing target or a loop. */
function resolveValue(path: string, values: ReadonlyMap<string, unknown>, seen: readonly string[] = []): Checked<unknown> {
  const value = values.get(path);
  if (value === undefined) return refuse(THEME_REFUSAL_WORDS.noValue(path));
  if (typeof value !== "string" || !ALIAS_RE.test(value)) return { ok: true, value };
  const target = value.slice(1, -1);
  if (seen.includes(target) || target === path) return refuse(THEME_REFUSAL_WORDS.loop([...seen, path, target].join(" → ")));
  if (!values.has(target)) return refuse(THEME_REFUSAL_WORDS.namesNoToken(path, value));
  if (target.split(".")[0] !== path.split(".")[0]) return refuse(THEME_REFUSAL_WORDS.otherGroup(path, value));
  return resolveValue(target, values, [...seen, path]);
}

function fontOf(value: unknown): string {
  const list = typeof value === "string" ? [value] : (value as readonly string[]);
  return list.map((family) => (/^[A-Za-z0-9-]+$/.test(family) ? family : `'${family}'`)).join(", ");
}

/**
 * Lays `file` over its base (the built-in theme it extends) and resolves every
 * token. A file that extends nothing must give every token.
 */
export function resolveTheme(file: ThemeFile, builtIns: ReadonlyMap<string, ThemeFile>): Checked<ResolvedTheme> {
  const base = file.extends === undefined ? undefined : builtIns.get(file.extends);
  const values = new Map<string, unknown>([...(base?.values ?? []), ...file.values]);
  const out: Record<string, Record<string, unknown>> = {};
  for (const path of allPaths()) {
    if (!values.has(path) && OPTIONAL_TOKENS.includes(path)) continue;
    if (!values.has(path)) return refuse(THEME_REFUSAL_WORDS.missing(path));
    const resolved = resolveValue(path, values);
    if (!resolved.ok) return resolved;
    const [group = "", name = ""] = path.split(".");
    const value = resolved.value;
    (out[group] ??= {})[name] = group === "color" || group === "surface" || group === "shadow" ? value : group === "font" ? fontOf(value) : group === "opacity" ? value : dimensionOf(value);
  }
  if (out.color !== undefined && out.surface !== undefined) {
    if (file.values.has("color.lift")) out.surface.lift = out.color.lift;
    if (file.values.has("color.well")) out.surface.well = out.color.well;
    if (file.values.has("color.menu")) out.surface.menu = out.color.menu ?? "";
    out.color.menu ??= out.color.lift ?? "";
    out.surface.menu ??= out.surface.lift ?? "";
  }
  if (out.shadow !== undefined) out.shadow.card ??= out.shadow.lift ?? "";
  const baseId = file.extends ?? (isBuiltIn(file.id) ? file.id : undefined);
  const theme = {
    id: file.id,
    // A name from a file is shown, so it is cleaned and capped; a built-in theme's own name is plain.
    name: file.name === undefined ? (base?.name ?? file.id) : cleanName(file.name) || file.id,
    ...(baseId === undefined ? {} : { base: baseId }),
    ...out,
  } as unknown as ResolvedTheme;
  const failing = contrastFailure(theme);
  if (failing !== undefined) return refuse(failing);
  return { ok: true, value: theme };
}

// --- Colors and contrast ----------------------------------------------------

/** A color as sRGB channels 0..1 and alpha 0..1. */
export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function amount(text: string, percentOf: number): number {
  return text.endsWith("%") ? (Number(text.slice(0, -1)) / 100) * percentOf : Number(text);
}

/** Reads a hex or `oklch()` color; undefined for anything else. */
export function parseColor(text: string): Rgba | undefined {
  const value = text.trim();
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (!/^[0-9A-Fa-f]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return undefined;
    if (hex.length <= 4) hex = [...hex].map((digit) => digit + digit).join("");
    const byte = (index: number): number => parseInt(hex.slice(index, index + 2), 16) / 255;
    return { r: byte(0), g: byte(2), b: byte(4), a: hex.length === 8 ? byte(6) : 1 };
  }
  const match = /^oklch\(\s*(\S+)\s+(\S+)\s+([0-9.]+)(?:deg)?\s*(?:\/\s*(\S+)\s*)?\)$/.exec(value);
  if (match === null) return undefined;
  const [, lText = "", cText = "", hText = "", aText] = match;
  const l = amount(lText, 1);
  const c = amount(cText, 0.4);
  const h = (Number(hText) * Math.PI) / 180;
  const alpha = aText === undefined ? 1 : amount(aText, 1);
  if (![l, c, h, alpha].every(Number.isFinite)) return undefined;
  // OKLCH → OKLab → linear sRGB (Björn Ottosson's matrices), clamped to the sRGB gamut.
  const A = c * Math.cos(h);
  const B = c * Math.sin(h);
  const l3 = (l + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m3 = (l - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s3 = (l - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const linear = [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
  const [r = 0, g = 0, b = 0] = linear.map((channel) => {
    const clamped = Math.min(1, Math.max(0, channel));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
  });
  return { r, g, b, a: Math.min(1, Math.max(0, alpha)) };
}

/** `top` drawn over the opaque `under`. */
export function over(top: Rgba, under: Rgba): Rgba {
  const mix = (front: number, back: number): number => front * top.a + back * (1 - top.a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 };
}

/** WCAG 2.x relative luminance of an opaque color. */
export function luminance(color: Rgba): number {
  const lin = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(color.r) + 0.7152 * lin(color.g) + 0.0722 * lin(color.b);
}

/** The WCAG 2.x contrast ratio of two opaque colors, from 1 to 21. */
export function contrastRatio(one: Rgba, two: Rgba): number {
  const [light, dark] = [luminance(one), luminance(two)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** A color token on a ground token, and the least contrast the design asks of it. */
export interface ContrastPair {
  readonly text: ColorToken;
  readonly on: ColorToken;
  readonly min: number;
}

const TEXT = 4.5;
const MARK = 3;

/**
 * Every pair the design system's token usages name (system/README.md,
 * tokens.json): the text tokens each ground hosts at 4.5:1, and `step` and
 * the focus ring (`now`) at 3:1 on `ground` and `sheet`.
 */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  ...(["ink", "mid", "weak", "now", "err", "warn"] as const).map((text) => ({ text, on: "ground" as const, min: TEXT })),
  ...(["ink", "mid", "weak", "now", "err", "ok", "warn"] as const).map((text) => ({ text, on: "sheet" as const, min: TEXT })),
  ...(["ink", "mid", "weak", "now", "err", "ok", "syn-k", "syn-s", "syn-c", "syn-n"] as const).map((text) => ({
    text,
    on: "fill" as const,
    min: TEXT,
  })),
  ...(["ink", "mid", "weak"] as const).map((text) => ({ text, on: "hov" as const, min: TEXT })),
  ...(["ink", "mid", "now"] as const).map((text) => ({ text, on: "tint" as const, min: TEXT })),
  ...(["ink", "mid", "weak", "err", "ok"] as const).map((text) => ({ text, on: "lift" as const, min: TEXT })),
  ...(["ink", "mid", "weak", "err", "ok"] as const).map((text) => ({ text, on: "menu" as const, min: TEXT })),
  ...(["ink", "mid", "weak"] as const).map((text) => ({ text, on: "well" as const, min: TEXT })),
  { text: "ink", on: "errbg", min: TEXT },
  { text: "ink", on: "addbg", min: TEXT },
  { text: "ink", on: "delbg", min: TEXT },
  { text: "onpri", on: "pri", min: TEXT },
  { text: "onerr", on: "err", min: TEXT },
  { text: "step", on: "ground", min: MARK },
  { text: "step", on: "sheet", min: MARK },
  // `past` on `hov` is left out: the owner accepted light `past` on `hov` (2.89:1) on 2026-12-19.
  { text: "past", on: "ground", min: MARK },
  { text: "past", on: "sheet", min: MARK },
  { text: "past", on: "fill", min: MARK },
  { text: "past", on: "lift", min: MARK },
  { text: "past", on: "well", min: MARK },
];

/** The ratio of one pair in `theme`; a translucent ground is drawn over `sheet`, a translucent text over its ground. */
export function pairRatio(theme: ResolvedTheme, pair: ContrastPair): number {
  const sheet = parseColor(theme.color.sheet) ?? { r: 1, g: 1, b: 1, a: 1 };
  const opaqueSheet = over(sheet, { r: 1, g: 1, b: 1, a: 1 });
  const ground = over(parseColor(theme.color[pair.on]) ?? opaqueSheet, opaqueSheet);
  const text = over(parseColor(theme.color[pair.text]) ?? ground, ground);
  return contrastRatio(text, ground);
}

/** The first pair of `theme` below its minimum, as one line; undefined when all pass. */
export function contrastFailure(theme: ResolvedTheme): string | undefined {
  for (const pair of CONTRAST_PAIRS) {
    const ratio = pairRatio(theme, pair);
    if (ratio < pair.min) return THEME_REFUSAL_WORDS.contrast(pair.text, pair.on, (Math.floor(ratio * 100) / 100).toFixed(2), pair.min);
  }
  return undefined;
}

// --- Loading and choosing ---------------------------------------------------

/** What the app read: the themes it may use by id, and one line for each file it refused. */
export interface ThemeSet {
  readonly themes: ReadonlyMap<string, ResolvedTheme>;
  readonly refused: readonly string[];
}

/** Reads the built-in theme files (their text as JSON values); a broken one is a bug, so it throws. */
export function builtInFiles(files: Readonly<Record<BuiltInId, unknown>>): Map<string, ThemeFile> {
  const out = new Map<string, ThemeFile>();
  for (const id of BUILT_IN_IDS) {
    const file = parseThemeFile(id, JSON.stringify(files[id]));
    if (!file.ok) throw new Error(`built-in theme ${id}: ${file.reason}`);
    // A built-in theme stands alone: it extends nothing.
    const { extends: _ignored, ...own } = file.value;
    out.set(id, own);
  }
  return out;
}

/**
 * The built-in themes, then the person's files (`name` → text) over them. A
 * file that fails is refused with `<name>: <reason>`, and the built-in theme
 * of the same id, if any, stays.
 */
export function loadThemes(
  builtIns: ReadonlyMap<string, ThemeFile>,
  files: ReadonlyMap<string, string>,
  /** Files that were not read (too large, unreadable), by name, each with its reason: refused like the others. */
  skipped: ReadonlyMap<string, string> = new Map(),
): ThemeSet {
  const themes = new Map<string, ResolvedTheme>();
  const refused: string[] = [];
  for (const file of builtIns.values()) {
    const theme = resolveTheme(file, builtIns);
    if (!theme.ok) throw new Error(`built-in theme ${file.id}: ${theme.reason}`);
    themes.set(file.id, theme.value);
  }
  for (const [name, text] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    if (!name.endsWith(THEME_FILE_SUFFIX)) continue;
    const file = parseThemeFile(name.slice(0, -THEME_FILE_SUFFIX.length), text);
    const theme = file.ok ? resolveTheme(file.value, builtIns) : file;
    if (theme.ok) themes.set(theme.value.id, theme.value);
    else refused.push(`${name}: ${theme.reason}`);
  }
  for (const [name, reason] of [...skipped].sort(([a], [b]) => a.localeCompare(b))) refused.push(`${name}: ${reason}`);
  return { themes, refused };
}

/** The themes `desktop.json` chooses for light and for dark (`"theme": { "light": "paper", "dark": "paper-dark" }`). */
export interface ThemeChoice {
  readonly light: string;
  readonly dark: string;
}

/** The theme ids in `desktop.json`'s text; light and dark when it names none. */
export function themeChoiceOf(text: string | undefined): ThemeChoice {
  let theme: unknown;
  try {
    theme = text === undefined ? undefined : (JSON.parse(text) as Record<string, unknown>).theme;
  } catch {
    theme = undefined;
  }
  const pick = (scheme: "light" | "dark"): string => {
    const id = isRecord(theme) ? theme[scheme] : undefined;
    return typeof id === "string" && id !== "" ? id : scheme;
  };
  return { light: pick("light"), dark: pick("dark") };
}

/**
 * The theme for the system's appearance: the one chosen for it, or the
 * built-in light or dark theme when that one is missing or was refused (then
 * with the reason).
 */
export function themeFor(scheme: "light" | "dark", choice: ThemeChoice, set: ThemeSet): { readonly theme: ResolvedTheme; readonly problem?: string } {
  const id = choice[scheme];
  const chosen = set.themes.get(id);
  if (chosen !== undefined) return { theme: chosen };
  const fallback = set.themes.get(scheme);
  if (fallback === undefined) throw new Error(`no built-in ${scheme} theme`);
  const refusal = set.refused.find((line) => line.startsWith(`${id}${THEME_FILE_SUFFIX}:`));
  return { theme: fallback, problem: refusal ?? THEME_REFUSAL_WORDS.noSuchTheme(id, THEME_FILE_SUFFIX) };
}

// --- Native Shell ---------------------------------------------------------

/** shadcn/ui's tokens, which nsh's own components read, from the theme's colors. */
const SHADCN: Readonly<Record<string, ColorToken>> = {
  background: "ground",
  foreground: "ink",
  card: "sheet",
  "card-foreground": "ink",
  popover: "sheet",
  "popover-foreground": "ink",
  primary: "pri",
  "primary-foreground": "onpri",
  secondary: "fill",
  "secondary-foreground": "ink",
  muted: "fill",
  "muted-foreground": "weak",
  accent: "hov",
  "accent-foreground": "ink",
  destructive: "err",
  border: "edge",
  input: "fill",
  ring: "now",
  "chart-1": "now",
  "chart-2": "ok",
  "chart-3": "warn",
  "chart-4": "err",
  "chart-5": "step",
  sidebar: "ground",
  "sidebar-foreground": "weak",
  "sidebar-primary": "pri",
  "sidebar-primary-foreground": "onpri",
  "sidebar-accent": "hov",
  "sidebar-accent-foreground": "ink",
  "sidebar-border": "edge",
  "sidebar-ring": "now",
};

/**
 * The theme as nsh's `cssVars` section: each color by its own name, shadcn's
 * names over them, the fonts as `font-sans`, `font-mono` and `font-read`, and
 * the sizes as `<group>-<name>` lengths (`size-title`, `radius-8`, `space-16`).
 */
export function nshTokens(theme: ResolvedTheme): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const name of COLOR_TOKENS) out[name] = hexOf(theme.color[name]);
  for (const [name, token] of Object.entries(SHADCN)) out[name] = hexOf(theme.color[token]);
  for (const name of FONT_TOKENS) out[`font-${name}`] = theme.font[name];
  for (const name of SIZE_TOKENS) out[`size-${name}`] = `${theme.size[name]}px`;
  for (const name of RADIUS_TOKENS) out[`radius-${name}`] = `${theme.radius[name]}px`;
  for (const name of SPACE_TOKENS) out[`space-${name}`] = `${theme.space[name]}px`;
  out["opacity-disabled"] = theme.opacity.disabled;
  for (const name of SURFACE_TOKENS) out[name] = hexOf(theme.surface[name]);
  for (const name of SHADOW_TOKENS) out[`shadow-${name}`] = theme.shadow[name];
  out.radius = `${theme.radius["8"]}px`;
  // The text sizes the views name (`text-(length:--fs-ui-13)`, `text-sm`), as the theme's own fonts give them.
  Object.assign(out, fontTokens(applyFonts(theme, {})));
  // One pixel, which the interface scale multiplies: the views write their gaps and paddings as `calc(var(--u)*N)`.
  out.u = "1px";
  return out;
}

/** A color as `#rrggbbaa`, which every nsh platform reads (an `oklch()` too). */
export function hexOf(color: string): string {
  const rgba = parseColor(color);
  if (rgba === undefined) return color;
  const byte = (channel: number): string => Math.round(channel * 255).toString(16).padStart(2, "0");
  return `#${byte(rgba.r)}${byte(rgba.g)}${byte(rgba.b)}${byte(rgba.a)}`;
}

/** The 16 ANSI colors of each built-in theme (system/README.md, Terminal): 8 normal then 8 bright, each >= 4.5:1 on sheet. */
export const TERMINAL_ANSI: Readonly<Record<BuiltInId, readonly string[]>> = {
  light: [
    "#1A1A1E", "#C3242C", "#1D7A4B", "#8A5A00", "#35569E", "#8A3FA0", "#0F7285", "#65656F",
    "#65656F", "#B01E26", "#176B40", "#7A4F00", "#2B4A8F", "#7A338F", "#0B6374", "#4D4D56",
  ],
  dark: [
    "#92929D", "#F58086", "#62C795", "#EDB04F", "#8FAEF0", "#CF9AE0", "#6CC5D6", "#BEBEC7",
    "#92929D", "#FF9CA1", "#84DBAE", "#F7C778", "#AFC6F7", "#DDB4EA", "#92D8E5", "#EDEDF0",
  ],
  paper: [
    "#2B2722", "#A33A2A", "#3F6B45", "#805212", "#3F5F8A", "#80497A", "#2F6B6B", "#6A5F51",
    "#6A5F51", "#8F3022", "#345C3A", "#70470E", "#345279", "#703E6B", "#275D5D", "#54493E",
  ],
  "paper-dark": [
    "#A89A88", "#E88A78", "#8FBF98", "#E3B34F", "#9DB4D6", "#D0A0C6", "#8CC0BC", "#C8BAA6",
    "#A89A88", "#F2A595", "#A9D2B1", "#EFC978", "#B7C9E4", "#DFB9D6", "#A8D3CF", "#E8E0D4",
  ],
};

/** The terminal's colors (nsh's `TerminalPalette`): sheet, ink, and the theme's 16 ANSI colors. */
export function terminalPalette(theme: ResolvedTheme): { readonly foreground: string; readonly background: string; readonly ansi: string[] } {
  const sheet = parseColor(theme.color.sheet);
  const fallback: BuiltInId = sheet !== undefined && luminance(sheet) < 0.2 ? "dark" : "light";
  const key: BuiltInId = theme.base ?? (isBuiltIn(theme.id) ? theme.id : fallback);
  return {
    foreground: hexOf(theme.color.ink),
    background: hexOf(theme.color.sheet),
    ansi: TERMINAL_ANSI[key].map((color) => hexOf(color)),
  };
}
