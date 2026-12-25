/**
 * Every word a person sees in the app, in one place, by language: ADR 0002
 * D2's words, as the owner approved them (English, 2026-12-17 to 2026-12-19)
 * and the Chinese of docs/backlog/i18n.md. `en` and `zh-Hans` have the same
 * keys: a key missing in one does not compile. A line with numbers or names is
 * a function per language, and a sentence English builds from pieces is one
 * whole sentence per language.
 *
 * `WORDS`, `STATE_WORDS` and `STEP_WORDS` read the language in use at each
 * read, so a view that reads a word inside its own reactive scope follows a
 * change of language at once. The app gives its language signal with
 * `wordsFrom` (app/language.ts); logic tests run in English until they set a
 * language.
 */
import type { TaskState, TaskStep } from "../api/operad-api";

/** The languages the app is in. */
export type Language = "en" | "zh-Hans";

/** A short time span ahead or behind, by the units it has (a unit left out is not said). */
export interface SpanParts {
  readonly days?: number;
  readonly hours?: number;
  readonly minutes?: number;
}

/** A length of time, by the units it has (a unit left out is not said). */
export interface DurationParts {
  readonly hours?: number;
  readonly minutes?: number;
  readonly seconds?: number;
}

const resetsInEn = (span: string): string => `resets in ${span}`;
const resetsInZh = (span: string): string => `${span}后重置`;

