// A VS Code colour theme turned into the app's own theme format. Copied in
// from the old operad-desktop app's `theme-import.ts` where it was worth
// keeping (the reading of JSON with comments), and made over for this app's
// tokens: VS Code's colours are mapped to the tokens they stand for, every
// other token is the nearest built-in theme's, and a text colour that falls
// short of its contrast pair is moved until it passes. A colour the file
// gives to a ground (the sheet, the ground, the fills) is never moved. The
// file is data: its `include` and any path in it are not followed, and
// nothing in it is run.
import {
  COLOR_TOKENS,
  CONTRAST_PAIRS,
  contrastRatio,
  EXTENSION,
  luminance,
  over,
  parseColor,
  type BuiltInId,
  type Checked,
  type ColorToken,
  type ResolvedTheme,
  type Rgba,
} from "./theme";
import { cleanName } from "./untrusted";
import { THEME_REFUSAL_WORDS } from "./words";

/** The marker a converted file carries in its `$description`, which says it came from a VS Code theme. */
export const VSCODE_MARK = "Converted from a VS Code theme";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Text as JSON, with comments (`//` and `/* *\/`) and trailing commas
 * allowed, as VS Code reads its themes. A comment is blanked outside a
 * string, newlines stay so a parse error names the right line.
 */
export function parseJsonc(text: string): unknown {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let plain = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    if (inString) {
      plain += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      plain += char;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index += 1;
      plain += "\n";
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/")) {
        if (source[index] === "\n") plain += "\n";
        index += 1;
      }
      index += 1;
      continue;
    }
    plain += char;
  }
  return JSON.parse(withoutTrailingCommas(plain));
}

function withoutTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === ",") {
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next] ?? "")) next += 1;
      if (text[next] === "}" || text[next] === "]") continue;
    }
    out += char;
  }
  return out;
}

/** The VS Code `colors` keys each token may come from, the first one the theme has wins. */
const SOURCES: Readonly<Partial<Record<ColorToken, readonly string[]>>> = {
  sheet: ["editor.background"],
  ground: ["sideBar.background", "activityBar.background", "titleBar.activeBackground"],
  fill: ["input.background"],
  hov: ["list.hoverBackground"],
  tint: ["list.activeSelectionBackground", "editor.selectionBackground"],
  edge: ["panel.border", "sideBar.border", "editorGroup.border", "contrastBorder"],
  ink: ["editor.foreground", "foreground"],
  weak: ["descriptionForeground", "editorLineNumber.foreground"],
  pri: ["button.background"],
  onpri: ["button.foreground"],
  now: ["textLink.foreground", "focusBorder"],
  step: ["textLink.foreground", "focusBorder"],
  err: ["errorForeground", "editorError.foreground"],
  errbg: ["inputValidation.errorBackground"],
  warn: ["editorWarning.foreground", "list.warningForeground"],
  ok: ["gitDecoration.addedResourceForeground", "terminal.ansiGreen"],
  lift: ["editorWidget.background", "menu.background", "dropdown.background"],
  menu: ["menu.background", "editorWidget.background", "dropdown.background"],
  addbg: ["diffEditor.insertedTextBackground", "diffEditor.insertedLineBackground"],
  delbg: ["diffEditor.removedTextBackground", "diffEditor.removedLineBackground"],
  "syn-n": ["editor.foreground"],
};

/** The syntax tokens and the TextMate scope each takes its colour from. */
const SCOPES: Readonly<Partial<Record<ColorToken, string>>> = { "syn-k": "keyword", "syn-s": "string", "syn-c": "comment" };

/** The tokens that are grounds for text: a colour the file gives one is never moved, and a derived one is not either. */
const GROUNDS: ReadonlySet<ColorToken> = new Set<ColorToken>(["ground", "sheet", "fill", "hov", "tint", "lift", "well", "menu", "errbg", "addbg", "delbg", "pri"]);

