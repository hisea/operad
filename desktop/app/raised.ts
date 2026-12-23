// The raised look's shadows. nsh's theme tokens carry colors, lengths, numbers
// and fonts, not a `box-shadow` (and a `var()` of one reaches no view), so a
// view takes the shadow's text from the theme in force: the one `applyTheme`
// shows (./theme.ts), or the built-in theme of the appearance before it has.
import { colorScheme, signal } from "nsh";
import { builtInThemes } from "../src/logic/builtin-themes";
import { loadThemes, luminance, over, parseColor, type ResolvedTheme, type Rgba, type ThemeSet } from "../src/logic/theme";

const shown = signal<ResolvedTheme | undefined>(undefined);
const builtIns: ThemeSet = loadThemes(builtInThemes(), new Map());

/** The theme the app shows now; ./theme.ts calls this whenever it changes. */
export function showTheme(theme: ResolvedTheme): void {
  shown.set(theme);
}

/** The theme in force, as a view that makes its own colors reads it. */
export function themeShown(): ResolvedTheme {
  const theme = shown() ?? builtIns.themes.get(colorScheme());
  if (theme === undefined) throw new Error("no built-in theme");
  return theme;
}

/** The shadow of the button that jumps to the end, as the boards ChatJump draw it: the message field's raised look, its ring 9% of the ink on a light sheet and 11% on a dark one. */
export function jumpShadow(): string {
  const theme = shown() ?? builtIns.themes.get(colorScheme());
  const ink = theme === undefined ? undefined : parseColor(theme.color.ink);
  if (ink === undefined) throw new Error("no built-in theme");
  const channel = (part: number): number => Math.round(part * 255);
  const ring = (alpha: number): string => `0 0 0 1px rgba(${channel(ink.r)},${channel(ink.g)},${channel(ink.b)},${alpha})`;
  // A dark theme's ink is light.
  return luminance(ink) > 0.5 ? `${ring(0.11)},0 1px 2px rgba(0,0,0,.45)` : `${ring(0.09)},0 1px 2px rgba(20,20,30,.07),0 3px 8px rgba(20,20,30,.04)`;
}

/** The ground of that button, as the boards draw it: the sheet, and in a dark theme the sheet with 8% of the ink on it. Opaque, as the list passes under it. */
export function jumpGround(): string {
  const theme = shown() ?? builtIns.themes.get(colorScheme());
  const ink = theme === undefined ? undefined : parseColor(theme.color.ink);
  const sheet = theme === undefined ? undefined : parseColor(theme.color.sheet);
  if (ink === undefined || sheet === undefined) throw new Error("no built-in theme");
  const ground = luminance(ink) > 0.5 ? over({ ...ink, a: 0.08 }, sheet) : sheet;
  const channel = (part: number): number => Math.round(part * 255);
  return `rgb(${channel(ground.r)},${channel(ground.g)},${channel(ground.b)})`;
}

function css(color: Rgba): string {
  const byte = (part: number): number => Math.round(Math.min(1, Math.max(0, part)) * 255);
  return `rgba(${byte(color.r)}, ${byte(color.g)}, ${byte(color.b)}, ${Math.round(color.a * 1000) / 1000})`;
}

/** The outlined update row's line (`ok` at 55%) and label (`ok` mixed 65% into `ink`) from the theme shown. */
export function updateOutline(): { readonly line: string; readonly label: string } {
  const theme = shown() ?? builtIns.themes.get(colorScheme());
  const ok = theme === undefined ? undefined : parseColor(theme.color.ok);
  const ink = theme === undefined ? undefined : parseColor(theme.color.ink);
  if (ok === undefined || ink === undefined) throw new Error("no built-in theme");
  return {
    line: `inset 0 0 0 1.5px ${css({ ...ok, a: 0.55 })}`,
    label: css(over({ ...ok, a: 0.65 }, ink)),
  };
}

/** A shadow of the theme shown, as CSS `box-shadow` text: `lift` for controls and the selected row, `card` for cards and raised blocks that hold other things; `pri` for the primary button; `soft` only for the message field and the question card; `pop` for menus, popovers and dialogs. */
export function shadow(name: "lift" | "card" | "pri" | "soft" | "pop"): string {
  const theme = shown() ?? builtIns.themes.get(colorScheme());
  if (theme === undefined) throw new Error("no built-in theme");
  return theme.shadow[name];
}
