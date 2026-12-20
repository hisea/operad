// The one owner of the held inbox: an answer is taken only when nothing newer was shown.
import { expect, test } from "bun:test";
import type { Inbox } from "../../src/api/operad-api";
import { HeldInbox } from "../../src/logic/heldinbox";
import { questionItemKey } from "../../src/logic/tasks";

const question = (id: string) => ({ kind: "question" as const, chat: "chat-1", question: { id, text: id, askedAt: 1 } });
const inbox = (...ids: string[]): Inbox => ({ items: ids.map(question) }) as Inbox;
const ids = (value: Inbox | undefined): string[] => (value?.items ?? []).map((item) => (item.kind === "question" ? item.question.id : item.kind));

function later<T>() {
  let done: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => (done = resolve));
  return { promise, done };
}

function holder() {
  const shown: string[][] = [];
  const held = new HeldInbox((now) => shown.push(ids(now)));
  return { held, shown };
}

test("an accepted read reaches every place at once", async () => {
  const { held, shown } = holder();
  await held.read(() => Promise.resolve(inbox("a", "b")));
  expect(shown).toEqual([["a", "b"]]);
  expect(ids(held.current())).toEqual(["a", "b"]);
});

test("a read that began before a later read's answer is dropped", async () => {
  const { held, shown } = holder();
  const slow = later<Inbox>();
  const first = held.read(() => slow.promise);
  await held.read(() => Promise.resolve(inbox("new")));
  slow.done(inbox("old"));
  expect(ids(await first)).toEqual(["new"]);
  expect(shown).toEqual([["new"]]);
});

test("a read that began before a person's action does not bring back what the action took out", async () => {
  const { held, shown } = holder();
  await held.read(() => Promise.resolve(inbox("a", "b")));
  const slow = later<Inbox>();
  const reading = held.read(() => slow.promise);
  held.without(questionItemKey("chat-1", "a"));
  slow.done(inbox("a", "b"));
  await reading;
  expect(ids(held.current())).toEqual(["b"]);
  expect(shown).toEqual([["a", "b"], ["b"]]);
});

test("a person's action before anything is held makes the read that began before it old; the next read is taken", async () => {
  const { held, shown } = holder();
  const slow = later<Inbox>();
  const reads = [slow.promise, Promise.resolve(inbox("b"))];
  const reading = held.read(() => reads.shift());
  held.without(questionItemKey("chat-1", "a"));
  slow.done(inbox("a", "b"));
  await reading;
  // The old answer, with the question that was closed, is shown nowhere; the read again is.
  expect(shown).toEqual([["b"]]);
});

test("the Inbox page's first read, under way when a question closes, is old for the page too", () => {
  const { held } = holder();
  const page = held.ticket();
  held.without(questionItemKey("chat-1", "a"));
  expect(held.accept(page)).toBe(false);
  expect(held.accept(held.ticket())).toBe(true);
});

test("a read that began after the person's action is taken whole", async () => {
  const { held } = holder();
  await held.read(() => Promise.resolve(inbox("a")));
  held.without(questionItemKey("chat-1", "a"));
  await held.read(() => Promise.resolve(inbox("a", "c")));
  expect(ids(held.current())).toEqual(["a", "c"]);
});

test("another server empties what is held until its first answer, and a read of the server before is never taken", async () => {
  const { held, shown } = holder();
  await held.read(() => Promise.resolve(inbox("old")));
  const slow = later<Inbox>();
  const reading = held.read(() => slow.promise);
  held.reset();
  expect(shown).toEqual([["old"], []]);
  slow.done(inbox("old server"));
  await reading;
  expect(shown.at(-1)).toEqual([]);
  expect(shown.some((one) => one.includes("old server"))).toBe(false);
  await held.read(() => Promise.resolve(inbox("new server")));
  expect(shown.at(-1)).toEqual(["new server"]);
});

test("the same server again keeps what is held, and a read of before is not taken", async () => {
  const { held, shown } = holder();
  await held.read(() => Promise.resolve(inbox("kept")));
  const slow = later<Inbox>();
  const reading = held.read(() => slow.promise);
  held.restart();
  slow.done(inbox("late"));
  await reading;
  expect(shown).toEqual([["kept"]]);
  expect(ids(held.current())).toEqual(["kept"]);
});

test("a first read that fails after another server leaves the inbox empty", async () => {
  const { held } = holder();
  await held.read(() => Promise.resolve(inbox("old")));
  held.reset();
  await expect(held.read(() => Promise.reject(new Error("down")))).rejects.toThrow("down");
  expect(ids(held.current())).toEqual([]);
});

test("a failed read keeps what is held, and no server reads nothing", async () => {
  const { held, shown } = holder();
  await held.read(() => Promise.resolve(inbox("a")));
  await expect(held.read(() => Promise.reject(new Error("down")))).rejects.toThrow("down");
  expect(ids(held.current())).toEqual(["a"]);
  expect(await held.read(() => undefined)).toBeUndefined();
  expect(shown).toEqual([["a"]]);
});

test("the Inbox page's list shares the order: its newer answer drops an older held read", async () => {
  const { held, shown } = holder();
  const slow = later<Inbox>();
  const reading = held.read(() => slow.promise);
  const page = held.ticket();
  expect(held.accept(page)).toBe(true);
  held.give(inbox("page"));
  slow.done(inbox("old"));
  await reading;
  expect(shown).toEqual([["page"]]);
});
