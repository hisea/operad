// The only values outside the size tables that ./logic/sizes.test.ts lets past.
// `value` is the class name, or `property: number` for a style, and `count` is
// how often the file has it: one more use fails, and so does one fewer, so an
// entry goes when its value does. The fixed sizes (`size` in tokens.json) need
// no entry: they are widths and heights, which the check does not read.
import type { Allowed } from "./sizes";

const allow = (file: string, value: string, reason: string, count = 1): Allowed => ({ file: `app/${file}`, value, count, reason });
const u = (utility: string, points: number): string => `${utility}-[calc(var(--u)*${points})]`;

const HANG = "a borderless button hangs past an edge so its glyph sits on it";
const TOOLBAR = "the toolbar rule: a back or icon button hangs so its glyph ends on the toolbar's edge";
const BRANCH = "the sidebar's and a run list's branch line: its offset from the items";
const ICON = "an icon's offset";

/** Allowed for good. */
export const EXCEPTIONS: readonly Allowed[] = [
  allow("pages.tsx", "marginLeft: -6", TOOLBAR),
  allow("pages.tsx", "marginRight: -10", TOOLBAR),
  allow("topics.tsx", "marginRight: -10", TOOLBAR),
  allow("pages.tsx", u("ml", -13), `${TOOLBAR} (narrow window)`),

  allow("chat.tsx", u("mx", -10), `${HANG}: the brief's fold`),
  allow("chat.tsx", u("ml", -8), `${HANG}: a run's fold`),
  allow("chat.tsx", u("mt", -4), `${HANG}: the line under a reply`),
  allow("chat.tsx", u("ml", -7), `${HANG}: the line under a reply`),
  allow("composer.tsx", "-ml-2", `${HANG}: the message field's plus`),
  allow("pages.tsx", u("ml", -4), `${HANG}: a task's fold`),
  allow("pages.tsx", u("my", -4), `${HANG}: a task's fold, which adds no height to its line`),

  allow("sidebargroup.tsx", u("ml", 22), BRANCH),
  allow("sidebargroup.tsx", u("pb", 1), BRANCH, 2),
  allow("sidebargroup.tsx", u("mt", 1), BRANCH),
  allow("sidebargroup.tsx", u("pt", 1), `${BRANCH} (above a bot's topics)`),
  allow("sidebargroup.tsx", u("ml", 50), `${BRANCH} (a topic starts after its 50 wide branch)`),
  allow("chat.tsx", "-ml-px", BRANCH),

  allow("App.tsx", u("ml", -4), `${ICON}: the operad mark's drawing starts 4 inside its box`),
  allow("chain.tsx", u("pl", 26), `${ICON}: "All runs" starts after the 16 chevron slot and the 10 gap`),
  allow("pages.tsx", u("pl", 22), `${ICON}: a check's log starts under its reason, after the 14 icon and the 8 gap`),

  allow("terminal.tsx", "fontSize: font().size", "the Code size the person chose"),
  allow("fonts-check.tsx", "fontSize: 20", "a test page that measures fonts, not a page of the app", 2),
  allow("fonts-check.tsx", "text-xl", "a test page that measures fonts, not a page of the app"),
  allow("fonts-check.tsx", "fontSize: size()", "a test page that measures fonts, not a page of the app"),
];

/** A pending entry whose board already draws a table value: that task changes the app and removes it. */
const XS4W = "fixed by task 261220-xs4w";
/** A pending entry that no board draws: a question for the owner. */
const ASKED = "not on a board: asked in the result";

/**
 * Pending exceptions: neither allowed for good nor in the table. Each names the
 * board place it comes from, or says that it is on none. Empty it as each is
 * decided; do not add to the table for one of these.
 */
export const PENDING: readonly Allowed[] = [
  allow("chat.tsx", u("pt", 18), `boards Chat, TaskReview: the page column under the toolbar, now 16; ${XS4W}`, 2),
  allow("pages.tsx", u("pt", 18), `boards Project, TaskPending: the page column under the toolbar, now 16; ${XS4W}`, 2),
  allow("scheduled.tsx", u("pt", 18), `board ScheduledTask: the page column under the toolbar, now 16; ${XS4W}`),
  allow("ui.tsx", u("gap", 7), `board Pair: a field's label and the field, now 8; ${XS4W}`),
  allow("ui.tsx", u("px", 13), `board Pair: inside a field, now 12; ${XS4W}`),
  allow("ui.tsx", u("pr", 13), `board Terminal: the end of the toolbar, now 12; ${XS4W}`),
  allow("terminal.tsx", u("pr", 13), `board Terminal: the end of the tab bar, now 12; ${XS4W}`),
  allow("raised-check.tsx", "px-[13px]", `board DarkShadows: inside a pill (a test page), now 12; ${XS4W}`, 5),
  allow("taskchip.tsx", u("pl", 7), `board ChipCopy: inside a task chip, now 8; ${XS4W}`),
  allow("taskchip.tsx", u("px", 7), `board ChipCopy: inside a task chip, now 8; ${XS4W}`),
  allow("panel.tsx", "pb-[9px]", `board MenuBar: under a waiting row, now 8; ${XS4W}`),

  allow("botform.tsx", u("mt", 30), "board BotSettingsEnd: 30 above the Remove card"),
  allow("terminal.tsx", u("px", 26), "board Terminal: 26 beside the screen"),
  allow("terminal.tsx", "gap-px", "board Terminal: 1 between the places of a new terminal"),
  allow("App.tsx", "gap-px", "board SidebarTree: 1 between sidebar items", 2),
  allow("App.tsx", "gap-[3px]", "board InboxRail: 3 between items of the closed sidebar", 2),
  allow("chat.tsx", u("ml", 102), "board TaskReview: a failed call's reason starts under its summary (92 and 10)"),
  allow("chat.tsx", u("mb", -2), "boards Chat, TaskReview: the speaker line pulls its words 2 toward it"),

  allow("chat.tsx", u("mt", -2), `${ASKED}; a failed call's reason stands close under its call (board TaskReview draws 1 above it)`),
  allow("ui.tsx", u("pl", 26), `${ASKED}; the start of the toolbar off the 32 edge (narrow window, Terminal)`),
  allow("ui.tsx", u("gap", 1), `${ASKED}; between the two halves of a failed step's bar`),
  allow("chat.tsx", u("mt", -12), `${ASKED}; cancels the chat input's own padding, so it reaches the field's edge`),
  allow("chat.tsx", u("mb", -8), `${ASKED}; cancels the chat input's own padding, so it reaches the field's edge`),
  allow("composer.tsx", u("mt", -12), `${ASKED}; cancels the message input's own padding, so it reaches the field's edge`),
  allow("composer.tsx", u("mb", -8), `${ASKED}; cancels the message input's own padding, so it reaches the field's edge`),
  allow("panel.tsx", "pb-9", `${ASKED}; the clear margin of the menu bar window, room for the card's shadow`),
  allow("panel.tsx", "paddingLeft: 96", `${ASKED}; an agent's note starts under its bar (the 88 name column and the 8 gap)`),
  allow("settings.tsx", u("m", 1), `${ASKED}; around each scale choice: 3 from its well's edge, 2 between choices`),
  allow("settings.tsx", `-${u("m", 6)}`, `${ASKED}; cancels the 6 around each font control, which makes their 12 gap`),
  allow("terminal.tsx", `-${u("m", 1)}`, `${ASKED}; cancels the 1 around each tab (with a gap instead, a tab wraps at 90 percent)`),
  allow("terminal.tsx", u("m", 1), `${ASKED}; around each terminal tab`, 2),
];
