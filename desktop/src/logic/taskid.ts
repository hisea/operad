// A task's id outside a chat is a small pill that copies it (owner, 2026-12-19,
// boards TaskId and TaskIdDark). What is not drawing: the second the check mark
// stands (on a clock handed in, so a test moves it), whether a failed copy shows
// it, and where an id stands in a line of text.

import { svgColor } from "./icons";
import { MOTION_MS } from "./motion";

/** How long the check mark stands before the id after a copy. */
export const COPIED_MS = MOTION_MS.copyStays;

/** What a clipboard write came to (nsh's `ClipboardWrite`): `requested` is a platform that does not say. */
export type CopyResult = "written" | "failed" | "requested";

/** The clock the mark runs on: the app's timers, or a test's. */
export interface Timers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
}

export interface CopyMark {
  /** Shows the mark for a second; shown already, the second starts again. */
  readonly show: () => void;
  /** Takes the mark away at once (the pill is gone). */
  readonly hide: () => void;
}

/** The check mark's second: `onChange(true)` when it shows, `onChange(false)` a second after the last `show`. */
export function copyMark(timers: Timers, onChange: (shown: boolean) => void, ms: number = COPIED_MS): CopyMark {
  let handle: unknown;
  let pending = false;
  const stop = (): void => {
    if (pending) timers.clear(handle);
    pending = false;
  };
  return {
    show: () => {
      stop();
      onChange(true);
      pending = true;
      handle = timers.set(() => {
        pending = false;
        onChange(false);
      }, ms);
    },
    hide: () => {
      stop();
      onChange(false);
    },
  };
}

/** Copies the full id and shows the mark; when the copy fails (the clipboard says so or throws) the mark is not shown, and one an earlier copy left standing goes at once. */
export async function copyId(id: string, write: (text: string) => Promise<CopyResult>, mark: CopyMark): Promise<boolean> {
  let result: CopyResult;
  try {
    result = await write(id);
  } catch {
    mark.hide();
    return false;
  }
  if (result === "failed") {
    mark.hide();
    return false;
  }
  mark.show();
  return true;
}

/** The screen reader's label of a pill: the word Copy and the id. */
export function copyLabel(copy: string, id: string): string {
  return `${copy} ${id}`;
}

/** A task's id (261217-xpwm) or a link of a chain (261217-xpwm-3). */
const ID = /\b\d{6}-[a-z0-9]{4}(?:-\d+)?\b/g;

export type LinePart = { readonly text: string } | { readonly id: string };

/** A line of text cut where it names a task by its id: the words, and each id for a pill. */
export function lineParts(line: string): readonly LinePart[] {
  const parts: LinePart[] = [];
  let from = 0;
  for (const found of line.matchAll(ID)) {
    const at = found.index ?? 0;
    if (at > from) parts.push({ text: line.slice(from, at) });
    parts.push({ id: found[0] });
    from = at + found[0].length;
  }
  if (from < line.length) parts.push({ text: line.slice(from) });
  return parts;
}

export type IdFit = "pending" | "fits" | "none";

// Which ids of a line are drawn. `natural` is the width of each id's pill, as it was
// measured once (0 until it was); `width` is the line's. An id is drawn when it and the ids before
// it fit together (the words around them take what is left, down to nothing). Whether one fits depends
// only on these widths, never on whether it is drawn now, so a line never flickers. `pending` is before
// the line or a pill was measured.
export function idFits(natural: readonly number[], width: number): readonly IdFit[] {
  let used = 0;
  let closed = false;
  return natural.map((own) => {
    if (closed) return "none";
    if (width <= 0 || own <= 0) return "pending";
    used += own;
    if (used > width) {
      closed = true;
      return "none";
    }
    return "fits";
  });
}

/** The board's check mark: 2.4 line on the 24 grid, shown at 12, drawn in `color` (the theme's `ok`; the id beside it stays `ink`). */
export function checkMarkSource(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${svgColor(color)}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
