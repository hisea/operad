// The table of the app's words in both languages, as the app shows them: each
// word of `words.ts` once, a line with a number or a name with an example.
// The test reads it whole, and ADR 0002 D2 holds the same table.
import { WORD_TABLES, type Words } from "./words";

export interface WordRow {
  readonly key: string;
  readonly en: string;
  readonly zh: string;
  /** Not in docs/backlog/i18n.md: a word of this task, for the owner to accept. */
  readonly isNew: boolean;
}

/** Keys whose Chinese is not in docs/backlog/i18n.md (from the Settings boards, or a draft of this task). */
export const NEW_KEYS: ReadonlySet<string> = new Set([
  "themeFiles",
  "importTheme",
  "remove",
  "notUsed",
  "themeFileHint",
  "vsCodeTheme",
  "fonts",
  "fontInterface",
  "fontReading",
  "fontCode",
  "fontInterfaceHint",
  "fontReadingHint",
  "fontCodeHint",
  "size",
  "smaller",
  "larger",
  "weight",
  "weightLight",
  "weightRegular",
  "weightMedium",
  "weightSemibold",
  "useThemeFonts",
  "interfaceScale",
  "textAndSpacing",
  "sample",
  "spanText",
  "durationText",
  "questionEnded",
  "underSecond",
  "agoLine",
  "notCurrentLine",
  "inboxCount",
  "endedLine",
  "closeTerminalNamed",
  "backTo",
  "joined",
  "checksFailed",
]);

type Table = Readonly<Record<string, unknown>>;

/** The example each line with a number or a name is shown with. */
function examples(words: Words): Readonly<Record<string, readonly (readonly [string, string])[]>> {
  const reset = words.spanText({ hours: 2, minutes: 5 });
  return {
    usageLine: [
      ["5h 60% with a reset", words.usageLine("5h", 60, reset)],
      ["7d 20% without one", words.usageLine("7d", 20, undefined)],
    ],
    readAgo: [["5 minutes", words.readAgo(words.spanText({ minutes: 5 }))]],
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
    sentGoesOn: [["Claude", words.sentGoesOn("Claude")]],
    sentWorkingAgain: [["Claude", words.sentWorkingAgain("Claude")]],
    mergingStarts: [["the next task t2", words.mergingStarts("t2")]],
    steps: [
      ["1", words.steps(1)],
      ["3", words.steps(3)],
    ],
    failedCount: [["2", words.failedCount(2)]],
    refusedCount: [["1", words.refusedCount(1)]],
    notCurrentLine: [["a reason", words.notCurrentLine("grok is not logged in")]],
    inboxCount: [["3", words.inboxCount(3)]],
    endedLine: [
      ["no exit code", words.endedLine(undefined)],
      ["exit code 1", words.endedLine(1)],
    ],
    closeTerminalNamed: [["main", words.closeTerminalNamed("main")]],
    backTo: [["Inbox", words.backTo(words.inbox)]],
    joined: [["two parts", words.joined([words.states.working, words.stepNames.review])]],
    contextUsed: [["38%", words.contextUsed(38)]],
    notUsed: [["a reason", words.notUsed("weak on sheet is 3.1:1, below 4.5:1")]],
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
    rows.push({ key, en: english, zh: chinese, isNew: NEW_KEYS.has(key) });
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

/** The table as markdown: English, 中文, and `new` for a word that is not in the backlog's table. */
export function wordTableMarkdown(): string {
  const cell = (text: string): string => text.replace(/\|/g, "\\|");
  return [
    "| English | 中文 | |",
    "|---|---|---|",
    ...wordRows().map((row) => `| ${cell(row.en)} | ${cell(row.zh)} | ${row.isNew ? "new" : ""} |`),
  ].join("\n");
}
