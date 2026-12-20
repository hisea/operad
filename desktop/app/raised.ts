// The raised look's shadows. nsh's theme tokens carry colors, lengths, numbers
// and fonts, not a `box-shadow` (and a `var()` of one reaches no view), so a
// view takes the shadow's text from the theme in force: the one `applyTheme`
// shows (./theme.ts), or the built-in theme of the appearance before it has.
import { colorScheme, signal } from "nsh";
import { builtInThemes } from "../src/logic/builtin-themes";
import { loadThemes, type ResolvedTheme, type ThemeSet } from "../src/logic/theme";

const shown = signal<ResolvedTheme | undefined>(undefined);
const builtIns: ThemeSet = loadThemes(builtInThemes(), new Map());

/** The theme the app shows now; ./theme.ts calls this whenever it changes. */
export function showTheme(theme: ResolvedTheme): void {
  shown.set(theme);
}

/** A shadow of the theme shown, as CSS `box-shadow` text: `lift` for controls and the selected row, `card` for cards and raised blocks that hold other things; `pri` for the primary button; `soft` only for the message field and the question card; `pop` for menus, popovers and dialogs. */
export function shadow(name: "lift" | "card" | "pri" | "soft" | "pop"): string {
  const theme = shown() ?? builtIns.themes.get(colorScheme());
  if (theme === undefined) throw new Error("no built-in theme");
  return theme.shadow[name];
}
