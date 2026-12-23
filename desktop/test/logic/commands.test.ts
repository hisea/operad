import { afterEach, describe, expect, test } from "bun:test";
import type { TaskSummary, Topic } from "../../src/api/operad-api";
import { commandList, movedRow, rowName, selectedRow, type CommandKind, type CommandRow, type CommandSources } from "../../src/logic/commands";
import { markedRuns } from "../../src/logic/fuzzy";
import { setWordsLanguage, type Language } from "../../src/logic/words";
import { task } from "../fixtures";

const topic = (chat: string, title: string): Topic => ({ chat, bot: chat.split(".")[0] ?? "", title, lastAt: 1, fromTelegram: false, closed: false });

const sources = (change: Partial<CommandSources> = {}): CommandSources => ({
  connected: true,
  pages: true,
  wiki: true,
  findNoteKeys: "⌘P",
  projects: [{ id: "meridian", name: "meridian" }],
  bots: [
    { id: "a", name: "Assistant", chat: "bot-a" },
    { id: "r", name: "Research", chat: "bot-r" },
  ],
  topics: new Map([
    ["a", [topic("a.1", "Pairing over the tailnet")]],
    ["r", [topic("r.1", "Reading list"), topic("r.2", "Weekly check-in")]],
  ]),
  tasks: [],
  scheduled: new Set(),
  ...change,
});

const titles = (groups: readonly (readonly CommandRow[])[]): string[][] => groups.map((group) => group.map((row) => row.title));
const flat = (groups: readonly (readonly CommandRow[])[]): CommandRow[] => groups.flatMap((group) => [...group]);
const listed = (typed: string, change: Partial<CommandSources> = {}, expanded?: ReadonlySet<CommandKind>): string[][] => titles(commandList(sources(change), typed, expanded));

afterEach(() => setWordsLanguage("en"));

const TABLES: Readonly<Record<Language, { opened: string[][]; offline: string[][]; typed: string; found: string[][]; main: string }>> = {
  en: {
    opened: [["Search the wiki", "Find a note"], ["Inbox", "Tasks", "Terminal", "Wiki", "Settings"], ["New bot"]],
    offline: [["Settings"]],
    typed: "in",
    // As the board CommandsFilter: the best command first, equal ones by name; projects before topics.
    found: [["Inbox", "Find a note", "Settings", "Terminal"], ["meridian", "Assistant", "Pairing over the tailnet", "Reading list", "Weekly check-in"]],
    main: "Main",
  },
  "zh-Hans": {
    opened: [["搜索知识库", "查找笔记"], ["收件箱", "任务", "终端", "知识库", "设置"], ["新建 Bot"]],
    offline: [["设置"]],
    typed: "知识",
    found: [["知识库", "搜索知识库"]],
    main: "主对话",
  },
};

describe.each(["en", "zh-Hans"] as const)("the list of commands in %s", (language) => {
  const table = TABLES[language];

  test("just opened it lists the commands, parted as the board parts them, with the keys of Find a note", () => {
    setWordsLanguage(language);
    expect(listed("")).toEqual(table.opened);
    expect(flat(commandList(sources(), "")).find((row) => row.key === "find-note")?.end).toBe("⌘P");
    expect(flat(commandList(sources(), "")).find((row) => row.key === "search-wiki")?.end).toBeUndefined();
  });

  test("without a wiki neither command of the wiki's notes is listed; the Wiki page still is", () => {
    setWordsLanguage(language);
    expect(listed("", { wiki: false })).toEqual(table.opened.slice(1));
  });

  test("not connected, only the settings; with no pages at all, nothing", () => {
    setWordsLanguage(language);
    expect(listed("", { connected: false })).toEqual(table.offline);
    expect(listed("", { connected: false, pages: false })).toEqual([]);
    // Typing finds no chat and no task then.
    expect(listed("meridian", { connected: false })).toEqual([]);
  });

  test("typing filters the commands and finds chats by name", () => {
    setWordsLanguage(language);
    expect(listed(table.typed)).toEqual(table.found);
  });

  test("a bot's main chat is its name with Main beside it, a topic's its bot", () => {
    setWordsLanguage(language);
    const rows = flat(commandList(sources(), "re"));
    expect(rows.find((row) => row.key === "bot:r")).toMatchObject({ title: "Research", beside: table.main, target: { kind: "bot", bot: "r", chat: "bot-r" } });
    expect(rows.find((row) => row.key === "topic:r.1")).toMatchObject({ title: "Reading list", beside: "Research", target: { kind: "topic", bot: "r", name: "Research", chat: "r.1" } });
  });
});

