// The table of the app's words in both languages, as the app shows them: each
// word of `words.ts` once, a line with a number or a name with an example.
// The test reads it whole, and ADR 0002 D2 holds the same table.
import { WORD_TABLES, type Words } from "../src/logic/words";

export interface WordRow {
  readonly key: string;
  readonly en: string;
  readonly zh: string;
}

type Table = Readonly<Record<string, unknown>>;

/** The example each line with a number or a name is shown with. */
function examples(words: Words): Readonly<Record<string, readonly (readonly [string, string])[]>> {
  const reset = words.spanText({ hours: 2, minutes: 5 });
  const english = words === WORD_TABLES.en;
  return {
    usageLine: [
      ["5h 60% with a reset", words.usageLine("5h", 60, reset)],
      ["7d 20% without one", words.usageLine("7d", 20, undefined)],
    ],
    resetsInLine: [["2 hours 5 minutes", words.resetsInLine(reset)]],
    limitReachedNamed: [["Codex 7d", words.limitReachedNamed("Codex 7d")]],
    notCurrentRead: [["5 minutes", words.notCurrentRead(words.spanText({ minutes: 5 }))]],
    agoLine: [["5 minutes", words.agoLine(words.spanText({ minutes: 5 }))]],
    spanText: [
      ["45 minutes", words.spanText({ minutes: 45 })],
      ["2 hours 5 minutes", words.spanText({ hours: 2, minutes: 5 })],
      ["3 days 4 hours", words.spanText({ days: 3, hours: 4 })],
    ],
    durationText: [
      ["8 seconds", words.durationText({ seconds: 8 })],
      ["3 minutes 48 seconds", words.durationText({ minutes: 3, seconds: 48 })],
      ["2 hours 5 minutes", words.durationText({ hours: 2, minutes: 5 })],
    ],
    questionEnded: [
      ["answered", words.questionEnded(true, undefined)],
      ["answered: yes", words.questionEnded(true, "yes")],
      ["no longer open", words.questionEnded(false, undefined)],
    ],
    tokenCount: [
      ["86k", words.tokenCount("86k", 86_000)],
      ["1", words.tokenCount("1", 1)],
    ],
    tasksWait: [["3", words.tasksWait(3)]],
    messageAgent: [["Claude", words.messageAgent("Claude")]],
    askBot: [["Assistant", words.askBot("Assistant")]],
    botReady: [["Assistant", words.botReady("Assistant")]],
    aboutProject: [["operad", words.aboutProject("operad")]],
    sentGoesOn: [["Claude", words.sentGoesOn("Claude")]],
    sentWorkingAgain: [["Claude", words.sentWorkingAgain("Claude")]],
    mergingStarts: [["the next task t2", words.mergingStarts("t2")]],
    steps: [
      ["1", words.steps(1)],
      ["3", words.steps(3)],
    ],
    findingsCount: [
      ["1", words.findingsCount(1)],
      ["2", words.findingsCount(2)],
    ],
    failedTimes: [["3", words.failedTimes(3)]],
    sentBack: [["3", words.sentBack(3)]],
    failedCount: [["2", words.failedCount(2)]],
    refusedCount: [["1", words.refusedCount(1)]],
    notCurrentLine: [["a reason", words.notCurrentLine("grok is not logged in")]],
    endedLine: [
      ["no exit code", words.endedLine(undefined)],
      ["exit code 1", words.endedLine(1)],
    ],
    closeTerminalNamed: [["main", words.closeTerminalNamed("main")]],
    backTo: [["Inbox", words.backTo(words.inbox)]],
    joined: [["two parts", words.joined([words.states.working, words.stepNames.review])]],
    contextUsed: [["38%", words.contextUsed(38)]],
    tailnetCaption: [["this computer", words.tailnetCaption(words.thisComputer)]],
    tailnetNodeOff: [["a host", words.tailnetNodeOff("mac.example.ts.net")]],
    notUsed: [["a reason", words.notUsed("weak on sheet is 3.1:1, below 4.5:1")]],
    onlyFull: [["codex", words.onlyFull("codex")]],
    noBotAccess: [["agy", words.noBotAccess("agy", words.accessEdits)]],
    noAccess: [["agy", words.noAccess("agy", words.accessEdits)]],
    notInstalled: [["pi", words.notInstalled("pi")]],
    allRuns: [["128", words.allRuns(128)]],
    failedRuns: [["2", words.failedRuns(2)]],
    waitingForApproval: [["Look", words.waitingForApproval("Look")]],
    everyDayAt: [["09:00", words.everyDayAt("09:00")]],
    weekdaysAt: [["18:30", words.weekdaysAt("18:30")]],
    everyDaysAt: [
      ["one day", words.everyDaysAt(english ? ["Monday"] : ["周一"], "08:00")],
      ["two days", words.everyDaysAt(english ? ["Monday", "Wednesday"] : ["周一", "周三"], "18:30")],
    ],
    everyUnit: [
      ["1 day", words.everyUnit(1, "day")],
      ["2 hours", words.everyUnit(2, "hour")],
      ["30 minutes", words.everyUnit(30, "minute")],
      ["45 seconds", words.everyUnit(45, "second")],
    ],
    onceAt: [["09:00", words.onceAt("09:00")]],
    nextLine: [["a time", words.nextLine("09:00")]],
    dayAt: [["tomorrow", words.dayAt(words.tomorrow, "09:00")]],
    queuedCount: [
      ["1", words.queuedCount(1)],
      ["2", words.queuedCount(2)],
    ],
    topicLine: [["Research", words.topicLine("Research")]],
    lastSeen: [["5 minutes", words.lastSeen(words.spanText({ minutes: 5 }))]],
    notesCount: [
      ["1", words.notesCount(1)],
      ["3", words.notesCount(3)],
    ],
    noNoteNamed: [["X", words.noNoteNamed("X")]],
    linksToIt: [["X", words.linksToIt("X")]],
    backToNote: [["X", words.backToNote("X")]],
    moreWaiting: [
      ["1", words.moreWaiting(1)],
      ["4", words.moreWaiting(4)],
    ],
    fileSize: [
      ["12 bytes", words.fileSize("12", "B")],
      ["482 kilobytes", words.fileSize("482", "KB")],
      ["1.2 megabytes", words.fileSize("1.2", "MB")],
    ],
    placesTaken: [["2 of 3", words.placesTaken(2, 3)]],
    moreRows: [["4", words.moreRows(4)]],
    queueNamed: [["pi", words.queueNamed("pi")]],
    sentBackTimes: [
      ["1", words.sentBackTimes(1)],
      ["3", words.sentBackTimes(3)],
    ],
    problemCount: [
      ["1", words.problemCount(1)],
      ["2", words.problemCount(2)],
    ],
    upFor: [["3 days 4 hours", words.upFor(words.spanText({ days: 3, hours: 4 }))]],
    readyCount: [["2", words.readyCount(2)]],
    runningCount: [["1", words.runningCount(1)]],
    foldersFound: [
      ["1", words.foldersFound(1)],
      ["3", words.foldersFound(3)],
    ],
    usedByOperad: [["12.4 GB", words.usedByOperad("12.4 GB")]],
    freeSpace: [["212 GB", words.freeSpace("212 GB")]],
    telegramRefused: [["Assistant", words.telegramRefused("Assistant")]],
    folderMissing: [["harbor", words.folderMissing("harbor")]],
    folderMissingDo: [["a path", words.folderMissingDo("~/code/harbor")]],
  };
}

