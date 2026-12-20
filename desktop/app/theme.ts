// The app's theme (../src/logic/theme.ts): the four built-in themes and the
// person's `<id>.tokens` files in the settings folder's `themes/`, the one
// `desktop.json` chooses for the system's appearance, made nsh's theme. A
// refused file leaves the built-in theme and its one line in `themeProblem`.
// The fonts ship with the app: Geist, Newsreader (both OFL) and JetBrains Mono.
import process from "process";
import { lstat, mkdir, readdir, readFile, stat, unlink, writeFile } from "fs/promises";
import { homedir } from "os";
import { colorScheme, effect, Picker, setFontScale, setTheme, signal } from "nsh";
import { builtInThemes } from "../src/logic/builtin-themes";
import { applyFonts, fontTokens, scaleTokens, textScale, type AppliedFonts } from "../src/logic/fonts";
import { fileRows, swatchesOf, type FileRow, type Swatch } from "../src/logic/settingspage";
import { settingsFileIn, settingsFolderOf } from "../src/logic/settings";
import { choiceAfterRemoval, importThemeFile, readThemeFolder, removeThemeFile, type Fs, type FolderRead } from "../src/logic/themefiles";
import { loadThemes, nshTokens, themeChoiceOf, themeFor, type ResolvedTheme, type ThemeChoice, type ThemeSet } from "../src/logic/theme";
import { cleanLine, cleanName, THEME_FILE_MAX_BYTES } from "../src/logic/untrusted";
import { WORDS } from "../src/logic/words";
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
const folder = signal<FolderRead>({ files: new Map(), skipped: new Map(), names: [], fromVsCode: new Set() });
// What the last import or removal refused: the file's name and its line; none after one that worked.
const notice = signal<{ readonly name: string; readonly line: string } | undefined>(undefined);

/** The theme shown now and why the chosen one is not, if it is not. */
const shown = (): { readonly theme: ResolvedTheme; readonly problem?: string } => themeFor(colorScheme(), choice(), themes());

export const currentTheme = (): ResolvedTheme => shown().theme;
/** One line for each theme file refused, the chosen one's first. */
export const themeProblem = (): string | undefined => {
  const line = shown().problem ?? themes().refused[0];
  // A refusal line may repeat what a file holds: it is cleaned and capped before it is shown.
  return line === undefined ? undefined : cleanLine(line);
};

async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

// nsh's file functions, as the theme folder's port.
const nshFs: Fs = { readFile, writeFile, readdir, lstat, stat, unlink, mkdir };

const separator = (): string => (process.platform === "windows" ? "\\" : "/");

async function settingsFolder(): Promise<string> {
  // `homedir` is awaited: a test's stand-in answers with a promise.
  return settingsFolderOf(process.platform, await Promise.resolve(homedir()));
}

async function themesFolder(): Promise<string> {
  return `${await settingsFolder()}${separator()}themes`;
}

/** Reads the person's theme files; the themes follow at once. */
async function readFolder(): Promise<void> {
  const read = await readThemeFolder(nshFs, await themesFolder(), separator());
  folder.set(read);
  themes.set(loadThemes(builtIns, read.files, read.skipped));
}

/** Reads `desktop.json`'s choice and the person's theme files; the theme follows at once. */
export async function loadTheme(): Promise<void> {
  choice.set(themeChoiceOf(await readText(settingsFileIn(await settingsFolder(), process.platform))));
  await readFolder();
}

/** The files of the themes folder, each with its theme's name or why it is not used. */
export const themeFiles = (): readonly FileRow[] => fileRows(folder(), themes());

/** What the last import or removal refused, if it did. */
export const themeNotice = (): { readonly name: string; readonly line: string } | undefined => notice();

/**
 * Opens the system's file dialog and adds the file picked as a theme. Only
 * that file is read, by the dialog; a refused file writes nothing and its line
 * shows under the list.
 */
export async function importTheme(): Promise<void> {
  let picked: Awaited<ReturnType<typeof Picker.pickFiles>> = [];
  try {
    picked = await Picker.pickFiles({
      multiple: false,
      filters: [{ name: WORDS.themeFiles, extensions: ["tokens", "json"] }],
      maxSize: THEME_FILE_MAX_BYTES,
    });
  } catch {
    picked = [];
  }
  const one = picked[0];
  if (one === undefined) return;
  let text: string | undefined;
  try {
    text = one.status === "read" && one.file !== null ? await one.file.text() : undefined;
  } catch {
    text = undefined;
  }
  const done = await importThemeFile(nshFs, await themesFolder(), separator(), { name: one.name, size: one.size, text }, builtIns);
  if (!done.ok) {
    notice.set({ name: done.name, line: done.line });
    return;
  }
  notice.set(undefined);
  await readFolder();
}

/**
 * Deletes one theme file. An appearance that had that theme chosen goes back
 * to the built-in theme for it, in the window and in `desktop.json`.
 */
export async function removeTheme(file: string): Promise<void> {
  const done = await removeThemeFile(nshFs, await themesFolder(), separator(), file);
  if (!done.ok) {
    notice.set({ name: cleanName(file), line: cleanLine(`${file}: ${done.reason}`) });
    return;
  }
  notice.set(undefined);
  const before = choice();
  const after = choiceAfterRemoval(before, done.value);
  choice.set(after);
  for (const scheme of ["light", "dark"] as const) if (after[scheme] !== before[scheme]) await writeThemeChoice(scheme, after[scheme]);
  await readFolder();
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
      showFonts(fonts);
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
