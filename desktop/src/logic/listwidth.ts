/**
 * The width of the list beside the sheet (the Inbox, a project's or a bot's
 * tasks): its limits, how a drag and the keys move it, and the value kept in
 * `desktop.json` as `listWidth`. One width for every page with such a list.
 */

/** The narrowest list (`InboxDrag`). */
export const LIST_MIN = 260;
/** The widest list in a window that has the room. */
export const LIST_MAX = 420;
/** The width the list begins with and returns to (`--size-list-column`). */
export const LIST_DEFAULT = 316;
/** What one arrow key moves the edge by. */
export const LIST_STEP = 16;
/** What the sheet keeps for its toolbar's buttons, whatever the list takes. */
export const SHEET_MIN = 360;
/** The sheet's margin on the right (8) and its two border lines (1 each) beside the list and the sidebar. */
const SHEET_FRAME = 10;

type SettingsFile = Record<string, unknown>;

function parsed(text: string | undefined): SettingsFile {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as SettingsFile;
  } catch {
    // Not JSON: no saved width.
  }
  return {};
}

/** The saved width is applied only while the person has not chosen one: a late read of the file never undoes a drag. */
export class ListWidthLoad {
  private chosen = false;

  /** The person chose a width. */
  choose(): void {
    this.chosen = true;
  }

  /** The saved width to apply, or undefined when a chosen one already won. */
  loaded(saved: number): number | undefined {
    return this.chosen ? undefined : saved;
  }
}

/** The widest the list may be in a window `windowWidth` wide with a sidebar `sidebarWidth` wide: 420, or less when the sheet would keep less than its minimum; never under 260. */
export function listMax(windowWidth: number, sidebarWidth: number): number {
  const room = windowWidth - sidebarWidth - SHEET_FRAME - SHEET_MIN;
  return Math.max(LIST_MIN, Math.min(LIST_MAX, Math.floor(room)));
}

/** `width` brought into 260 to `max`; a width that is not a number is the default. */
export function clampListWidth(width: number, max: number = LIST_MAX): number {
  if (!Number.isFinite(width)) return Math.min(LIST_DEFAULT, Math.max(LIST_MIN, max));
  return Math.min(Math.max(Math.round(width), LIST_MIN), Math.max(LIST_MIN, max));
}

/** The width saved in the file: in range when it was out of range, the default when missing or not a number. */
export function listWidthOf(text: string | undefined): number {
  const value = parsed(text).listWidth;
  if (typeof value !== "number") return LIST_DEFAULT;
  return clampListWidth(value);
}

/** The file's text with the list width in it, every other key kept. */
export function withListWidth(text: string | undefined, width: number): string {
  return `${JSON.stringify({ ...parsed(text), listWidth: clampListWidth(width) }, null, 2)}\n`;
}

/** The width a drag gives: where the list was when it began, moved by how far the pointer went. */
export function draggedWidth(start: number, moved: number, max: number): number {
  return clampListWidth(start + moved, max);
}

/** What a key does to the edge: the new width, or undefined when the key is not the edge's. */
export function keyedWidth(width: number, key: string, max: number): number | undefined {
  if (key === "ArrowLeft") return clampListWidth(width - LIST_STEP, max);
  if (key === "ArrowRight") return clampListWidth(width + LIST_STEP, max);
  if (key === "Enter") return clampListWidth(LIST_DEFAULT, max);
  return undefined;
}
