// The rules of the Mac's notifications: what a notification says and opens, and what one inbox after another shows and takes away.
import { describe, expect, test } from "bun:test";
import type { InboxItem, TaskSummary } from "../../src/api/operad-api";
import { compareInboxes, isInView, MORE_ID, noticeId, noticeOf, noticeTarget, type NoticeChange, type NoticeState } from "../../src/logic/notices";

const summary = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  title: `task ${id}`,
  owner: { type: "project", id: "p1" },
  state: "pending",
  reason: `why ${id}`,
  queue: "default",
  chat: `chat-${id}`,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const task = (id: string, extra: Partial<TaskSummary> = {}): InboxItem => ({ kind: "task", task: summary(id, extra) });
const question = (chat: string, id: string, text: string, asked?: TaskSummary): InboxItem => ({
  kind: "question",
  chat,
  question: { id, text, askedAt: 1 },
  ...(asked === undefined ? {} : { task: asked }),
});
const login = (url: string): InboxItem => ({ kind: "login", prompt: "Log in to Tailscale", url });

const loud = (_item: InboxItem): boolean => false;
const nameOf = (chat: string): string | undefined => (chat === "bot-ada" ? "Ada" : undefined);

/** The state after the first inbox. */
function after(items: readonly InboxItem[]): NoticeState {
  return compareInboxes(undefined, items, loud, nameOf).state;
}
const next = (before: NoticeState, items: readonly InboxItem[], quiet = loud): NoticeChange => compareInboxes(before, items, quiet, nameOf);
const titles = (change: NoticeChange): string[] => change.show.map((notice) => notice.title);

describe("what a notification says and opens", () => {
  test("a task: its title, the line of its inbox row, and its chat", () => {
    const notice = noticeOf(task("t1"), nameOf);
    expect(notice).toEqual({ id: "chat:chat-t1|task:t1", title: "task t1", body: "why t1" });
    expect(noticeTarget(notice.id)).toEqual({ page: "chat", chat: "chat-t1" });
  });

  test("a task with no title shows its id, and one with no reason has no text", () => {
    const { title: _title, reason: _reason, ...bare } = summary("t1");
    expect(noticeOf({ kind: "task", task: bare }, nameOf)).toEqual({ id: "chat:chat-t1|task:t1", title: "t1" });
    expect(noticeOf(task("t1", { title: " " }), nameOf).title).toBe("t1");
  });

  test("a question: the name of its task, else of its bot, and the first line of the question", () => {
    expect(noticeOf(question("chat-t1", "q1", "\nWhich color?\nRed or blue."), nameOf)).toMatchObject({ title: "Chat", body: "Which color?" });
    expect(noticeOf(question("chat-t1", "q1", "Which color?", summary("t1")), nameOf).title).toBe("task t1");
    const asked = noticeOf(question("bot-ada", "q2", "Remember this?"), nameOf);
    expect(asked.title).toBe("Ada");
    expect(noticeTarget(asked.id)).toEqual({ page: "chat", chat: "bot-ada" });
  });

  test("a question of a chain's link opens the chain", () => {
    const chain = summary("t1", { progress: [] });
    expect(noticeTarget(noticeId(question("chat-t1-2", "q1", "Go on?", chain)))).toEqual({ page: "chat", chat: "chat-t1" });
  });

  test("the login: operad, its prompt, and the inbox; its link is not in the id", () => {
    const notice = noticeOf(login("https://login.example.test/secret"), nameOf);
    expect(notice).toEqual({ id: "inbox|login", title: "operad", body: "Log in to Tailscale" });
    expect(noticeTarget(notice.id)).toEqual({ page: "inbox" });
  });

  test("a chat's id goes through the notification's id whatever it holds, and an id that names no chat opens the inbox", () => {
    expect(noticeTarget(noticeId(question("a|b/c:d 你", "q1", "x")))).toEqual({ page: "chat", chat: "a|b/c:d 你" });
    for (const id of ["", "other", "chat:|task:t1", "chat:%E0|x", MORE_ID]) expect(noticeTarget(id)).toEqual({ page: "inbox" });
  });
});