/** Every word in both languages, in the order of `words.ts`; a line with a number or a name has one row for each example. */
export function wordRows(): readonly WordRow[] {
  const en: Table = WORD_TABLES.en;
  const zh: Table = WORD_TABLES["zh-Hans"];
  const enExamples = examples(WORD_TABLES.en);
  const zhExamples = examples(WORD_TABLES["zh-Hans"]);
  const rows: WordRow[] = [];
  const add = (key: string, english: string, chinese: string): void => {
    rows.push({ key, en: english, zh: chinese });
  };
  for (const key of Object.keys(en)) {
    const english = en[key];
    const chinese = zh[key];
    if (typeof english === "string" && typeof chinese === "string") add(key, english, chinese);
    else if (typeof english === "function") {
      const english_ = enExamples[key] ?? [];
      const chinese_ = zhExamples[key] ?? [];
      english_.forEach(([label, text], at) => add(key, `${text} (${label})`, chinese_[at]?.[1] ?? ""));
    } else if (typeof english === "object" && english !== null) {
      const own = Object.entries(english as Record<string, string>);
      for (const [name, text] of own) add(key, `${text} (${key === "states" ? "state" : "step"} ${name})`, (chinese as Record<string, string>)[name] ?? "");
    }
  }
  return rows;
}

/** The table as markdown: English and 中文; the owner approved every line on 2026-12-19. */
export function wordTableMarkdown(): string {
  const cell = (text: string): string => text.replace(/\|/g, "\\|");
  return [
    "| English | 中文 |",
    "|---|---|",
    ...wordRows().map((row) => `| ${cell(row.en)} | ${cell(row.zh)} |`),
  ].join("\n");
}
