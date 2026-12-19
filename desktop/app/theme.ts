// The app's theme (../src/logic/theme.ts): the four built-in themes and the
// person's `<id>.tokens` files in the settings folder's `themes/`, the one
// `desktop.json` chooses for the system's appearance, made nsh's theme. A
// refused file leaves the built-in theme and its one line in `themeProblem`.
// The fonts ship with the app: Geist, Newsreader (both OFL) and JetBrains Mono.
import process from "process";
import { readdir, readFile } from "fs/promises";
import { homedir } from "os";
import { colorScheme, effect, setFontScale, setTheme, signal } from "nsh";
import { builtInThemes } from "../src/logic/builtin-themes";
import { applyFonts, fontTokens, scaleTokens, textScale, type AppliedFonts } from "../src/logic/fonts";
import { swatchesOf, type Swatch } from "../src/logic/settingspage";
import { settingsFileIn, settingsFolderOf } from "../src/logic/settings";
import { loadThemes, nshTokens, themeChoiceOf, themeFor, THEME_FILE_SUFFIX, type ResolvedTheme, type ThemeChoice, type ThemeSet } from "../src/logic/theme";
import { fontChoice, interfaceScale } from "./fontchoice";
import { writeThemeChoice } from "./ports";
import { showTheme } from "./raised";
import { showFonts } from "./typeface";
import "./fonts/Geist-Regular.ttf";
import "./fonts/Geist-Medium.ttf";
import "./fonts/Geist-SemiBold.ttf";
import "./fonts/Newsreader-Regular.ttf";
import "./fonts/Newsreader-SemiBold.ttf";
import "./fonts/JetBrainsMono-Regular.ttf";

const builtIns = builtInThemes();
const themes = signal<ThemeSet>(loadThemes(builtIns, new Map()));
const choice = signal<ThemeChoice>({ light: "light", dark: "dark" });

/** The theme shown now and why the chosen one is not, if it is not. */
const shown = (): { readonly theme: ResolvedTheme; readonly problem?: string } => themeFor(colorScheme(), choice(), themes());

export const currentTheme = (): ResolvedTheme => shown().theme;
/** One line for each theme file refused, the chosen one's first. */
export const themeProblem = (): string | undefined => shown().problem ?? themes().refused[0];

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Reads `desktop.json`'s choice and the person's theme files; the theme follows at once. */
export async function loadTheme(): Promise<void> {
  // `homedir` is awaited: a test's stand-in answers with a promise.
  const folder = settingsFolderOf(process.platform, await Promise.resolve(homedir()));
  const separator = process.platform === "windows" ? "\\" : "/";
  choice.set(themeChoiceOf(await readText(settingsFileIn(folder, process.platform))));
  const files = new Map<string, string>();
  let names: readonly string[] = [];
  try {
    names = await readdir(`${folder}${separator}themes`);
  } catch {
    names = [];
  }
  for (const name of names) {
    if (!name.endsWith(THEME_FILE_SUFFIX)) continue;
    const text = await readText(`${folder}${separator}themes${separator}${name}`);
    if (text !== undefined) files.set(name, text);
  }
  themes.set(loadThemes(builtIns, files));
}

/** A swatch for each theme the app can use: the built-in ones, then the person's files. */
export const themeSwatches = (): readonly Swatch[] => swatchesOf(themes().themes);

/** The theme in use for an appearance, and why the chosen one is not, if it is not. */
export function themeRow(scheme: "light" | "dark"): { readonly shown: string; readonly problem?: string } {
  const row = themeFor(scheme, choice(), themes());
  return row.problem === undefined ? { shown: row.theme.id } : { shown: row.theme.id, problem: row.problem };
}

/** Chooses a theme for an appearance: the window follows at once, and `desktop.json` keeps the choice. */
export function chooseTheme(scheme: "light" | "dark", id: string): void {
  choice.set({ ...choice(), [scheme]: id });
  void writeThemeChoice(scheme, id);
}

/** The fonts in use: the person's choice over the theme's, for the part each has set. */
export const appliedFonts = (): AppliedFonts => applyFonts(currentTheme(), fontChoice());

/**
 * Makes the chosen theme nsh's, the person's fonts over it and its sizes
 * multiplied by the interface scale, again whenever the appearance, the files
 * or a choice change. Text follows the scale by nsh's font scale; at 100% the
 * app follows the system's text size as it did before.
 */
export function applyTheme(): void {
  effect(() => {
    try {
      const theme = currentTheme();
      const fonts = appliedFonts();
      showTheme(theme);
      showFonts(fonts, interfaceScale());
      setTheme({ cssVars: { theme: scaleTokens({ ...nshTokens(theme), ...fontTokens(fonts) }, interfaceScale()) } });
    } catch (error) {
      console.error(String(error));
    }
  });
  effect(() => {
    const scale = interfaceScale();
    setFontScale(scale === 100 ? "system" : textScale(scale));
  });
}
