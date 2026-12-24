// What a bot's page lists on the desktop and the phone: the order, the limit of three and what a row says, in one table.
import { expect, test } from "bun:test";
import { OperadApiError, type BotPage, type Inbox, type Scheduled, type ScheduledRun, type TaskSummary, type Topic } from "../../src/api/operad-api";
import { botList, cannotGiveBotPage, saidAt, waitingBots, type BotList } from "../../src/logic/botpage";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const READING = { language: "en" as const, zone: "UTC", now: NOW };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const task = (id: string, state: TaskSummary["state"], agoMs: number, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  title: `Task ${id}`,
  owner: { type: "bot", id: "b1" },
  state,
  queue: "default",
  chat: id,
  createdAt: NOW - agoMs,
  updatedAt: NOW - agoMs,
  steps: [],
  ...extra,
});

const topic = (n: number, extra: Partial<Topic> = {}): Topic => ({ chat: `bot-b1.topic-${n}`, bot: "b1", title: `Topic ${n}`, lastAt: NOW - HOUR, fromTelegram: false, closed: false, ...extra });

const run = (state: ScheduledRun["state"], extra: Partial<ScheduledRun> = {}): ScheduledRun => ({ id: "r", state, startedAt: NOW - DAY * 8, endedAt: NOW - DAY * 8, ...extra });

const scheduled = (id: string, extra: Partial<Scheduled> = {}): Scheduled => ({
  id,
  title: id,
  owner: { type: "bot", id: "b1" },
  start: { kind: "calendar", days: [1], time: "09:00" },
  paused: false,
  confirmed: true,
  runCount: 0,
  runs: [],
  ...extra,
});

const page = (extra: Partial<BotPage> = {}): BotPage => ({ main: { working: false, waiting: false }, topics: [], closedTopics: 0, tasks: [], scheduled: [], ...extra });

const list = (given: BotPage, expanded = false): BotList => botList(given, { now: NOW, reading: READING, expanded });

const open = [
  { task: task("a", "working", 1 * HOUR), asking: false },
  { task: task("b", "queued", 2 * HOUR), asking: false },
  { task: task("c", "pending", 3 * HOUR, { reason: "waiting for you to accept the task" }), asking: false },
  { task: task("d", "working", 4 * HOUR), asking: true },
  { task: task("e", "working", 30 * 60_000), asking: false },
];

const TASKS: readonly { readonly name: string; readonly tasks: BotPage["tasks"]; readonly expanded?: boolean; readonly ids: readonly string[]; readonly more: number }[] = [
  { name: "none", tasks: [], ids: [], more: 0 },
  { name: "three at most have no row for more", tasks: open.slice(0, 3), ids: ["c", "a", "b"], more: 0 },
  { name: "those that wait for the person first, then the newest", tasks: open, ids: ["c", "d", "e"], more: 2 },
  { name: "opened, all of them", tasks: open, expanded: true, ids: ["c", "d", "e", "a", "b"], more: 0 },
];

for (const row of TASKS) {
  test(`tasks: ${row.name}`, () => {
    const got = list(page({ tasks: row.tasks }), row.expanded).tasks;
    expect(got.rows.map((item) => item.id)).toEqual([...row.ids]);
    expect(got.more).toBe(row.more);
    expect(got.count).toBe(row.tasks.length);
  });
}

test("a task's row says its state, what it waits for, and how long ago; a queued one has no time", () => {
  const rows = list(page({ tasks: open }), true).tasks.rows;
  expect(rows.map((item) => [item.id, item.line, item.time, item.icon.name, item.icon.color])).toEqual([
    ["c", "waiting for you to accept the task", "3h", "state-pending", "warn"],
    ["d", "waiting for you", "4h", "state-asking", "warn"],
    ["e", "Working", "30m", "state-working", "step"],
    ["a", "Working", "1h", "state-working", "step"],
    ["b", "Queued", undefined, "state-queued", "weak"],
  ]);
});

test("Main and a topic say the last words, Working, or that they wait, and the waiting is said first", () => {
  const got = list(
    page({
      main: { working: false, waiting: false, lastLine: "Three merges.", lastAt: Date.parse("2026-12-22T09:04:00Z") },
      topics: [
        { topic: topic(1, { lastLine: "draft", lastAt: NOW - DAY * 4 }), working: true, waiting: false },
        { topic: topic(2, { lastLine: "tea", fromTelegram: true, lastAt: NOW - DAY * 10 }), working: false, waiting: false },
        { topic: topic(3, { lastLine: "list" }), working: true, waiting: true },
        { topic: topic(4, { title: "" }), working: false, waiting: false },
      ],
    }),
  );
  expect(got.main).toEqual({ chat: "", title: "Main", time: "09:04", line: { kind: "text", text: "Three merges." }, telegram: false });
  expect(got.topics.rows.map((item) => [item.title, item.line, item.time, item.telegram])).toEqual([
    ["Topic 1", { kind: "working" }, "Fri", false],
    ["Topic 2", { kind: "text", text: "tea" }, "12 Dec", true],
    ["Topic 3", { kind: "waiting", icon: { name: "state-asking", color: "warn" } }, "11:00", false],
    ["New topic", undefined, "11:00", false],
  ]);
});

