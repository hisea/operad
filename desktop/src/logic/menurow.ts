// The highlight of a row or a small button that stands on a `menu` ground: a menu, a popover, a dialog, a phone's sheet
// (owner, 2026-12-23). `fill` is nearly `menu`'s colour, so these are `ink` over the ground, which works in every theme.
// The grey `weak` and the blue `now` fall under 4.5:1 on the highlight in some themes, so text steps up with the row.
// `test/logic/menu-contrast.test.ts` measures all of it.

/** The row the keyboard or the choice is on. */
export const MENU_ON = "bg-ink/10";
/** A row only under the mouse, where the app knows that itself. */
export const MENU_NEAR = "bg-ink/6";
/** A row only under the mouse. */
export const MENU_HOVER = `hover:${MENU_NEAR}`;

/** A menu's item, which the keyboard is on while it has the focus. */
export const MENU_ITEM = `${MENU_HOVER} focus:bg-ink/10`;
/** A button the keyboard reaches by Tab or the arrows. */
export const MENU_BUTTON = `${MENU_HOVER} focus-visible:bg-ink/10`;
/** A row whose list says which one is chosen while the keyboard is elsewhere (in a search field). */
export const menuRow = (on: boolean): string => (on ? MENU_ON : MENU_HOVER);

/** Grey text in a row of `menuRow`: `mid` on the chosen one. */
export const menuWeak = (on: boolean): string => (on ? "text-mid" : "text-weak");
/** Grey text in a `MENU_ITEM` row, which has the class `group`. */
export const ITEM_WEAK = "text-weak group-focus:text-mid";
/** Grey text in a `MENU_BUTTON` row, which has the class `group`. */
export const BUTTON_WEAK = "text-weak group-focus-visible:text-mid";
/** The marked letters in a row of `menuRow` with the class `group`: blue, and underlined `ink` while the row is highlighted. */
export const menuMark = (on: boolean): string => (on ? "text-ink underline" : "text-now group-hover:text-ink group-hover:underline");
