// The message field's corner line and sizes (boards ComposerExpand*): which colour and width the line has in each
// state, the line's picture, how tall the expanded card is and how much room the "/" list has over it.
import { svgColor } from "./icons";

export interface CornerState {
  /** The pointer is over the corner. */
  readonly hover: boolean;
  /** The corner is held down. */
  readonly pressed: boolean;
  /** The keyboard focus is on the corner. */
  readonly keyboard: boolean;
  /** The focus is elsewhere in the field, which then has its `now` ring. */
  readonly fieldFocused: boolean;
}

export interface CornerLook {
  readonly color: "weak" | "ink" | "now";
  readonly width: 2 | 3;
}

export function cornerLook(state: CornerState): CornerLook {
  if (state.pressed) return { color: "ink", width: 3 };
  if (state.keyboard) return { color: "now", width: 3 };
  if (state.hover) return { color: "ink", width: 2 };
  return { color: state.fieldFocused ? "now" : "weak", width: 2 };
}

/**
 * The line as an image's source: the card's top right corner, inside its edge (radius 20), with round ends and 4
 * points straight at both ends of the arc. The wider line keeps the same outer edge.
 */
export function cornerSource(color: string, width: CornerLook["width"]): string {
  const path = width === 2 ? "M8 1h4a19 19 0 0 1 19 19v4" : "M8 1.5h4a18.5 18.5 0 0 1 18.5 18.5v4";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32" fill="none" stroke="${svgColor(color)}" stroke-width="${width}" stroke-linecap="round"><path d="${path}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** The card without its files, with one line of text: 12 above, the line (22), 12, the row of buttons (32), 10 below. */
const CARD_MIN = 88;

/**
 * The expanded card's height: half the chat area, or what the files, one line and the buttons need when that is
 * more. `files` is the height the files take; `scale` is the interface scale in percent.
 */
export function expandedHeight(area: number, files: number, scale: number): number {
  return Math.max(Math.round(area / 2), files + (CARD_MIN * scale) / 100);
}

/**
 * How tall the "/" list may be: from the card's top up to the chat area's, less 4 points. `foot` is the height of
 * everything under the list of messages, `above` how far down the foot's column the card starts (the waiting
 * messages). The list opens 8 points over the card, which the foot's own 8 points of top padding make up for.
 */
export function listRoom(area: number, foot: number, above: number): number | undefined {
  if (area <= 0 || foot <= 0) return undefined;
  return Math.max(0, area - foot + above - 4);
}