describe("tasks", () => {
  const made = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => task(id, { owner: { type: "project", id: "meridian" }, title: `pairing ${id}`, ...extra });
  const tasks = [
    made("261201-aaaa", { state: "done", updatedAt: 9 }),
    made("261202-bbbb", { state: "working", updatedAt: 2 }),
    made("261203-cccc", { state: "pending", updatedAt: 3 }),
    made("261204-dddd", { state: "closed", updatedAt: 10 }),
    made("261205-eeee", { state: "queued", updatedAt: 1 }),
  ];

  test("open ones before ended ones, each the last changed first, then +N", () => {
    const groups = commandList(sources({ tasks }), "pairing");
    expect(titles(groups).at(-1)).toEqual(["pairing 261203-cccc", "pairing 261202-bbbb", "pairing 261205-eeee", "+2"]);
    expect(groups.at(-1)?.at(-1)?.target).toEqual({ kind: "more", of: "tasks" });
  });

  test("+N shows the rest, the ended ones in their order", () => {
    expect(listed("pairing", { tasks }, new Set(["tasks"])).at(-1)).toEqual([
      "pairing 261203-cccc",
      "pairing 261202-bbbb",
      "pairing 261205-eeee",
      "pairing 261204-dddd",
      "pairing 261201-aaaa",
    ]);
  });

  test("a task is found by its title or its id, with the state icon, the project and the id", () => {
    const rows = flat(commandList(sources({ tasks }), "261203"));
    expect(rows.map((row) => row.title)).toEqual(["pairing 261203-cccc"]);
    expect(rows[0]).toMatchObject({ beside: "meridian", end: "261203-cccc", target: { kind: "task", chat: "chat-261203-cccc" }, state: { name: "state-pending" } });
  });

  test("what Tasks has no row for is not listed: a chain's link, a finished review, a scheduled task", () => {
    const hidden = [
      made("261206-ffff", { progress: [] }),
      made("261206-ffff-1", { title: "pairing link" }),
      made("261207-gggg", { title: "pairing review", state: "done", reviewOf: "261206-ffff" }),
      made("261208-hhhh", { title: "pairing repeats" }),
    ];
    expect(listed("pairing", { tasks: hidden, scheduled: new Set(["261208-hhhh"]) }).at(-1)).toEqual(["pairing 261206-ffff"]);
  });

  test("a task with no title says its id; a bot's task says the bot; only one that works and asks shows it", () => {
    const owner = { type: "bot" as const, id: "a" };
    const working = flat(commandList(sources({ tasks: [task("261209-iiii", { owner, state: "working" })], asking: () => true }), "261209"));
    expect(working[0]).toMatchObject({ title: "261209-iiii", beside: "Assistant", state: { name: "state-asking" } });
    const queued = flat(commandList(sources({ tasks: [task("261209-iiii", { owner, state: "queued" })], asking: () => true }), "261209"));
    expect(queued[0]).toMatchObject({ state: { name: "state-queued" } });
  });
});

describe("kinds of chats", () => {
  test("each kind shows three, then +N of its own, in the order projects, main chats, topics", () => {
    const projects = ["one", "two", "three", "four", "five"].map((id) => ({ id: `${id} o`, name: `${id} o` }));
    const groups = commandList(sources({ projects, topics: new Map([["a", [1, 2, 3, 4].map((at) => topic(`a.${at}`, `o ${at}`))]]), bots: [{ id: "a", name: "Owl", chat: "bot-a" }] }), "o");
    expect(groups.at(-1)?.map((row) => row.title)).toEqual(["one o", "two o", "three o", "+2", "Owl", "o 1", "o 2", "o 3", "+1"]);
  });
});

describe("the keys", () => {
  const keys = ["a", "b", "c"];

  test.each([
    [undefined, 1, "b"],
    ["b", 1, "c"],
    ["c", 1, "c"],
    ["a", -1, "a"],
    ["gone", 1, "b"],
  ] as const)("from %s by %d the arrow leads to %s", (from, step, to) => {
    expect(movedRow(keys, from, step)).toBe(to);
  });

  test("the chosen row stays selected while it is listed, else the first is", () => {
    const rows = flat(commandList(sources(), ""));
    expect(selectedRow(rows, "page:tasks")?.title).toBe("Tasks");
    expect(selectedRow(rows, "nothing")?.title).toBe("Search the wiki");
    expect(selectedRow([], "page:tasks")).toBeUndefined();
  });
});

test("a row is told by all its texts", () => {
  const rows = flat(commandList(sources({ tasks: [task("261203-cccc", { title: "pairing", owner: { type: "project", id: "meridian" } })] }), "pairing"));
  expect(rowName(rows.at(-1) as CommandRow)).toBe("pairing, meridian, 261203-cccc");
});

test("marks are cut by character, a two-unit one too", () => {
  expect(markedRuns("𠮷in", [1])).toEqual([
    { text: "𠮷", marked: false },
    { text: "i", marked: true },
    { text: "n", marked: false },
  ]);
});
