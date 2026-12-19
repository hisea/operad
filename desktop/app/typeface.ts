// The fonts in use, as the views that cannot read a token take them: the
// weight a part has (a token cannot carry a weight into a class), and the
// code font and size the terminal draws with. ./theme.ts shows them whenever
// the theme, the person's fonts or the scale change, as ./raised.ts does the
// shadows; before that the views have the theme's own look.
import { signal } from "nsh";
import type { TextStyle } from "nsh/types";
import type { AppliedFonts, Scale } from "../src/logic/fonts";

const shown = signal<{ readonly fonts: AppliedFonts; readonly scale: Scale } | undefined>(undefined);

/** The fonts the app shows now; ./theme.ts calls this whenever they change. */
export function showFonts(fonts: AppliedFonts, scale: Scale): void {
  shown.set({ fonts, scale });
}

/** The style of text in the Code font: the weight the person chose, and none when they chose none. */
export function codeStyle(): TextStyle | undefined {
  const weight = shown()?.fonts.weight.code;
  return weight === undefined ? undefined : { fontWeight: weight };
}

/** The style of text in the Reading font: the weight the person chose, and none when they chose none. */
export function readStyle(): TextStyle | undefined {
  const weight = shown()?.fonts.weight.reading;
  return weight === undefined ? undefined : { fontWeight: weight };
}

/** The terminal's font: the code font's list, and the code size in points times the interface scale; its row is the 18 of 13. */
export function terminalFont(themeMono: string): { readonly family: string; readonly size: number; readonly lineHeight: number } {
  const now = shown();
  const size = Math.round((now?.fonts.size.code ?? 13) * (now?.scale ?? 100)) / 100;
  return { family: now?.fonts.mono ?? themeMono, size, lineHeight: Math.round((size * 18) / 13) };
}
