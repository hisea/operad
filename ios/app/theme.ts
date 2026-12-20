// The app's theme: one of the four built-in themes (desktop/themes, from the
// design system's tokens), the one the person chose and the app keeps in
// storage. The phone does not follow the system's appearance (ios/design/README.md);
// until a choice is made it is the light theme. Settings (a later step) is
// where the choice is made.
import { effect, setColorScheme, setTheme, signal, Storage } from "nsh";
import { builtInThemes } from "../../desktop/src/logic/builtin-themes";
import { applyFonts, fontTokens } from "../../desktop/src/logic/fonts";
import { BUILT_IN_IDS, loadThemes, nshTokens, type BuiltInId, type ResolvedTheme } from "../../desktop/src/logic/theme";
import { schemeOfTheme } from "../../desktop/src/logic/phonetheme";
import { swatchesOf, type Swatch } from "../../desktop/src/logic/settingspage";
import { showTheme } from "../../desktop/app/raised";
import { showFonts } from "../../desktop/app/typeface";
import { THEME_KEY } from "./ports";
import "./fonts/Geist-Regular.ttf";
import "./fonts/Geist-Medium.ttf";
import "./fonts/Geist-SemiBold.ttf";
import "./fonts/Newsreader-Regular.ttf";
import "./fonts/Newsreader-SemiBold.ttf";
import "./fonts/JetBrainsMono-Regular.ttf";

const themes = loadThemes(builtInThemes(), new Map()).themes;
const choice = signal<BuiltInId>("light");

function isBuiltIn(id: string | null | undefined): id is BuiltInId {
  return id !== null && id !== undefined && (BUILT_IN_IDS as readonly string[]).includes(id);
}

function themeOf(id: BuiltInId): ResolvedTheme {
  const found = themes.get(id) ?? themes.get("light");
  if (found === undefined) throw new Error("no built-in light theme");
  return found;
}

/** The shadows and the weights the views read are of the theme shown; they are set when the theme is, not in an effect. */
function show(theme: ResolvedTheme): void {
  showTheme(theme);
  showFonts(applyFonts(theme, {}));
}

// Until a choice is read, the light theme's.
show(themeOf("light"));
setColorScheme(schemeOfTheme("light"));

/**
 * Chooses a theme. The system's own parts (the tab bar, the keyboard) take its
 * appearance, not the system's; set here, not in the effect, which would write a signal.
 */
export function chooseTheme(id: BuiltInId): void {
  show(themeOf(id));
  setColorScheme(schemeOfTheme(id));
  choice.set(id);
}

/** Reads the saved choice. */
export async function loadTheme(): Promise<void> {
  const saved = await Storage.getItem(THEME_KEY);
  if (!isBuiltIn(saved)) return;
  chooseTheme(saved);
}

/** The theme in use. */
export function chosenTheme(): BuiltInId {
  return choice();
}

/** A swatch for each of the four themes, in their own colors, with their names in the language in use. */
export function themeSwatches(): readonly Swatch[] {
  return swatchesOf(themes);
}

/** Chooses a theme and keeps the choice on the phone: it is drawn at once, and written after. */
export async function keepTheme(id: BuiltInId): Promise<void> {
  chooseTheme(id);
  await Storage.setItem(THEME_KEY, id);
}

/** Makes the chosen theme nsh's, again whenever the choice changes. */
export function applyTheme(): void {
  effect(() => {
    const theme = themeOf(choice());
    setTheme({ cssVars: { theme: { ...nshTokens(theme), ...fontTokens(applyFonts(theme, {})) } } });
  });
}