const WHITE: Rgba = { r: 1, g: 1, b: 1, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

/** A colour as the 8 bits per channel it is written with. */
function quantised(color: Rgba): Rgba {
  return parseColor(hexText(color)) ?? color;
}

/** A colour as `#rrggbbaa`. */
function hexText(color: Rgba): string {
  return `#${[color.r, color.g, color.b, color.a].map((channel) => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** A colour as the theme file writes it: `#rrggbb`, with the alpha only when it is not full. */
function written(color: Rgba): string {
  const text = hexText(color);
  return text.endsWith("ff") ? text.slice(0, 7) : text;
}

/** `from` moved a part `amount` of the way to `to`, opaque. */
function mixed(from: Rgba, to: Rgba, amount: number): Rgba {
  return quantised({ r: from.r + (to.r - from.r) * amount, g: from.g + (to.g - from.g) * amount, b: from.b + (to.b - from.b) * amount, a: 1 });
}

function distance(one: Rgba, two: Rgba): number {
  return (one.r - two.r) ** 2 + (one.g - two.g) ** 2 + (one.b - two.b) ** 2;
}

function colorOf(value: unknown): Rgba | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return /^#[0-9A-Fa-f]+$/.test(text) ? parseColor(text) : undefined;
}

/** The colour the last rule of `tokenColors` that names `scope` (or a scope below it) gives. */
function scopeColor(rules: unknown, scope: string): Rgba | undefined {
  if (!Array.isArray(rules)) return undefined;
  let found: Rgba | undefined;
  for (const rule of rules as readonly unknown[]) {
    if (!isRecord(rule) || !isRecord(rule.settings)) continue;
    const color = colorOf(rule.settings.foreground);
    if (color === undefined) continue;
    const scopes = typeof rule.scope === "string" ? rule.scope.split(",") : Array.isArray(rule.scope) ? (rule.scope as readonly unknown[]).filter((item): item is string => typeof item === "string") : [];
    if (scopes.some((one) => one.trim() === scope || one.trim().startsWith(`${scope}.`))) found = color;
  }
  return found;
}

export interface Converted {
  /** The app's theme file, as text. */
  readonly text: string;
  /** The theme's name: the file's, cleaned and capped, else the id. */
  readonly name: string;
  /** The built-in theme it was laid over. */
  readonly base: BuiltInId;
}

/**
 * A parsed VS Code theme as the app's theme file, or why it is not one. `bases`
 * are the built-in themes, resolved. The file's `type` (else its background)
 * says light or dark, the nearer of that kind's two built-in themes gives
 * every colour the file does not, and a text colour below its contrast pair is
 * moved toward white or black until the pair passes. What cannot be made to
 * pass is left to the loader's own check, which refuses it with its line.
 */
export function convertVsCodeTheme(value: unknown, id: string, bases: ReadonlyMap<string, ResolvedTheme>): Checked<Converted> {
  if (!isRecord(value)) return { ok: false, reason: THEME_REFUSAL_WORDS.notVsCode };
  // A theme may leave `colors` out and say everything through `type` and `tokenColors`.
  const colors = value.colors === undefined ? {} : value.colors;
  if (!isRecord(colors)) return { ok: false, reason: THEME_REFUSAL_WORDS.noColors };
  const first = (keys: readonly string[]): Rgba | undefined => {
    for (const key of keys) {
      const color = colorOf(colors[key]);
      if (color !== undefined) return color;
    }
    return undefined;
  };
  const background = first(SOURCES.sheet ?? []);
  const opaqueBackground = background === undefined ? undefined : over(background, WHITE);
  const type = typeof value.type === "string" ? value.type.toLowerCase() : "";
  let scheme: "light" | "dark";
  if (type === "light" || type === "hc-light") scheme = "light";
  else if (type === "dark" || type === "hc" || type === "hc-black") scheme = "dark";
  else {
    // With no type and no editor background, the window and sidebar grounds say light or dark.
    const schemeBackground = background ?? colorOf(colors["window.background"]) ?? colorOf(colors["sideBar.background"]);
    const opaque = schemeBackground === undefined ? undefined : over(schemeBackground, WHITE);
    if (opaque === undefined) return { ok: false, reason: THEME_REFUSAL_WORDS.noScheme };
    scheme = luminance(opaque) < 0.18 ? "dark" : "light";
  }

  const candidates: readonly BuiltInId[] = scheme === "light" ? ["light", "paper"] : ["dark", "paper-dark"];
  let base: ResolvedTheme | undefined;
  let nearest = Infinity;
  for (const candidate of candidates) {
    const theme = bases.get(candidate);
    const sheet = theme === undefined ? undefined : parseColor(theme.color.sheet);
    if (theme === undefined || sheet === undefined) continue;
    const far = opaqueBackground === undefined ? candidates.indexOf(candidate) : distance(over(sheet, WHITE), opaqueBackground);
    if (far < nearest) {
      nearest = far;
      base = theme;
    }
  }
  const baseId = candidates.find((candidate) => candidate === base?.id);
  if (base === undefined || baseId === undefined) return { ok: false, reason: THEME_REFUSAL_WORDS.notVsCode };

  const mapped = new Map<ColorToken, Rgba>();
  for (const token of COLOR_TOKENS) {
    const keys = SOURCES[token];
    const scope = SCOPES[token];
    const color = keys !== undefined ? first(keys) : scope !== undefined ? scopeColor(value.tokenColors, scope) : undefined;
    if (color !== undefined) mapped.set(token, color);
  }
  if (mapped.size === 0) return { ok: false, reason: THEME_REFUSAL_WORDS.nothingMapped };

  const baseColor = (token: ColorToken): Rgba => parseColor(base.color[token]) ?? WHITE;
  const sheet = quantised(opaqueBackground ?? over(baseColor("sheet"), WHITE));
  const final = {} as Record<ColorToken, Rgba>;
  for (const token of COLOR_TOKENS) {
    const color = mapped.get(token) ?? baseColor(token);
    // A ground with some transparency is drawn over the sheet, as the window draws it.
    final[token] = quantised(GROUNDS.has(token) && token !== "sheet" ? over(color, sheet) : color);
  }
  final.sheet = sheet;

  const preferred = luminance(sheet) < 0.18 ? WHITE : BLACK;
  const ratioOf = (color: Rgba, on: Rgba): number => contrastRatio(over(color, on), on);
  for (const text of new Set(CONTRAST_PAIRS.map((pair) => pair.text))) {
    if (GROUNDS.has(text)) continue;
    const pairs = CONTRAST_PAIRS.filter((pair) => pair.text === text);
    const worst = (color: Rgba): number => Math.min(...pairs.map((pair) => ratioOf(color, final[pair.on]) / pair.min));
    const original = final[text];
    if (worst(original) >= 1) continue;
    let best: Rgba | undefined;
    let bestAmount = Infinity;
    for (const target of [preferred, preferred === WHITE ? BLACK : WHITE]) {
      for (let step = 1; step <= 64; step += 1) {
        const color = mixed(original, target, step / 64);
        if (worst(color) < 1) continue;
        if (step / 64 < bestAmount) {
          best = color;
          bestAmount = step / 64;
        }
        break;
      }
    }
    // Where neither end passes, the end that comes nearest: the loader's check then refuses it with its line.
    final[text] = best ?? (worst(WHITE) >= worst(BLACK) ? WHITE : BLACK);
  }

  const name = typeof value.name === "string" ? cleanName(value.name) : "";
  const color: Record<string, unknown> = { $type: "color" };
  for (const token of COLOR_TOKENS) color[token] = { $value: written(final[token]) };
  const file = {
    $description: VSCODE_MARK,
    $extensions: { [EXTENSION]: { name: name === "" ? id : name, extends: baseId } },
    color,
  };
  return { ok: true, value: { text: `${JSON.stringify(file, null, 2)}\n`, name: name === "" ? id : name, base: baseId } };
}
