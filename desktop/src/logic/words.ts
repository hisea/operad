/**
 * Every word a person sees in the app, in one place: ADR 0002 D2's words, as
 * the owner approved them on 2026-12-17.
 */
import type { TaskState, TaskStep } from "../api/operad-api";

/** A task's five states (D2). */
export const STATE_WORDS: Readonly<Record<TaskState, string>> = {
  queued: "Queued",
  working: "Working",
  pending: "Pending",
  done: "Done",
  closed: "Closed",
};

/** The steps of ADR 0002 D5, shown beside a working task. */
export const STEP_WORDS: Readonly<Record<TaskStep, string>> = {
  prepare: "Preparing",
  work: "Working",
  check: "Running checks",
  merge: "Merging",
};

export const WORDS = {
  // ADR 0002 D2: nouns and actions.
  bots: "Bots",
  bot: "Bot",
  projects: "Projects",
  project: "Project",
  chat: "Chat",
  tasks: "Tasks",
  task: "Task",
  queue: "Queue",
  inbox: "Inbox",
  model: "Model",
  report: "Report",
  done: "Done",
  close: "Close",
  moveToFront: "Move to front",
  runChecksAgain: "Run checks again",

  // ADR 0002 D2: pairing, the chat and inbox controls.
  agent: "Agent",
  server: "Server",
  thisComputer: "This computer",
  pair: "Pair",
  pairingLink: "Pairing link",
  address: "Address",
  token: "Token",
  send: "Send",
  answer: "Answer",
  yes: "Yes",
  no: "No",
  answered: "Answered",
  noLongerOpen: "No longer open",
  confirmDone: "Done anyway",
  checks: "Checks",
  passed: "passed",
  failed: "failed",
  openApp: "Open operad",
  openLink: "Open the link",
  quit: "Quit operad",
  restartToUpdate: "Restart to update",
  reconnecting: "Reconnecting…",
  empty: "Nothing here",
  allTasks: "All",
  you: "You",

  // ADR 0002 D2: the menu bar's usage rows.
  left: "left",
  resetsIn: "resets in",
  lastRead: "read",
  ago: "ago",
  notCurrent: "Not current",
  noNumbers: "no numbers yet",

  // ADR 0002 D2: the Terminal page.
  terminal: "Terminal",
  newTerminal: "New terminal",
  command: "Command",
  shell: "Login shell",
  home: "Home folder",
  closeTerminal: "Close terminal",
  ended: "ended",
  exitCode: "exit code",
} as const;

/**
 * NOT APPROVED YET: words from the design's boards (desktop/design/boards,
 * 2026-12-17) that are not in ADR 0002 D2's lists. The owner settles them
 * after the pages are built; until then every one of them is here and
 * nowhere else.
 */
export const NEW_WORDS = {
  // The built-in themes' names (desktop/themes/*.tokens.json hold them too).
  themeLight: "Light",
  themeDark: "Dark",
  themePaper: "Paper",
  themePaperDark: "Paper dark",
  // First open (FirstOpen board).
  keepRunning: "Keep operad running on this computer?",
  keepRunningDetail:
    "Tasks and bots go on after you close the window, and start again when you log in. You can turn this off in System Settings.",
  // Pairing (Pair board): "Run `operad pair` on the computer with the server, then paste its link here."
  pairRun: "Run",
  pairCommand: "operad pair",
  pairHint: "on the computer with the server, then paste its link here.",
  // Done's confirmation (Main board).
  cancel: "Cancel",
  // The narrow window's way back to the list (Narrow board; an accessibility label).
  back: "Back",
} as const;