test("a time of yesterday at the same hour is not said as today's", () => {
  expect(saidAt(NOW - DAY * 7, NOW, READING)).toBe("15 Dec");
  expect(saidAt(NOW - DAY, NOW, READING)).toBe("Mon");
  const Chinese = { ...READING, language: "zh-Hans" as const };
  expect(saidAt(NOW - DAY * 7, NOW, Chinese)).toBe("12月15日");
  expect(saidAt(NOW - DAY, NOW, Chinese)).toBe("周一");
});

test("a chat's second line is the text a reader sees, with no Markdown marks and on one line", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["[title](obsidian://open?vault=Notes)", "title"],
    ["[**title**](https://example.test)", "title"],
    ["**bold** and __bold__ and ~~gone~~", "bold and bold and gone"],
    ["`code` and `**not bold**`", "code and **not bold**"],
    ["# Heading", "Heading"],
    ["- item", "item"],
    ["1. item", "item"],
    ["- [x] done", "done"],
    ["# Heading\n\n- **item** with [a link](obsidian://open)", "Heading item with a link"],
  ];
  for (const [lastLine, expected] of cases) {
    const got = list(page({ main: { working: false, waiting: false, lastLine, lastAt: NOW } })).main.line;
    expect([lastLine, got]).toEqual([lastLine, { kind: "text", text: expected }]);
  }
});

test("Main says No message yet before its first message, and only then", () => {
  const idle = { working: false, waiting: false };
  const cases: readonly (readonly [string, BotPage["main"], BotList["main"]["line"]])[] = [
    ["nothing said", idle, { kind: "text", text: "No message yet" }],
    ["a message with no words to show", { ...idle, lastAt: NOW }, undefined],
    ["a reply being written", { ...idle, working: true }, { kind: "working" }],
  ];
  for (const [name, main, line] of cases) expect([name, list(page({ main })).main.line]).toEqual([name, line]);
});

test("All topics is there for a bot with any topic, a closed one too", () => {
  expect(list(page()).topics.any).toBe(false);
  expect(list(page({ closedTopics: 1 })).topics.any).toBe(true);
  expect(list(page({ closedTopics: 1 })).closedTopics).toBe(1);
});

const SCHEDULED: readonly { readonly name: string; readonly task: Scheduled; readonly waiting?: TaskSummary; readonly when?: string; readonly result?: readonly [string, boolean, string] }[] = [
  { name: "next time and no run yet", task: scheduled("s", { next: Date.parse("2026-12-23T09:00:00Z") }), when: "Next: tomorrow at 09:00" },
  { name: "paused, and how the last run ended", task: scheduled("s", { paused: true, runs: [run("done")] }), when: "Paused", result: ["Done, 14 Dec", false, "ink"] },
  { name: "failures counted over all runs", task: scheduled("s", { runs: [run("done")], failedCount: 2 }), result: ["2 failed", false, "err"] },
  {
    name: "a run that waits is said instead of the last result",
    task: scheduled("s", { runs: [run("pending")], failedCount: 2 }),
    waiting: task("r", "pending", HOUR),
    result: ["waiting for you", true, "warn"],
  },
];

for (const row of SCHEDULED) {
  test(`scheduled: ${row.name}`, () => {
    const got = list(page({ scheduled: [{ scheduled: row.task, ...(row.waiting === undefined ? {} : { waiting: row.waiting }) }] })).scheduled.rows[0];
    expect(got?.when).toBe(row.when);
    expect(got?.result === undefined ? undefined : [got.result.text, got.result.waits, got.result.icon.color]).toEqual(row.result === undefined ? undefined : [...row.result]);
  });
}

test("only an address the server does not have means it cannot give a bot's page", () => {
  const cases = [
    { name: "an address the server does not have", error: new OperadApiError(404, "there is nothing at this address"), gives: true },
    { name: "a missing bot", error: new OperadApiError(404, 'there is no bot "b1"'), gives: false },
    { name: "a refused login", error: new OperadApiError(401, "this request has no valid token"), gives: false },
    { name: "a failed server", error: new OperadApiError(500, "the request failed"), gives: false },
    { name: "no network", error: new Error("network down"), gives: false },
  ];
  for (const row of cases) {
    expect([row.name, cannotGiveBotPage(row.error)]).toEqual([row.name, row.gives]);
  }
});

test("a bot waits for the person when a chat or a task of its does", () => {
  const question = { id: "q", text: "?", askedAt: NOW };
  const inbox: Inbox = {
    items: [
      { kind: "question", chat: "bot-b1.topic-2", question },
      { kind: "question", chat: "bot-b2", question },
      { kind: "task", task: task("a", "pending", 0, { owner: { type: "bot", id: "b3" } }) },
      { kind: "question", chat: "t", question, task: task("t", "working", 0, { owner: { type: "bot", id: "b4" } }) },
      { kind: "question", chat: "project-bot-b5", question },
      { kind: "task", task: task("p", "pending", 0, { owner: { type: "project", id: "b6" } }) },
      { kind: "login", prompt: "log in", url: "https://example.com" },
    ],
  };
  expect([...waitingBots(inbox)].sort()).toEqual(["b1", "b2", "b3", "b4"]);
  expect([...waitingBots(undefined)]).toEqual([]);
});
