// The settings page's logic: the sections of its list, a theme's swatch, and
// the line for a chosen theme that is not used.
import { hexOf, type ResolvedTheme } from "./theme";
import { WORDS } from "./words";

/** The sections of the page's list, in order. Each step of the page adds its own. */
export const SECTIONS = ["theme"] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_WORDS: Readonly<Record<Section, string>> = { theme: WORDS.theme };

/** What a swatch draws, in its own theme's colours: its sheet, its ink and its accent. */
export interface Swatch {
  readonly id: string;
  readonly sheet: string;
  readonly ink: string;
  readonly now: string;
}

/** One swatch for each theme, in the order given. The name shown is the theme's id, as a file is named. */
export function swatchesOf(themes: ReadonlyMap<string, ResolvedTheme>): readonly Swatch[] {
  return [...themes.values()].map((theme) => ({ id: theme.id, sheet: hexOf(theme.color.sheet), ink: hexOf(theme.color.ink), now: hexOf(theme.color.now) }));
}

/**
 * The line under a row whose chosen theme is not used: "Not used:" and the
 * reason, without the file name that starts the app's refusal line.
 */
export function notUsedLine(problem: string): string {
  const at = problem.indexOf(": ");
  return `${WORDS.notUsed} ${at < 0 ? problem : problem.slice(at + 2)}`;
}