const en = {
  // A task's five states (D2).
  states: { queued: "Queued", working: "Working", pending: "Pending", done: "Done", closed: "Closed" } satisfies Record<TaskState, string>,
  // The steps of ADR 0002 D5, shown beside a working task.
  stepNames: { prepare: "Preparing", work: "Working", check: "Running checks", merge: "Merging", review: "in review" } satisfies Record<TaskStep, string>,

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
  connected: "Connected",
  unpair: "Unpair",
  pairingLink: "Pairing link",
  address: "Address",
  token: "Token",
  send: "Send",
  answer: "Answer",
  yes: "Yes",
  no: "No",
  /** The line of a question that is over: `Answered: yes`, `Answered`, or `No longer open`. */
  questionEnded: (answered: boolean, answer: string | undefined): string =>
    answered ? (answer === undefined ? "Answered" : `Answered: ${answer}`) : "No longer open",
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
  inboxEmpty: "Nothing waits for you",
  active: "Active",
  you: "You",

  // ADR 0002 D2: the menu bar's usage rows.
  /** `5h 60% left · resets in 2h 5m`: the window's name, its share left and, when known, the time to its reset. */
  usageLine: (name: string, percent: number, reset: string | undefined): string =>
    `${name} ${percent}% left${reset === undefined ? "" : ` · ${resetsInEn(reset)}`}`,
  /** `resets in 2h 5m`: the same words alone. */
  resetsInLine: resetsInEn,
  /** The heading row over the usage rows. */
  resetsIn: "resets in",
  /** `Not current, read 5m ago`: a row whose numbers are old. */
  notCurrentRead: (span: string): string => `Not current, read ${span} ago`,
  /** `5m ago`, in the Tasks list. */
  agoLine: (span: string): string => `${span} ago`,
  /** A short time span ahead or behind, as one text: `45m`, `2h 5m`, `3d 4h`. */
  spanText: (parts: SpanParts): string =>
    [
      parts.days === undefined ? undefined : `${parts.days}d`,
      parts.hours === undefined ? undefined : `${parts.hours}h`,
      parts.minutes === undefined ? undefined : `${parts.minutes}m`,
    ]
      .filter((part) => part !== undefined)
      .join(" "),
  /** A length of time (how long a reply or a check took), as one text: `48s`, `3m 48s`, `1h 5m`. */
  durationText: (parts: DurationParts): string =>
    [
      parts.hours === undefined ? undefined : `${parts.hours}h`,
      parts.minutes === undefined ? undefined : `${parts.minutes}m`,
      parts.seconds === undefined ? undefined : `${parts.seconds}s`,
    ]
      .filter((part) => part !== undefined)
      .join(" "),
  /** A length of time under half a second. */
  underSecond: "<1s",
  /** What a reply used: `86k tokens` (`amount` is `86k`, `count` the number). */
  tokenCount: (amount: string, count: number): string => `${amount} ${count === 1 ? "token" : "tokens"}`,
  /** `Not current: grok is not logged in`: why a row's numbers are not current. */
  notCurrentLine: (reason: string): string => `Not current: ${reason}`,
  noNumbers: "no numbers yet",
  /** The menu's first row: `Inbox`, or `Inbox (3)`. */

  // ADR 0002 D2: the Terminal page.
  terminal: "Terminal",
  newTerminal: "New terminal",
  command: "Command",
  shell: "Login shell",
  home: "Home folder",
  closeTerminal: "Close terminal",
  /** `ended`, or `ended (exit code 1)`. */
  endedLine: (exitCode: number | undefined): string => (exitCode === undefined ? "ended" : `ended (exit code ${exitCode})`),
  /** The name of a terminal's close button: `Close terminal main`. */
  closeTerminalNamed: (name: string): string => `Close terminal ${name}`,

  // ADR 0002 D2: the desktop design's words (owner, 2026-12-17).
  themeLight: "Light",
  themeDark: "Dark",
  themePaper: "Paper",
  themePaperDark: "Paper dark",
  keepRunning: "Keep operad running on this computer?",
  keepRunningDetail:
    "Tasks and bots go on after you close the window, and start again when you log in. You can turn this off in System Settings.",
  /** Pairing (Pair board); the command between backticks is shown as code. */
  pairLine: "Run `operad pair` on the computer with the server, then paste its link here.",
  cancel: "Cancel",
  back: "Back",
  /** The name of a back button: `Back: Inbox`. */
  backTo: (label: string): string => `Back: ${label}`,
  /** Parts of one line, `Working, in review`. */
  joined: (parts: readonly string[]): string => parts.join(", "),
  /** The reason a Done goes past failed checks, when the server gives none. */
  checksFailed: "Checks failed",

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
  /** The result of a review with findings: `1 finding`, `2 findings`. */
  findingsCount: (count: number): string => `${count} ${count === 1 ? "finding" : "findings"}`,
  /** The names of the four built-in steps (owner, 2026-12-20). */
  kindCode: "Code",
  kindCheck: "Checks",
  kindReview: "Review",
  kindMerge: "Merge",
  orWriteAnswer: "Or write an answer",
  hideSidebar: "Hide sidebar",
  showSidebar: "Show sidebar",
  copy: "Copy",
  copied: "Copied",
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

  // ADR 0002 D2: the words of a chain (owner, 2026-12-19). A kind's name is the project's own.
  waitingForYou: "waiting for you",
  waitingForPlace: "waiting for a place",
  waitingForApproval: (kind: string): string => `waiting for you to approve the ${kind} link`,
  waitingForAcceptance: "waiting for you to accept the task",
  secondTime: "second time",
  failedTimes: (count: number): string => `failed ${count} times`,
  sentBack: (count: number): string => `sent back ${count} ${count === 1 ? "time" : "times"}`,
  approvedByYou: "approved by you",

  // ADR 0002 D2: the settings page (owner, 2026-12-19).
  settings: "Settings",
  language: "Language",
  followSystem: "Follow the system",
  english: "English",
  simplifiedChinese: "简体中文",
  theme: "Theme",
  fonts: "Fonts",
  whenSystemLight: "When the system is light",
  whenSystemDark: "When the system is dark",
  transparency: "Transparency",
  transparencyLine: "How much of what is behind the window shows through the sidebar.",
  /** ADR 0002 D2: the switch of the pixel pictures of bots (owner, 2026-12-24). */
  botAvatar: "Bot Avatar",
  /** ADR 0002 D2: the switch of the pixel rooms of projects (owner, 2026-12-24). */
  pixelRooms: "Pixel rooms",
  /** ADR 0002 D2: Settings > App icon (owner, 2026-12-21); its choices are the theme names. */
  appIcon: "App icon",
  /** ADR 0002 D2: opening a task's folder in an editor (owner, 2026-12-23). */
  openInEditor: "Open in editor",
  folderElsewhere: "The folder is on another machine",
  editor: "Editor",
  editorLine: "A task's folder opens in this app.",
  otherApp: "Other app…",
  themeFiles: "Theme files",
  importTheme: "Import a theme…",
  remove: "Remove",
  /** The line under a theme that is not used, with its reason. */
  notUsed: (reason: string): string => `Not used: ${reason}`,
  themeFileHint: "A .tokens file or a VS Code theme. It is checked before it is used.",
  vsCodeTheme: "VS Code theme",
  fontInterface: "Interface",
  fontReading: "Reading",
  fontCode: "Code",
  fontInterfaceHint: "Lists, buttons and menus",
  fontReadingHint: "Titles, questions and chat text",
  fontCodeHint: "Code, commands and the terminal",
  size: "Size",
  smaller: "Smaller",
  larger: "Larger",
  weight: "Weight",
  weightLight: "Light",
  weightRegular: "Regular",
  weightMedium: "Medium",
  weightSemibold: "Semibold",
  useThemeFonts: "Use the theme's fonts",
  interfaceScale: "Interface scale",
  textAndSpacing: "Text and spacing together",
  sample: "Sample",
  /** The ring of a chat's message field: `Context used: 38%`. */
  contextUsed: (percent: number): string => `Context used: ${percent}%`,
  // The settings page's Tailnet section.
  tailnet: "Tailnet",
  tailnetNode: "Tailnet node",
  /** The switch's caption: `computer` is "This computer", or the paired computer's name as the app shows it. */
  tailnetCaption: (computer: string): string => `${computer} joins your tailnet as a device of its own, so the phone reaches it away from home.`,
  tailnetLoginOpens: "The login page opens in the browser.",
  tailnetName: "Name",
  // The node's state and its two buttons (owner, 2026-12-20). Not the working line's "Running".
  tailnetLogIn: "Log in",
  tailnetLogOut: "Log out",
  tailnetNeedsLogin: "Needs login",
  tailnetRunning: "Running",
  tailnetStopped: "Stopped",
  // The phone's own node (ADR 0002 D2, approved in advance for the phone line, owner, 2026-12-20).
  tailnetPhoneCaption: "Runs the node in this app. It stops when the app goes to the background and starts again when you return.",
  // The line of a request to a tailnet address while the node is off: `host` is the address's host.
  tailnetNodeOff: (host: string): string => `the tailnet node is off, so ${host} cannot be reached`,
  tailnetNotRunning: "the tailnet node is not running",
  // Pair: the camera's line, and why a code the camera read is not a pairing link.
  scanLine: "Scan the code `operad pair` shows.",
  scanNotLink: "this is not a link",
  scanNotOperad: "this is not an operad:// link",
  scanNotPairing: "this link does not point at pairing",
  scanNoAddress: "the address is missing",
  scanBadAddress: "the address must be http or https with a host",
  streamTooLarge: "an event of the stream is larger than 16 MiB",
  plainHttp: "Plain HTTP works only for an address on this network: a private IP address, a .local name or a name without a dot. Use https for this address.",
  scanNoToken: "the token is missing",

  // ADR 0002 D2: the New bot page and a bot's settings (owner, 2026-12-20). "Name", "Cancel", "Remove", "Settings", "Agent" and "Model" are the words above.
  newBot: "New bot",
  askBot: (name: string): string => `Ask ${name}`,
  askABot: "Ask a bot",
  aboutProject: (name: string): string => `About ${name}: `,
  noTaskYet: "No task yet",
  askForFirstTask: "Tasks are opened by your bots. Ask one to open the first task.",
  makeBotFirst: "Tasks are opened by your bots. Make a bot first.",
  effort: "Effort",
  defaultChoice: "Default",
  access: "Access",
  accessAsk: "Ask first",
  accessAskLine: "Reads files and runs read-only commands. Asks before it writes.",
  accessEdits: "Edit its folder",
  accessEditsLine: "Reads and writes files in its own folder. Asks before a command.",
  accessFull: "Full access",
  accessFullLine: "Does everything that is not forbidden, without asking.",
  // The line under Access of an agent that carries only full access; `agent` is the agent's own name.
  onlyFull: (agent: string): string => `${agent} works only with full access.`,
  // The lines of any other dimmed agent and level; `level` is the level's own word.
  noBotAccess: (agent: string, level: string): string => `${agent} does not support this bot's access, "${level}".`,
  noAccess: (agent: string, level: string): string => `${agent} does not support "${level}".`,
  folder: "Folder",
  changeFolder: "Change…",
  skills: "Skills",
  findSkill: "Find a skill",
  addFolder: "Add a folder…",
  create: "Create",
  newChatLine: "Changing the agent keeps the chat going. The bot keeps its memory and is given the recent messages.",
  removeBotLine: "Remove this bot? Its folder stays on this computer.",
  nameTaken: "A bot with this name exists.",
  folderTaken: "Another bot uses this folder.",
  // The refusal of an agent the computer does not have; `agent` is the agent's own name.
  notInstalled: (agent: string): string => `${agent} is not installed on this computer.`,
  // ADR 0002 D2: the scheduled tasks (owner, 2026-12-20; the words marked * are new and wait for the owner).
  scheduled: "Scheduled",
  paused: "Paused",
  pause: "Pause",
  /** *Going on after a pause. */
  resume: "Resume",
  /** ADR 0002 D2 (owner, 2026-12-20): the button that opens a run now, and the line beside it while it is disabled. */
  runNow: "Run now",
  lastRunWorking: "The last run is still working.",
  earlierRuns: "Earlier runs",
  allRuns: (count: number): string => `All ${count} runs`,
  failedRuns: (count: number): string => `${count} failed`,
  everyDayAt: (time: string): string => `Every day at ${time}`,
  weekdaysAt: (time: string): string => `Weekdays at ${time}`,
  /** `Every Monday at 08:00`, `Every Monday, Wednesday at 18:30`. */
  everyDaysAt: (days: readonly string[], time: string): string => `Every ${days.join(", ")} at ${time}`,
  /** *An old rule that repeats at an interval: `Every 2 hours`, `Every day`. */
  everyUnit: (count: number, unit: "day" | "hour" | "minute" | "second"): string => (count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`),
  /** *A rule that runs once. */
  onceAt: (when: string): string => `Once at ${when}`,
  nextLine: (when: string): string => `Next: ${when}`,
  /** `tomorrow at 09:00`. */
  dayAt: (day: string, time: string): string => `${day} at ${time}`,
  tomorrow: "tomorrow",
  /** *The word for the same day. */
  today: "today",

  // ADR 0002 D2: the message field of a bot's chat, files and Stop (not yet approved by the owner). "Send" and "Remove" are the words above.
  addFile: "Add a file",
  // The line on the corner of every message field (owner, 2026-12-22).
  expandMessageBox: "Expand the message box",
  collapseMessageBox: "Collapse the message box",
  stop: "Stop",
  jumpLatest: "Jump to the latest",
  jumpLatestNew: "Jump to the latest, new messages below",
  uploading: "uploading…",
  tooLarge: "Too large, 25 MB at most",
  // The size of a file: its amount and its unit, B, KB or MB.
  fileSize: (amount: string, unit: "B" | "KB" | "MB"): string => `${amount} ${unit}`,

  // ADR 0002 D2: a bot's question to add a project (the first four owner, 2026-12-20; the last, not yet approved). "Folder", "Agent", "Remove" and "Cancel" are the words above.
  addProjectQuestion: "Add this project?",
  testCommand: "Test command",
  add: "Add",
  dontAdd: "Don't add",
  removeProjectLine: "Remove this project? Its folder stays on this computer.",
  // ADR 0002 D2: the choice of a command question in a bot's chat (owner, 2026-12-23).
  allowAllInChat: "Allow all in this chat",
  // ADR 0002 D2: the other choices of a command question and of a question about a send (owner, 2026-12-23).
  allowOnce: "Allow once",
  dontAllow: "Don't allow",
  sendOnce: "Send once",
  // ADR 0002 D2: the waiting messages, the menu on the model's name and "/" in a bot's chat (owner, 2026-12-20, approved in advance). "Send", "Cancel", "Close", "Model", "Effort", "Access", "Default" and "Context used" are the words above.
  edit: "Edit",
  withdraw: "Withdraw",
  save: "Save",
  queuedCount: (count: number): string => `${count} queued`,
  sentWhenReplyEnds: "Sent when this reply ends",
  commands: "Commands",
  chooseModel: "Choose the model",
  chooseEffort: "Choose the effort",
  select: "Select",
  confirm: "Confirm",
  newChat: "New chat",
  // ADR 0002 D2 (owner, 2026-12-20): the placeholder and the screen-reader name of the search field of the model list.
  searchModels: "Search models",
  // ADR 0002 D2: a bot's topics (owner, 2026-12-20). "Closed", "Cancel" and "Save" are the words above.
  topics: "Topics",
  newTopic: "New topic",
  allTopics: "All topics",
  rename: "Rename",
  closeTopic: "Close topic",
  openAgain: "Open again",
  fromTelegram: "From Telegram",
  /** The group of the open topics on the All topics page. */
  openTopics: "Open",
  /** A bot's own chat beside its topics. */
  mainChat: "Main",
  /** The line of a new topic's empty page, with the bot's name. */
  topicLine: (bot: string): string => `A topic is a chat of its own. ${bot} keeps the same memory and tools in every topic.`,
  // ADR 0002 D2 (owner, 2026-12-21): the card under a reply of a bot's chat whose context reached 75% or 90%.
  memoryHintSave: "Save what matters before the chat is compacted.",
  memoryHintSoon: "The chat will be compacted soon.",
  saveMemory: "Save memory",
  saveMemoryRefused: "Only a bot's chat has a memory to save.",
  // ADR 0002 D2 (owner, 2026-12-21; English words for reflecting approved by the owner 2026-12-22, phone boards BotMemory and BotReview).
  memory: "Memory",
  reviewAutomatically: "Reflect automatically",
  reviewAutomaticallyLine: "Reflecting reads the recent chats and proposes what to remember. At most 4 times a day.",
  reviewCommandLine: "Read the recent chats and propose what to remember.",
  reviewNow: "Reflect now",
  // ADR 0002 D2: Dreaming is the name the owner gave (2026-12-22); its line and its button, owner, 2026-12-22.
  dreaming: "Dreaming",
  dreamingLine: "Once a night at 03:30, Dreaming looks at the bot's memory and proposes how to tidy it.",
  dreamNow: "Dream now",
  // ADR 0002 D2: the card of /queues, /today and /doctor (owner, 2026-12-22, boards Command* and Phone*).
  queuesCommandLine: "Show the queues and what waits in them",
  todayCommandLine: "Show what happened today",
  doctorCommandLine: "Check the server and what it connects to",
  // ADR 0002 D2: the card of /usage (owner, 2026-12-22, boards CommandUsage and PhoneUsage).
  usageCommandLine: "Show what is left of each plan",
  limitReached: "Limit reached",
  /** `Codex Weekly limit reached`, beside the command: the plan and its window. */
  limitReachedNamed: (window: string): string => `${window} limit reached`,
  onlyYouSeeThis: "Only you see this",
  /** `2 of 3 places taken`: what a screen reader says of a queue's squares. */
  placesTaken: (used: number, places: number): string => `${used} of ${places} places taken`,
  moreRows: (count: number): string => `${count} more`,
  /** `Queue pi`: the queue of a task that stands in another one for its checks. */
  queueNamed: (name: string): string => `Queue ${name}`,
  queuedWaiting: "Queued, waiting",
  asksQuestion: "asks a question",
  openedToday: "Opened today",
  waitingHeading: "Waiting for you",
  mergedToday: "Merged today",
  sentBackMost: "Sent back most",
  sentBackTimes: (times: number): string => (times === 1 ? "sent back 1 time" : `sent back ${times} times`),
  noProblems: "No problems",
  problemCount: (count: number): string => (count === 1 ? "1 problem" : `${count} problems`),
  checkOk: "OK",
  checkProblem: "Problem",
  database: "Database",
  telegram: "Telegram",
  tailscale: "Tailscale",
  disk: "Disk",
  upFor: (span: string): string => `up ${span}`,
  noErrors: "No errors",
  readyCount: (count: number): string => `${count} ready`,
  runningCount: (count: number): string => `${count} running`,
  foldersFound: (count: number): string => (count === 1 ? "1 folder found" : `${count} folders found`),
  usedByOperad: (size: string): string => `${size} used by operad`,
  freeSpace: (size: string): string => `${size} free`,
  telegramRefused: (bot: string): string => `Telegram refuses the token of the bot ${bot}`,
  telegramRefusedDo: "Paste a new token in Settings, Telegram.",
  folderMissing: (project: string): string => `The folder of ${project} is missing`,
  folderMissingDo: (path: string): string => `It was at ${path}. Put the folder back, or remove the project.`,
  // ADR 0002 D2: the Settings section of worker nodes (not yet approved by the owner). Its button is "Remove", the word above.
  workerNodes: "Worker nodes",
  online: "Online",
  offline: "Offline",
  /** `Last seen 5m ago`: a worker node that is not connected now. */
  lastSeen: (span: string): string => `Last seen ${span} ago`,
  // ADR 0002 D2: a bot's tool servers in its settings (not yet approved by the owner). "Name", "Command", "Add", "Cancel", "Remove" and "Nothing here" are the words above.
  toolServers: "Tool servers",
  // ADR 0002 D2: the skills menu of a bot's message field (owner, 2026-12-22, approved). "On", "Off" and "Waiting for you" are a tool server's states only.
  manageSkills: "Manage skills",
  serverOn: "On",
  serverOff: "Off",
  serverWaiting: "Waiting for you",
  addToolServer: "Add a tool server…",
  // ADR 0002 D2 (owner, 2026-12-21): reading the wiki, the knowledge base the bots write.
  wiki: "Wiki",
  searchTheWiki: "Search the wiki",
  findANote: "Find a note",
  openNote: "Open",
  searchTheText: "Search the text",
  /** `3 notes`: how many notes a search of the text found. */
  notesCount: (count: number): string => (count === 1 ? "1 note" : `${count} notes`),
  linkedFrom: "Linked from",
  /** The missing-note page: a link names a note nobody wrote. */
  noNoteNamed: (name: string): string => `There is no note named ${name}`,
  linksToIt: (from: string): string => `${from} links to it. Ask a bot to write it.`,
  backToNote: (name: string): string => `Back to ${name}`,
  wikiEmpty: "The wiki is empty",
  wikiEmptyLine: "Notes are written by your bots. Ask one to write the first note.",
  // The Mac's notifications (ADR 0002 D2, 261221-fmgg): the switch in Settings, its line, the line when the system
  // refuses them, and the one notification for the rest when many things come at once.
  notifications: "Notifications",
  notificationsLine: "Show a notification when something waits for you.",
  notificationsRefused: "Notifications are off in System Settings.",
  moreWaiting: (count: number): string => (count === 1 ? "1 more is waiting for you" : `${count} more are waiting for you`),
  // The first run's page and the section Agents of Settings (ADR 0002 D2, 261222-qat2; boards Setup* and SettingsAgents).
  getStarted: "Get started",
  skip: "Skip",
  agents: "Agents",
  loggedIn: "Logged in",
  agentNotInstalled: "Not installed",
  checkingAgent: "Checking",
  comesWithOperad: "Comes with operad",
  ownLogin: "operad uses each agent's own login. It keeps no password and no key.",
  runInTerminal: "Run this in Terminal, then come back.",
  macosTools: "macOS offers to install its command line tools when you run this.",
  botIsAChat: "A bot is a chat with an agent that keeps its memory.",
  askForProject: "Then ask the bot to add a project: give it the folder.",
  logInFirst: "Log in to one agent first.",
  // ADR 0002 D2: the first run's bot and a bot's empty Main chat (owner, 2026-12-23).
  assistant: "Assistant",
  botReady: (name: string): string => `${name} is ready`,
  writeBelow: "Write to it below, or start with one of these.",
  noMessage: "No message yet",
  firstMake: "Make something new",
  firstMakeLine: "Say what you want. No code needed.",
  firstMakeStart: "I want to make ",
  firstProject: "Add a project",
  firstProjectLine: "Give it a folder. It opens tasks there and follows them.",
  firstProjectStart: "Add the project in the folder ",
  firstSchedule: "Do something on a schedule",
  firstScheduleLine: "Every morning, a summary of what was merged.",
  firstScheduleStart: "Every morning at 9, ",
};

/** The words of one language: the same keys in every language. */
export type Words = typeof en;

const zhHans: Words = {
  states: { queued: "排队中", working: "工作中", pending: "待处理", done: "完成", closed: "已关闭" },
  stepNames: { prepare: "准备中", work: "工作中", check: "测试中", merge: "合并中", review: "审查中" },

  bots: "Bot",
  bot: "Bot",
  projects: "项目",
  project: "项目",
  chat: "聊天",
  tasks: "任务",
  task: "任务",
  queue: "队列",
  inbox: "收件箱",
  model: "模型",
  brief: "说明",
  report: "报告",
  done: "完成",
  close: "关闭",
  moveToFront: "移到最前",
  runChecksAgain: "重新测试",

  agent: "Agent",
  server: "服务器",
  thisComputer: "这台电脑",
  pair: "配对",
  connected: "已连接",
  unpair: "取消配对",
  pairingLink: "配对链接",
  address: "地址",
  token: "Token",
  send: "发送",
  answer: "回答",
  yes: "是",
  no: "否",
  questionEnded: (answered, answer) => (answered ? (answer === undefined ? "已回答" : `已回答：${answer}`) : "已不再等待"),
  confirmDone: "仍然完成",
  checks: "测试",
  passed: "通过",
  failed: "失败",
  openApp: "打开 operad",
  openLink: "打开链接",
  quit: "退出 operad",
  restartToUpdate: "重启以更新",
  reconnecting: "正在重新连接…",
  empty: "这里没有内容",
  inboxEmpty: "没有等你处理的事",
  active: "进行中",
  you: "你",

  usageLine: (name, percent, reset) => `${name} 剩余 ${percent}%${reset === undefined ? "" : ` · ${resetsInZh(reset)}`}`,
  resetsInLine: resetsInZh,
  resetsIn: "重置时间",
  notCurrentRead: (span) => `数据不是最新，${span}前读取`,
  agoLine: (span) => `${span}前`,
  spanText: (parts) =>
    [
      parts.days === undefined ? undefined : `${parts.days} 天`,
      parts.hours === undefined ? undefined : `${parts.hours} 小时`,
      parts.minutes === undefined ? undefined : `${parts.minutes} 分钟`,
    ]
      .filter((part) => part !== undefined)
      .join(" "),
  durationText: (parts) =>
    [
      parts.hours === undefined ? undefined : `${parts.hours} 小时`,
      parts.minutes === undefined ? undefined : `${parts.minutes} 分`,
      parts.seconds === undefined ? undefined : `${parts.seconds} 秒`,
    ]
      .filter((part) => part !== undefined)
      .join(" "),
  underSecond: "不到 1 秒",
  tokenCount: (amount) => `${amount} Token`,
  notCurrentLine: (reason) => `数据不是最新：${reason}`,
  noNumbers: "还没有数据",

  terminal: "终端",
  newTerminal: "新建终端",
  command: "命令",
  shell: "登录 shell",
  home: "主目录",
  closeTerminal: "关闭终端",
  endedLine: (exitCode) => (exitCode === undefined ? "已结束" : `已结束（退出码 ${exitCode}）`),
  closeTerminalNamed: (name) => `关闭终端 ${name}`,

  themeLight: "浅色",
  themeDark: "深色",
  themePaper: "纸张",
  themePaperDark: "纸张深色",
  keepRunning: "让 operad 在这台电脑上保持运行？",
  keepRunningDetail: "关闭窗口后任务和 Bot 继续运行，登录时自动启动。可以在系统设置里关闭。",
  pairLine: "在运行服务器的电脑上执行 `operad pair`，然后把链接粘贴到这里。",
  cancel: "取消",
  back: "返回",
  backTo: (label) => `返回：${label}`,
  joined: (parts) => parts.join("，"),
  checksFailed: "测试失败",

  closeNotice: "关闭的任务不能再打开。",
  severityCritical: "严重",
  severityMajor: "重要",
  severityMinor: "次要",
  severityNit: "细节",
  oneTaskWaits: "有 1 个任务在等它",
  tasksWait: (count) => `有 ${count} 个任务在等它`,
  afterIt: "之后",
  review: "审查",
  noFindings: "没有发现问题",
  findingsCount: (count) => `${count} 个问题`,
  kindCode: "代码",
  kindCheck: "测试",
  kindReview: "审查",
  kindMerge: "合并",
  orWriteAnswer: "或者写一个回答",
  hideSidebar: "隐藏侧边栏",
  showSidebar: "显示侧边栏",
  copy: "复制",
  copied: "已复制",
  tryAgain: "重试",
  messageAgent: (agent) => `给 ${agent} 发消息…`,
  sentGoesOn: (agent) => `已发给 ${agent}。任务继续。`,
  sentWorkingAgain: (agent) => `已发给 ${agent}。任务重新开始工作。`,
  mergingStarts: (next) => `正在合并。合并后 ${next} 开始。`,

  steps: (count) => `${count} 步`,
  failedCount: (count) => `${count} 个失败`,
  refusedCount: (count) => `${count} 个被拒绝`,
  refused: "被拒绝",
  thinking: "思考中",

  reading: "读取",
  searching: "搜索",
  editing: "编辑",
  running: "运行",

  waitingForYou: "等你处理",
  waitingForPlace: "等待空位",
  waitingForApproval: (kind) => `等你批准 ${kind} 环节`,
  waitingForAcceptance: "等你验收任务",
  secondTime: "第二次",
  failedTimes: (count) => `失败 ${count} 次`,
  sentBack: (count) => `退回 ${count} 次`,
  approvedByYou: "你已批准",

  settings: "设置",
  language: "语言",
  followSystem: "跟随系统",
  english: "English",
  simplifiedChinese: "简体中文",
  theme: "主题",
  fonts: "字体",
  whenSystemLight: "系统为浅色时",
  whenSystemDark: "系统为深色时",
  transparency: "透明度",
  transparencyLine: "侧栏透出多少窗口后面的内容。",
  botAvatar: "Bot 头像",
  pixelRooms: "像素房间",
  appIcon: "应用图标",
  openInEditor: "在编辑器中打开",
  folderElsewhere: "文件夹在另一台机器上",
  editor: "编辑器",
  editorLine: "任务的文件夹会在这个应用中打开。",
  otherApp: "其他应用…",
  themeFiles: "主题文件",
  importTheme: "导入主题…",
  remove: "移除",
  notUsed: (reason) => `未使用：${reason}`,
  themeFileHint: ".tokens 文件或 VS Code 主题，检查通过后才会使用。",
  vsCodeTheme: "VS Code 主题",
  fontInterface: "界面",
  fontReading: "阅读",
  fontCode: "代码",
  fontInterfaceHint: "列表、按钮和菜单",
  fontReadingHint: "标题、问题和聊天文字",
  fontCodeHint: "代码、命令和终端",
  size: "字号",
  smaller: "缩小",
  larger: "放大",
  weight: "字重",
  weightLight: "细体",
  weightRegular: "常规",
  weightMedium: "中等",
  weightSemibold: "半粗",
  useThemeFonts: "使用主题的字体",
  interfaceScale: "界面缩放",
  textAndSpacing: "文字和间距一起缩放",
  sample: "示例",
  contextUsed: (percent) => `已用上下文：${percent}%`,
  tailnet: "Tailnet",
  tailnetNode: "Tailnet 节点",
  tailnetCaption: (computer) => `${computer}作为一台独立设备加入你的 tailnet，手机不在家时也能连上它。`,
  tailnetLoginOpens: "登录页会在浏览器里打开。",
  tailnetName: "名称",
  tailnetLogIn: "登录",
  tailnetLogOut: "退出登录",
  tailnetNeedsLogin: "需要登录",
  tailnetRunning: "运行中",
  tailnetStopped: "已停止",
  tailnetPhoneCaption: "在此应用中运行节点。应用进入后台时会停止，回到前台时重新启动。",
  tailnetNodeOff: (host) => `tailnet 节点已关闭，无法连接 ${host}`,
  tailnetNotRunning: "tailnet 节点未运行",
  scanLine: "扫描 `operad pair` 显示的二维码。",
  scanNotLink: "这不是链接",
  scanNotOperad: "这不是 operad:// 链接",
  scanNotPairing: "这个链接不是用于配对的",
  scanNoAddress: "缺少地址",
  scanBadAddress: "地址必须是带主机名的 http 或 https 地址",
  streamTooLarge: "收到的一条数据超过 16 MiB，已停止读取",
  plainHttp: "HTTP 只能用于本网络里的地址：私有 IP、.local 名字，或不带点的名字。这个地址请用 https。",
  scanNoToken: "缺少 token",

  newBot: "新建 Bot",
  askBot: (name) => `问 ${name}`,
  askABot: "问 Bot",
  aboutProject: (name) => `关于 ${name}：`,
  noTaskYet: "还没有任务",
  askForFirstTask: "任务由你的 Bot 来开。让其中一个开第一个任务。",
  makeBotFirst: "任务由你的 Bot 来开。请先新建一个 Bot。",
  effort: "思考强度",
  defaultChoice: "默认",
  access: "权限",
  accessAsk: "先问我",
  accessAskLine: "可以读文件、运行只读的命令；要写入时先问你。",
  accessEdits: "可改自己的文件夹",
  accessEditsLine: "可以读写自己文件夹里的文件；运行命令前先问你。",
  accessFull: "完全放开",
  accessFullLine: "除了明确禁止的，都直接做，不问。",
  onlyFull: (agent) => `${agent} 只能用"完全放开"。`,
  noBotAccess: (agent, level) => `${agent} 不支持这个 Bot 的权限"${level}"。`,
  noAccess: (agent, level) => `${agent} 不支持"${level}"。`,
  folder: "文件夹",
  changeFolder: "更换…",
  skills: "技能",
  findSkill: "查找技能",
  addFolder: "添加文件夹…",
  create: "新建",
  newChatLine: "更换 Agent 后对话会继续，Bot 的记忆会保留，并会看到最近的消息。",
  removeBotLine: "移除这个 Bot？它的文件夹会留在这台电脑上。",
  nameTaken: "已有同名的 Bot。",
  folderTaken: "这个文件夹已被另一个 Bot 使用。",
  notInstalled: (agent) => `这台电脑没有安装 ${agent}。`,
  scheduled: "定时",
  paused: "已暂停",
  pause: "暂停",
  resume: "继续",
  runNow: "立即运行",
  lastRunWorking: "上一次还在运行。",
  earlierRuns: "以前的运行",
  allRuns: (count) => `全部 ${count} 次`,
  failedRuns: (count) => `${count} 次失败`,
  everyDayAt: (time) => `每天 ${time}`,
  weekdaysAt: (time) => `工作日 ${time}`,
  everyDaysAt: (days, time) => `每${days.join("、")} ${time}`,
  everyUnit: (count, unit) => {
    const name = { day: "天", hour: "小时", minute: "分钟", second: "秒" }[unit];
    return count === 1 ? `每${name}` : `每 ${count} ${name}`;
  },
  onceAt: (when) => `仅一次 ${when}`,
  nextLine: (when) => `下一次：${when}`,
  dayAt: (day, time) => `${day} ${time}`,
  tomorrow: "明天",
  today: "今天",
  addFile: "添加文件",
  expandMessageBox: "放大输入框",
  collapseMessageBox: "收起输入框",
  stop: "停止",
  jumpLatest: "跳到最新",
  jumpLatestNew: "跳到最新，下面有新消息",
  uploading: "正在上传…",
  tooLarge: "文件太大，最大 25 MB",
  fileSize: (amount, unit) => `${amount} ${unit}`,
  addProjectQuestion: "添加这个项目？",
  testCommand: "测试命令",
  add: "添加",
  dontAdd: "不添加",
  removeProjectLine: "移除这个项目？它的文件夹会留在这台电脑上。",
  allowAllInChat: "这个对话里都允许",
  allowOnce: "只允许这一次",
  dontAllow: "不允许",
  sendOnce: "只发这一次",
  edit: "编辑",
  withdraw: "撤回",
  save: "保存",
  queuedCount: (count) => `排队 ${count} 条`,
  sentWhenReplyEnds: "回复结束后发送",
  commands: "命令",
  chooseModel: "选择模型",
  chooseEffort: "选择思考强度",
  select: "选择",
  confirm: "确认",
  newChat: "新对话",
  searchModels: "搜索模型",
  topics: "话题",
  newTopic: "新话题",
  allTopics: "全部话题",
  rename: "重命名",
  closeTopic: "关闭话题",
  openAgain: "重新打开",
  fromTelegram: "来自 Telegram",
  openTopics: "进行中",
  mainChat: "主对话",
  topicLine: (bot: string): string => `每个话题是一段独立的对话。${bot} 在所有话题里使用同样的记忆和工具。`,
  memoryHintSave: "在对话被压缩之前，先把重要的存下来。",
  memoryHintSoon: "对话很快会被压缩。",
  saveMemory: "保存记忆",
  saveMemoryRefused: "只有 Bot 的聊天才有记忆可以保存。",
  memory: "记忆",
  reviewAutomatically: "自动回顾",
  reviewAutomaticallyLine: "回顾会读最近的对话，提议该记住什么。每天最多 4 次。",
  reviewCommandLine: "读最近的对话，提议该记住什么。",
  reviewNow: "立即回顾",
  dreaming: "梦境整理",
  dreamingLine: "每天凌晨 3:30 看一遍 Bot 的记忆，提议怎么整理。",
  dreamNow: "立即整理",
  queuesCommandLine: "查看队列和排队的任务",
  todayCommandLine: "查看今天发生了什么",
  doctorCommandLine: "检查服务器和各项连接",
  usageCommandLine: "显示每个订阅还剩多少",
  limitReached: "已到上限",
  limitReachedNamed: (window) => `${window} 已到上限`,
  onlyYouSeeThis: "只有你能看到",
  placesTaken: (used, places) => `共 ${places} 个位置，已占 ${used} 个`,
  moreRows: (count) => `还有 ${count} 个`,
  queueNamed: (name) => `队列 ${name}`,
  queuedWaiting: "排队中",
  asksQuestion: "提了一个问题",
  openedToday: "今天新开",
  waitingHeading: "等你处理",
  mergedToday: "今天合并",
  sentBackMost: "退回最多",
  sentBackTimes: (times) => `退回 ${times} 次`,
  noProblems: "没有问题",
  problemCount: (count) => `${count} 个问题`,
  checkOk: "正常",
  checkProblem: "问题",
  database: "数据库",
  telegram: "Telegram",
  tailscale: "Tailscale",
  disk: "磁盘",
  upFor: (span) => `已运行 ${span}`,
  noErrors: "没有错误",
  readyCount: (count) => `${count} 个可用`,
  runningCount: (count) => `${count} 个在运行`,
  foldersFound: (count) => `找到 ${count} 个文件夹`,
  usedByOperad: (size) => `operad 占用 ${size}`,
  freeSpace: (size) => `剩余 ${size}`,
  telegramRefused: (bot) => `Telegram 拒绝了 Bot ${bot} 的 token`,
  telegramRefusedDo: "在设置的 Telegram 里填入新的 token。",
  folderMissing: (project) => `${project} 的文件夹不见了`,
  folderMissingDo: (path) => `它原来在 ${path}。把文件夹放回去，或者移除这个项目。`,
  workerNodes: "Worker 节点",
  online: "在线",
  offline: "离线",
  lastSeen: (span) => `${span}前在线`,
  toolServers: "工具服务",
  manageSkills: "管理技能",
  serverOn: "开",
  serverOff: "关",
  serverWaiting: "等你确认",
  addToolServer: "添加工具服务…",
  wiki: "知识库",
  searchTheWiki: "搜索知识库",
  findANote: "查找笔记",
  openNote: "打开",
  searchTheText: "搜索正文",
  notesCount: (count) => `${count} 篇笔记`,
  linkedFrom: "链接到这里的笔记",
  noNoteNamed: (name) => `没有名为“${name}”的笔记`,
  linksToIt: (from) => `${from} 链接到了它。可以让 bot 写这篇笔记。`,
  backToNote: (name) => `回到 ${name}`,
  wikiEmpty: "知识库是空的",
  wikiEmptyLine: "笔记由你的 bot 来写。让其中一个写第一篇。",
  notifications: "通知",
  notificationsLine: "有事情等你处理时弹出通知。",
  notificationsRefused: "系统设置里关闭了通知。",
  moreWaiting: (count) => `还有 ${count} 件事在等你`,
  getStarted: "开始使用",
  skip: "跳过",
  agents: "Agent",
  loggedIn: "已登录",
  agentNotInstalled: "未安装",
  checkingAgent: "正在检查",
  comesWithOperad: "随 operad 自带",
  ownLogin: "operad 用的是各个 Agent 自己的登录，不保存密码，也不保存 key。",
  runInTerminal: "在终端里运行这条命令，然后回到这里。",
  macosTools: "运行这条命令时，macOS 会提示安装命令行工具。",
  botIsAChat: "Bot 是和一个 Agent 的对话，它会保留记忆。",
  askForProject: "然后让 Bot 添加一个项目：把文件夹告诉它。",
  logInFirst: "请先登录一个 Agent。",
  assistant: "助手",
  botReady: (name: string): string => `${name} 已就绪`,
  writeBelow: "在下面给它写消息，或者从这几项开始。",
  noMessage: "还没有消息",
  firstMake: "做个新东西",
  firstMakeLine: "说说你想要什么，不需要懂代码。",
  firstMakeStart: "我想做一个",
  firstProject: "添加一个项目",
  firstProjectLine: "给它一个文件夹。它会在那里开任务并跟进。",
  firstProjectStart: "添加这个文件夹里的项目：",
  firstSchedule: "定时做一件事",
  firstScheduleLine: "每天早上，总结合并了什么。",
  firstScheduleStart: "每天早上 9 点，",
};

/** The weekdays' names, Monday first (1 to 7 in the API). */
export const WEEKDAYS: Readonly<Record<Language, { readonly short: readonly string[]; readonly long: readonly string[] }>> = {
  en: {
    short: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    long: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  },
  "zh-Hans": {
    short: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
    long: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
  },
};

/** The words of each language, for a test or a table to read whole. */
export const WORD_TABLES: Readonly<Record<Language, Words>> = { en, "zh-Hans": zhHans };

let language: Language = "en";
let source: (() => Language) | undefined;

/** The language the words are in now. */
export function wordsLanguage(): Language {
  return source === undefined ? language : source();
}

/** Puts the words in `next` (and takes the words off their source). */
export function setWordsLanguage(next: Language): void {
  source = undefined;
  language = next;
}

/**
 * Gives the words their language by a function, read at each word: the app's
 * reads a signal there, so a reactive scope that reads a word follows it.
 */
export function wordsFrom(read: () => Language): void {
  source = read;
}

/** An object whose properties are `pick`ed from the words of the language in use, at each read. */
function reading<T extends object>(pick: (words: Words) => T): T {
  const found: Record<string, unknown> = {};
  for (const key of Object.keys(pick(en))) {
    Object.defineProperty(found, key, {
      enumerable: true,
      get: () => {
        return Reflect.get(pick(WORD_TABLES[wordsLanguage()]), key);
      },
    });
  }
  return found as T;
}

/** A task's five states (D2), in the language in use. */
export const STATE_WORDS: Readonly<Record<TaskState, string>> = reading((words) => words.states);

/** The steps of ADR 0002 D5, shown beside a working task, in the language in use. */
export const STEP_WORDS: Readonly<Record<TaskStep, string>> = reading((words) => words.stepNames);

/** Every other word, in the language in use. */
export const WORDS: Readonly<Omit<Words, "states" | "stepNames">> = reading((words) => words);

/** A review finding's severity, in the language in use. */
export function severityWord(severity: "critical" | "major" | "minor" | "nit"): string {
  if (severity === "critical") return WORDS.severityCritical;
  if (severity === "major") return WORDS.severityMajor;
  return severity === "minor" ? WORDS.severityMinor : WORDS.severityNit;
}

/** ADR 0002 D2: the tailnet node's words (owner, 2026-12-17). */
export const TAILNET_WORDS = {
  title: "Tailnet node",
  caption: "Runs the node in this app. It stops when the app goes to the background and starts again when you return.",
  logIn: "Log in",
  logOut: "Log out",
  connected: "Connected",
  unpair: "Unpair",
  stopped: "Stopped",
  needsLogin: "Needs login",
  running: "Running",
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
  // A file chosen to import, or one to remove. No new wording: a refusal with no line of the loader's own to fit
  // has no reason, only "Not used:" (the owner has not approved words for it), and the others reuse the lines above.
  tooLarge: (_kib: number): string => "",
  unreadable: "",
  notThemeFile: "",
  notVsCode: "it is not a JSON object",
  noColors: "colors is not an object",
  noScheme: "color.sheet is missing",
  nothingMapped: "color.sheet is missing",
  leavesFolder: "",
  notFileInFolder: "",
} as const;
