// What the phone's Inbox draws from the inbox: its groups, titles, lines and times.
import { afterEach, expect, test } from "bun:test";
import type { InboxItem, Owner, Question, TaskSummary } from "../../src/api/operad-api";
import { inboxGroups, itemAgo, itemLine, itemTask, itemTime, itemTitle, workingLine } from "../../src/logic/phoneinbox";
import { setWordsLanguage } from "../../src/logic/words";

afterEach(() => setWordsLanguage("en"));

const task = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  owner: { type: "project", id: "p1" },
  state: "pending",
  queue: "default",
  chat: `chat-${id}`,
  createdAt: 1,
  updatedAt: 60_000,
  ...extra,
});
const taskItem = (id: string, extra: Partial<TaskSummary> = {}): InboxItem => ({ kind: "task", task: task(id, extra) });
const names = (owner: Owner): string => (owner.id === "p1" ? "operad-next" : owner.id === "b1" ? "Telegram" : owner.id);

test("items are grouped by owner name in the order each first appears; a login stands alone", () => {
  const items: InboxItem[] = [
    taskItem("a"),
    { kind: "login", prompt: "Log in", url: "https://login.example/x" },
    taskItem("b", { owner: { type: "bot", id: "b1" } }),
    taskItem("c"),
  ];
  const groups = inboxGroups(items, names);
  expect(groups.map((group) => [group.heading, group.items.map((item) => itemTitle(item))])).toEqual([
    ["operad-next", ["a", "c"]],
    [undefined, ["Log in"]],
    ["Telegram", ["b"]],
  ]);
});

test("a question belongs to its task's owner and is titled by its task; with no task it is a Chat", () => {
  const withTask: InboxItem = { kind: "question", chat: "c1", question: { id: "q1", text: "Which one?", askedAt: 120_000 } as never, task: task("t", { title: "Pair" }) };
  const without: InboxItem = { kind: "question", chat: "c2", question: { id: "q2", text: "Sure?", askedAt: 1 } as never };
  expect(itemTitle(withTask)).toBe("Pair");
  expect(itemTitle(without)).toBe("Chat");
  expect(itemTask(without)).toBeUndefined();
  expect(itemLine(withTask)).toBe("Which one?");
  expect(inboxGroups([withTask, without], names).map((group) => group.heading)).toEqual(["operad-next", undefined]);
});

test("a task's line is its note: the reason of a pending or queued task, the step of a working one", () => {
  expect(itemLine(taskItem("a", { reason: "Waiting for acceptance" }))).toBe("Waiting for acceptance");
  expect(itemLine(taskItem("b", { state: "queued", reason: "waits for t1" }))).toBe("waits for t1");
  expect(itemLine(taskItem("c", { state: "working", step: "check" }))).toBe("Running checks");
  expect(itemLine(taskItem("d"))).toBeUndefined();
  expect(itemLine({ kind: "login", prompt: "Log in", url: "https://x.example" })).toBeUndefined();
});

test("the time is the question's askedAt or the task's updatedAt, as a short span; a login has none", () => {
  const question: InboxItem = { kind: "question", chat: "c", question: { id: "q", text: "t", askedAt: 120_000 } as never };
  expect(itemTime(question)).toBe(120_000);
  expect(itemTime(taskItem("a"))).toBe(60_000);
  expect(itemAgo(taskItem("a"), 60_000 + 120_000)).toBe("2m");
  expect(itemAgo({ kind: "login", prompt: "p", url: "https://x.example" }, 1)).toBeUndefined();
});

test("a working task's line is its model's short name and its step", () => {
  expect(workingLine(task("a", { state: "working", step: "work", model: "anthropic/sonnet" }))).toBe("sonnet, Working");
  expect(workingLine(task("b", { state: "working", step: "check" }))).toBe("Running checks");
  expect(workingLine(task("c", { state: "queued" }))).toBe("");
});

test("a question of the server is its title, not its rows, in English and in Chinese", () => {
  const question: Question = {
    id: "q-add",
    text: "Add this project?\n\nFolder: /work/tkrs\n\nTest command: bun test",
    askedAt: 1,
    details: [
      { label: "Folder", value: "/work/tkrs" },
      { label: "Test command", value: "bun test" },
    ],
  };
  const item: InboxItem = { kind: "question", chat: "bot-ada", question };
  expect(itemLine(item)).toBe("Add this project?");
  setWordsLanguage("zh-Hans");
  expect(itemLine(item)).toBe("添加这个项目？");
});
