// The settings page's logic: the sections of its list, a theme's swatch, and
// the line for a chosen theme that is not used.
import { hexOf, type ResolvedTheme } from "./theme";
import { WORDS } from "./words";

/** The sections of the page's list, in order. Each step of the page adds its own. */
export const SECTIONS = ["language", "theme", "fonts"] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_WORDS: Readonly<Record<Section, string>> = {
  get language() {
    return WORDS.language;
  },
  get theme() {
    return WORDS.theme;
  },
  get fonts() {
    return WORDS.fonts;
  },
};

/** What a swatch draws, in its own theme's colours: its sheet, its ink and its accent. */
export interface Swatch {
  readonly id: string;
  /** The theme's own name (Light, Paper dark, or the file's `name`), else its id. */
  readonly name: string;
  readonly sheet: string;
  readonly ink: string;
  /** The accent bar: the theme's `step` colour, as the boards draw it. */
  readonly step: string;
}

/** A built-in theme's name in the language in use; any other name as it is. */
function builtInName(name: string): string {
  if (name === "Light") return WORDS.themeLight;
  if (name === "Dark") return WORDS.themeDark;
  if (name === "Paper") return WORDS.themePaper;
  return name === "Paper dark" ? WORDS.themePaperDark : name;
}

/**
 * One swatch for each theme, in the order given, shown by the theme's name. A
 * file with no name of its own inherits its base's name; when that name is
 * already shown by an earlier swatch, the file's id tells them apart.
 */
export function swatchesOf(themes: ReadonlyMap<string, ResolvedTheme>): readonly Swatch[] {
  const taken = new Set<string>();
  return [...themes.values()].map((theme) => {
    const own = builtInName(theme.name);
    const name = taken.has(own) ? theme.id : own;
    taken.add(name);
    return { id: theme.id, name, sheet: hexOf(theme.color.sheet), ink: hexOf(theme.color.ink), step: hexOf(theme.color.step) };
  });
}

/**
 * The line under a row whose chosen theme is not used: "Not used:" and the
 * reason, without the file name that starts the app's refusal line.
 */
export function notUsedLine(problem: string): string {
  const at = problem.indexOf(": ");
  return WORDS.notUsed(at < 0 ? problem : problem.slice(at + 2));
}
