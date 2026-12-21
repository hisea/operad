/**
 * Where the toolbar of the chat-style pages stands (the Inbox's right pane, an opened task, Chat, a project's
 * chat, a bot's chat and the pages with the steps strip): on the text column's 32 edge, by what is
 * seen at each end and not by its hover box. The bot form, the settings pages and Terminal keep their own.
 */

/** The toolbar's side padding, the same as the text column's page padding. */
export const TOOLBAR_SIDE = 32;
/** A back button's margin on the left: its chevron box, not its hover box, starts at the edge (its padding is 0 10 0 6). */
export const BACK_SHIFT = -6;
/** A borderless icon button's margin on the right end ("⋯", 30 wide): the three dots end at the edge, the hover circle hangs past it. */
export const ICON_END_SHIFT = -10;
/** The text column's widest. */
export const TEXT_COLUMN = 760;
/** The pane width from which the text is the centred column and no longer fills the pane less its padding. */
export const TEXT_FILL_BELOW = TEXT_COLUMN + 2 * TOOLBAR_SIDE;

/** A length of the design in points at the interface scale (percent), as the `--u` unit gives it. */
export function scaled(points: number, percent: number): number {
  return Math.round((points * percent) / 100);
}

/** The x, from the pane's left edge, where the text of the page starts: the padding, or the centred column when the pane is wider. */
export function textLeft(paneWidth: number): number {
  return Math.max(TOOLBAR_SIDE, (paneWidth - TEXT_COLUMN) / 2);
}

/** The x, from the pane's left edge, of the breadcrumb's first word and of a back button's chevron box. Wider than the text's fill the toolbar stays at the pane's edge. */
export function toolbarLeft(): number {
  return TOOLBAR_SIDE;
}

/** The x, from the pane's left edge, where the dots and a pill at the right end end. */
export function toolbarRight(paneWidth: number): number {
  return paneWidth - TOOLBAR_SIDE;
}

/** Whether the toolbar's ends line up with the text under it, in a pane this wide. */
export function linesUpWithText(paneWidth: number): boolean {
  return paneWidth < TEXT_FILL_BELOW;
}