describe("one inbox after another", () => {
  test("what is there at first is not told, then or later", () => {
    const first = compareInboxes(undefined, [task("t1")], loud, nameOf);
    expect(first.show).toEqual([]);
    expect(next(first.state, [task("t1")]).show).toEqual([]);
  });

  test("a new item is told once, also when its text changes while it waits", () => {
    const came = next(after([task("t1")]), [task("t1"), task("t2")]);
    expect(titles(came)).toEqual(["task t2"]);
    const changed = next(came.state, [task("t1"), task("t2", { reason: "another", updatedAt: 9 })]);
    expect(changed).toMatchObject({ show: [], close: [] });
  });

  test("an item that left is taken away, and told again when it is back", () => {
    const came = next(after([]), [task("t1")]);
    const left = next(came.state, []);
    expect(left).toMatchObject({ close: ["chat:chat-t1|task:t1"], show: [] });
    expect(next(left.state, []).close).toEqual([]);
    expect(titles(next(left.state, [task("t1")]))).toEqual(["task t1"]);
  });

  test("an item that was not told is not taken away", () => {
    expect(next(after([task("t1")]), []).close).toEqual([]);
  });

  test("an item that comes while it is quiet is never told", () => {
    const quiet = next(after([]), [task("t1"), task("t2")], (item) => item.kind === "task" && item.task.id === "t1");
    expect(titles(quiet)).toEqual(["task t2"]);
    expect(next(quiet.state, [task("t1"), task("t2")]).show).toEqual([]);
  });

  test("a login whose link was made anew is the same login", () => {
    const came = next(after([]), [login("https://a.test/1")]);
    expect(titles(came)).toEqual(["operad"]);
    expect(next(came.state, [login("https://a.test/2")])).toMatchObject({ show: [], close: [] });
  });

  test("three at once are three; of more, three and one line for the rest", () => {
    const items = ["1", "2", "3", "4", "5", "6", "7"].map((id) => task(id));
    expect(titles(next(after([]), items.slice(0, 3)))).toEqual(["task 1", "task 2", "task 3"]);
    expect(titles(next(after([]), items.slice(0, 4))).at(-1)).toBe("1 more is waiting for you");
    const many = next(after([]), items);
    expect(titles(many)).toEqual(["task 1", "task 2", "task 3", "4 more are waiting for you"]);
    expect(many.show.at(-1)?.id).toBe(MORE_ID);
  });

  test("the line for the rest goes as soon as one it counts left, as its number is wrong then", () => {
    const items = ["1", "2", "3", "4", "5"].map((id) => task(id));
    const many = next(after([]), items);
    // One with a notification of its own leaves: the line's number still holds.
    expect(next(many.state, items.slice(1))).toMatchObject({ close: ["chat:chat-1|task:1"], show: [] });
    const one = next(many.state, items.slice(0, 4));
    expect(one).toMatchObject({ close: [MORE_ID], show: [] });
    expect(next(one.state, items.slice(0, 4))).toMatchObject({ close: [], show: [] });
    expect(next(many.state, items.slice(0, 3))).toMatchObject({ close: [MORE_ID], show: [] });
  });

  test("a line that was taken away is not taken away again, and a later one is", () => {
    const items = ["1", "2", "3", "4", "5"].map((id) => task(id));
    const more = ["6", "7", "8", "9"].map((id) => task(id));
    const one = next(next(after([]), items).state, items.slice(0, 4));
    expect(next(one.state, items.slice(0, 3))).toMatchObject({ close: [], show: [] });
    const later = next(one.state, [...items.slice(0, 4), ...more]);
    expect(next(later.state, [...items.slice(0, 4), ...more.slice(0, 3)]).close).toEqual([MORE_ID]);
  });

  test("a new line counts the earlier ones that still wait, and takes the place of the one before", () => {
    const items = ["1", "2", "3", "4", "5"].map((id) => task(id));
    const more = ["6", "7", "8", "9"].map((id) => task(id));
    const many = next(after([]), items);
    const one = next(many.state, items.slice(0, 4));
    const later = next(one.state, [...items.slice(0, 4), ...more]);
    expect(titles(later)).toEqual(["task 6", "task 7", "task 8", "2 more are waiting for you"]);
    // One leaves as others come: the new line replaces the old one, which is not taken away first.
    const atOnce = next(many.state, [...items.slice(0, 4), ...more]);
    expect(titles(atOnce)).toEqual(["task 6", "task 7", "task 8", "2 more are waiting for you"]);
    expect(atOnce.close).toEqual([]);
  });
});

describe("what the person has in front of them", () => {
  test("the inbox has every item; a chat has its own; nothing in front has none", () => {
    const asked = question("chat-t1-2", "q1", "Go on?", summary("t1", { progress: [] }));
    for (const item of [task("t1"), asked, login("https://a.test")]) {
      expect(isInView(item, { inbox: true, chats: [] })).toBe(true);
      expect(isInView(item, undefined)).toBe(false);
      expect(isInView(item, { inbox: false, chats: ["chat-t2"] })).toBe(false);
    }
    expect(isInView(task("t1"), { inbox: false, chats: ["chat-t1"] })).toBe(true);
    // A link's question is seen in the chain's chat and in the link's own.
    expect(isInView(asked, { inbox: false, chats: ["chat-t1"] })).toBe(true);
    expect(isInView(asked, { inbox: false, chats: ["chat-t1-2"] })).toBe(true);
  });
});
