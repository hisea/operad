/**
 * Every word a person sees in the app, in one place. The first group is ADR
 * 0002 D2's; the second holds the words the app needs that D2 does not name,
 * waiting for the owner's agreement (listed in the task's result).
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

  // Not in D2: for the owner to approve.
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

  // The menu bar's usage rows (not in D2: for the owner to approve).
  left: "left",
  resetsIn: "resets in",
  lastRead: "read",
  ago: "ago",
  notCurrent: "Not current",
  noNumbers: "no numbers yet",

  // The Terminal page (the page's name is the owner's, 2026-12-16; the rest is for the owner to approve).
  terminal: "Terminal",
  newTerminal: "New terminal",
  command: "Command",
  shell: "Login shell",
  home: "Home folder",
  closeTerminal: "Close terminal",
  ended: "ended",
  exitCode: "exit code",
} as const;
