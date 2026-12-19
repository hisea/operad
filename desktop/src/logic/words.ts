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
  review: "in review",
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
  brief: "Brief",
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
  active: "Active",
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

  // ADR 0002 D2: the desktop design's words (owner, 2026-12-17).
  themeLight: "Light",
  themeDark: "Dark",
  themePaper: "Paper",
  themePaperDark: "Paper dark",
  keepRunning: "Keep operad running on this computer?",
  keepRunningDetail:
    "Tasks and bots go on after you close the window, and start again when you log in. You can turn this off in System Settings.",
  // Pairing (Pair board): "Run `operad pair` on the computer with the server, then paste its link here."
  pairRun: "Run",
  pairCommand: "operad pair",
  pairHint: "on the computer with the server, then paste its link here.",
  cancel: "Cancel",
  back: "Back",

  // ADR 0002 D2: the desktop task view's words (owner, 2026-12-17, 2026-12-18).
  closeNotice: "A closed task cannot be opened again.",
  severityCritical: "critical",
  severityMajor: "major",
  severityMinor: "minor",
  severityNit: "nit",
  oneTaskWaits: "1 task waits for this",
  tasksWait: (count: number): string => `${count} tasks wait for this`,
  afterIt: "After it",
  review: "Review",
  noFindings: "no findings",
  orWriteAnswer: "Or write an answer",
  hideSidebar: "Hide sidebar",
  showSidebar: "Show sidebar",
  copy: "Copy",
  tryAgain: "Try again",
  messageAgent: (agent: string): string => `Message ${agent}…`,
  sentGoesOn: (agent: string): string => `Sent to ${agent}. The task goes on.`,
  sentWorkingAgain: (agent: string): string => `Sent to ${agent}. The task is working again.`,
  mergingStarts: (next: string): string => `Merging. When it is merged, ${next} starts.`,

  // ADR 0002 D2: the words of an agent's steps in a task's chat (owner, 2026-12-17).
  // "failed" at the end of a call is `failed` above.
  steps: (count: number): string => (count === 1 ? "1 step" : `${count} steps`),
  failedCount: (count: number): string => `${count} failed`,
  refusedCount: (count: number): string => `${count} refused`,
  refused: "refused",
  thinking: "Thinking",

  // ADR 0002 D2: the working line's action words (owner, 2026-12-19).
  reading: "Reading",
  searching: "Searching",
  editing: "Editing",
  running: "Running",

  // ADR 0002 D2: the settings page (owner, 2026-12-19).
  settings: "Settings",
  theme: "Theme",
  whenSystemLight: "When the system is light",
  whenSystemDark: "When the system is dark",
  notUsed: "Not used:",

  // ADR 0002 D2: phone words (owner, 2026-12-17 and 2026-12-18); "Settings" is above.
  unpair: "Unpair",
  connected: "Connected",

  // ADR 0002 D2: the context ring of a chat's message field (owner, 2026-12-19).
  contextUsed: "Context used",
} as const;

/** ADR 0002 D2: the tailnet node's words, from ios/Operad/Tailscale/TailnetWords.swift (owner, 2026-12-17). */
export const TAILNET_WORDS = {
  title: "Tailnet node",
  caption: "Runs the node in this app. It stops when the app goes to the background and starts again when you return.",
  logIn: "Log in",
  logOut: "Log out",
  stopped: "stopped",
  needsLogin: "needs login",
  running: "running",
  nodeOff: (host: string): string => `the tailnet node is off, so ${host} cannot be reached`,
  notRunning: "the tailnet node is not running",
} as const;

/** ADR 0002 D2: the lines that refuse a theme file, which name the theme's tokens. */
export const THEME_REFUSAL_WORDS = {
  nameNotLowercase: (name: string): string => `the name ${name} is not lowercase letters, digits and dashes`,
  notJson: "it is not JSON",
  notObject: "it is not a JSON object",
  notString: (key: string): string => `${key} is not a string`,
  extensionsNotObject: "$extensions is not an object",
  ownExtensionsNotObject: (extension: string): string => `$extensions.${extension} is not an object`,
  extendsNotBuiltIn: (base: string, builtIns: string): string => `extends ${base} is not ${builtIns}`,
  notAllowed: (path: string): string => `${path} is not allowed`,
  notGroup: (key: string): string => `${key} is not a group of the theme`,
  notObjectAt: (group: string): string => `${group} is not an object`,
  typeNot: (path: string, type: string): string => `${path}.$type is not ${type}`,
  notToken: (path: string): string => `${path} is not a token of the theme`,
  noValueMarker: (path: string): string => `${path} has no $value`,
  invalidValue: (path: string, shown: string, type: string): string => `${path}: ${shown} is not a ${type}`,
  noValue: (path: string): string => `${path} has no value`,
  loop: (chain: string): string => `${chain} is a loop`,
  namesNoToken: (path: string, value: string): string => `${path}: ${value} names no token`,
  otherGroup: (path: string, value: string): string => `${path}: ${value} is of another group`,
  missing: (path: string): string => `${path} is missing`,
  contrast: (text: string, on: string, ratio: string, min: number): string => `${text} on ${on} is ${ratio}:1, below ${min}:1`,
  noSuchTheme: (id: string, suffix: string): string => `${id}${suffix}: there is no such theme`,
} as const;
