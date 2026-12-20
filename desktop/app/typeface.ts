// The fonts in use, as the views that cannot read a token take them: the
// weight a part has (a token cannot carry a weight into a class), and the
// code font and size the terminal draws with. ./theme.ts shows them whenever
// the theme or the person's fonts change, as ./raised.ts does the shadows;
// before that the views have the theme's own look.
import { OffscreenCanvas, signal } from "nsh";
import type { TextStyle } from "nsh/types";
import type { AppliedFonts } from "../src/logic/fonts";

const shown = signal<AppliedFonts | undefined>(undefined);

/** The fonts the app shows now; ./theme.ts calls this whenever they change. */
export function showFonts(fonts: AppliedFonts): void {
  shown.set(fonts);
}

/** The style of text in the Code font: the weight the person chose, and none when they chose none. */
export function codeStyle(): TextStyle | undefined {
  const weight = shown()?.weight.code;
  return weight === undefined ? undefined : { fontWeight: weight };
}

/** The style of text in the Reading font: the weight the person chose, and none when they chose none. */
export function readStyle(): TextStyle | undefined {
  const weight = shown()?.weight.reading;
  return weight === undefined ? undefined : { fontWeight: weight };
}

/**
 * The style of a heading in Markdown. Decided by the lead (261219-mdyb): a heading follows the Reading weight the
 * person chose, but is never lighter than semibold, so that it stays a heading beside Regular text; it takes the
 * heavier of the two. With no choice there is no style and the heading keeps its own semibold.
 */
export function headingStyle(): TextStyle | undefined {
  const weight = shown()?.weight.reading;
  return weight === undefined ? undefined : { fontWeight: Math.max(weight, 600) as TextStyle["fontWeight"] };
}

/**
 * The terminal's font: the code font's list and the code size in points; its
 * row is the 18 of 13. The interface scale is not in it: nsh's font scale
 * grows the terminal's text itself, and its columns and rows follow.
 */
export function terminalFont(themeMono: string): { readonly family: string; readonly size: number; readonly lineHeight: number } {
  const now = shown();
  const size = now?.size.code ?? 13;
  return { family: now?.mono ?? themeMono, size, lineHeight: Math.round((size * 18) / 13) };
}

/** The width of a cell of `family` at `size` points, as the platform's text engine measures a letter of it; undefined when it cannot. */
export function cellWidth(family: string, size: number): number | undefined {
  try {
    const cx = new OffscreenCanvas(1, 1).getContext("2d");
    cx.font = `${size}px ${family}`;
    const width = cx.measureText("M").width;
    return width > 0 ? width : undefined;
  } catch {
    return undefined;
  }
}
