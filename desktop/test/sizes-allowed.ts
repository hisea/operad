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
  allow("editor.tsx", "marginRight: -10", TOOLBAR),
  allow("topics.tsx", "marginRight: -10", TOOLBAR),
  allow("pages.tsx", u("ml", -13), `${TOOLBAR} (narrow window)`),

  allow("chat.tsx", u("mx", -10), `${HANG}: the brief's fold`),
  allow("commandcard.tsx", u("mx", -8), `${HANG}: a task's line of the card, whose mark sits on the card's edge (boards Command*)`),
  allow("wiki.tsx", u("mx", -10), `${HANG}: a row of Linked from (board WikiLinks)`),
  allow("chat.tsx", u("ml", -8), `${HANG}: a run's fold`),
  allow("chat.tsx", u("mt", -4), `${HANG}: the line under a reply`),
  allow("chat.tsx", u("ml", -7), `${HANG}: the line under a reply`),
  allow("composer.tsx", "-ml-2", `${HANG}: the message field's plus`),
  allow("pages.tsx", u("ml", -4), `${HANG}: a task's fold`),
  allow("pages.tsx", u("my", -4), `${HANG}: a task's fold, which adds no height to its line`),

  allow("sidebargroup.tsx", u("ml", 22), BRANCH),
  allow("sidebargroup.tsx", u("pb", 1), BRANCH),
  allow("sidebargroup.tsx", u("mt", 1), BRANCH),
  allow("chat.tsx", "-ml-px", BRANCH),

  allow("keeprunning.tsx", u("mt", 22), "the FirstOpen boards: the dialog's buttons stand 22 under its words"),

  allow("setup.tsx", u("pt", 40), "the Setup board: the first run's page starts 40 under the sheet's top"),
  allow("agentcard.tsx", u("ml", 44), `${ICON}: the SetupNarrow board: a row's state starts under its name, after the 32 mark and the 12 gap`),

  allow("App.tsx", u("ml", -4), `${ICON}: the operad mark's drawing starts 4 inside its box`),
  allow("chain.tsx", u("pl", 26), `${ICON}: "All runs" starts after the 16 chevron slot and the 10 gap`),
  allow("pages.tsx", u("pl", 22), `${ICON}: a check's log starts under its reason, after the 14 icon and the 8 gap`),

  allow("terminal.tsx", "fontSize: font().size", "the Code size the person chose"),
  allow("pixelroom.tsx", "paddingHorizontal: side", "the sign grows with its pixel room: 10 at 2 times, as on board PixelGameRooms"),
  allow("pixelroom.tsx", "fontSize: size", "the sign grows with its pixel room: 13 at 2 times, never under 12"),
  allow("fonts-check.tsx", "fontSize: 20", "a test page that measures fonts, not a page of the app", 2),
  allow("fonts-check.tsx", "text-xl", "a test page that measures fonts, not a page of the app"),
  allow("fonts-check.tsx", "fontSize: size()", "a test page that measures fonts, not a page of the app"),
];

/** A pending entry that no board draws: a question for the owner. */
const ASKED = "not on a board: asked in the result";

/**
 * Pending exceptions: neither allowed for good nor in the table. Each names the
 * board place it comes from, or says that it is on none. Empty it as each is
 * decided; do not add to the table for one of these.
 */
export const PENDING: readonly Allowed[] = [

  allow("botform.tsx", u("mt", 30), "board BotSettingsEnd: 30 above the Remove card"),
  allow("commands.tsx", u("py", 7), "board CommandsWiki: 7 above and below a note found"),
  allow("terminal.tsx", u("px", 26), "board Terminal: 26 beside the screen"),
  allow("terminal.tsx", "gap-px", "board Terminal: 1 between the places of a new terminal"),
  allow("App.tsx", "gap-px", "board SidebarTree: 1 between sidebar items", 2),
  allow("ui.tsx", "mb-px", "board SidebarUpdateOutlined: 1 below the update row before Settings"),
  allow("wiki.tsx", "gap-px", "board Wiki and WikiSearch: 1 between the rows of the tree and of the notes found", 3),
  allow("App.tsx", "gap-[3px]", "board InboxRail: 3 between items of the closed sidebar", 2),
  allow("rooms.tsx", u("px", 40), "board PixelGameRooms: 40 beside the page of rooms"),
  allow("rooms.tsx", u("pt", 28), "board PixelGameRooms: 28 above the title"),
  allow("rooms.tsx", "columnGap: 40", "board PixelGameRooms: 40 between two rooms side by side"),
  allow("rooms.tsx", "rowGap: 28", "board PixelGameRooms: 28 between two rows of rooms"),
  allow("commandcard.tsx", u("gap", 3),"board CommandQueues: 3 between the squares of a queue's places"),
  allow("chat.tsx", u("ml", 102), "board TaskReview: a failed call's reason starts under its summary (92 and 10)"),
  allow("chat.tsx", u("mb", -2), "boards Chat, TaskReview: the speaker line pulls its words 2 toward it"),

  allow("chat.tsx", u("mt", -2), `${ASKED}; a failed call's reason stands close under its call (board TaskReview draws 1 above it)`),
  allow("ui.tsx", u("pl", 26), `${ASKED}; the start of the toolbar off the 32 edge (narrow window, Terminal)`),
  allow("ui.tsx", u("gap", 1), `${ASKED}; between the two halves of a failed step's bar`),
  // Boards Main, Project, TaskReview and others draw `margin:-12px 0 -8px` on the message input; whether such a
  // cancellation is an approved exception is the owner's question.
  allow("messagefield.tsx", u("mt", -12), "boards Main, TaskReview: margin -12 0 -8 cancels the message input's own padding (asked in the result)"),
  allow("botshell.tsx", `-${u("mt", 2)}`, `the bot page's column scroll starts 2 above the rows so the selected row's ring is whole (task 261223-ca3u; no board draws the scroll room)`),
  allow("botshell.tsx", `-${u("m", 2)}`, `the bot page's popover scroll starts 2 outside the rows so the selected row's ring is whole (task 261223-ca3u; no board draws the scroll room)`),
  allow("messagefield.tsx", u("mb", -8), "boards Main, TaskReview: margin -12 0 -8 cancels the message input's own padding (asked in the result)"),
  allow("panel.tsx", "pb-9", `${ASKED}; the clear margin of the menu bar window, room for the card's shadow`),
  allow("settings.tsx", u("m", 1), `${ASKED}; around each scale choice: 3 from its well's edge, 2 between choices`),
  allow("settings.tsx", `-${u("m", 6)}`, `${ASKED}; cancels the 6 around each font control, which makes their 12 gap`),
  allow("terminal.tsx", `-${u("m", 1)}`, `${ASKED}; cancels the 1 around each tab (with a gap instead, a tab wraps at 90 percent)`),
  allow("terminal.tsx", u("m", 1), `${ASKED}; around each terminal tab`, 2),
];
