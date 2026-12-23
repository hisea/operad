/** The one read of a bot's page (`GET /v1/bots/{bot}/page`) and the events that say to read it again. */

import { afterAll, describe, expect, test } from "bun:test";

import type { ChangeEvent } from "../../desktop/src/api/operad-api.ts";
import { readEvents } from "../../desktop/src/api/operad-api.ts";
import { cleanupTempRoots } from "../support.ts";
import { chatEvent, httpFixture, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

let said = 0;

function say(f: HttpFixture, chat: string, text: string, role: "person" | "agent" | "note" = "person"): void {
  said += 1;
  f.store.append([{ kind: "chat.message", payload: { id: `m-page-${said}`, role, text, attachments: [] }, cause: "test", object: { type: "chat", id: chat } }]);
}

function ask(f: HttpFixture, chat: string): void {
  // A task's chat is there once its round began; a question of a chat that is not there is not listed.
  if (f.chats.head(chat) === undefined) f.chats.open({ id: chat, agent: "fake", folder: f.root, access: { level: "full" } });
  f.store.append([{ kind: "chat.question", payload: { id: `q-${chat}`, prompt: "Which one?" }, cause: "test", object: { type: "chat", id: chat } }]);
}

function openOwn(f: HttpFixture, id: string, rules: Parameters<HttpFixture["alpha"]["tasks"]["open"]>[0]["rules"] = {}, confirmed = true): string {
  return f.alpha.tasks.open(
    { id, title: id, owner: { type: "bot", id: "helper" }, opener: { type: "chat", id: "bot-helper" }, message: id, rules },
    ...(confirmed ? [{ confirmed: true } as const] : []),
  ).id;
}

const DAILY = { start: { kind: "calendar" as const, days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" } };

describe("a bot's page in one read", () => {
  test("a bot with nothing has its groups empty", async () => {
    const f = await httpFixture();
    expect(await f.api.readBotPage("helper")).toEqual({ main: { working: false, waiting: false }, topics: [], closedTopics: 0, tasks: [], scheduled: [] });
    await f.stop();
  });

  test("the own chat's last words, and the open topics by last use with what each waits for; closed ones are only counted", async () => {
    const f = await httpFixture();
    f.setChatNow(2_000);
    const notes = await f.api.makeTopic("helper", { title: "Release notes" });
    const tea = await f.api.makeTopic("helper", { title: "Tea" });
    const old = await f.api.makeTopic("helper", { title: "Old" });
    await f.api.closeTopic(old.chat);
    f.setStoreNow(3_000);
    say(f, "bot-helper", "what merged?");
    say(f, "bot-helper", "Three merges yesterday.\nand more", "agent");
    // Notes of the server's are not the last thing said, however many came after it.
    for (let at = 0; at < 20; at += 1) say(f, "bot-helper", `note ${at}`, "note");
    f.setStoreNow(4_000);
    say(f, notes.chat, "a first draft", "agent");
    f.setStoreNow(5_000);
    say(f, tea.chat, "85 degrees", "agent");
    ask(f, notes.chat);

    const page = await f.api.readBotPage("helper");
    expect(page.main).toEqual({ lastLine: "Three merges yesterday.", lastAt: 3_000, working: false, waiting: false });
    expect(page.topics.map((item) => [item.topic.title, item.topic.lastLine, item.topic.lastAt, item.waiting, item.working])).toEqual([
      ["Tea", "85 degrees", 5_000, false, false],
      ["Release notes", "a first draft", 4_000, true, false],
    ]);
    expect(page.closedTopics).toBe(1);
    await f.stop();
  });

  test("a chat with its reply running works, on its row and on a topic's; a question makes the own chat wait", async () => {
    const f = await httpFixture();
    const topic = await f.api.makeTopic("helper", { title: "Tea" });
    await f.api.sendMessage("bot-helper", { text: "go" });
    const own = await f.adapter.session();
    await f.api.sendMessage(topic.chat, { text: "go" });
    const other = await f.adapter.session();
    ask(f, "bot-helper");
    const page = await f.api.readBotPage("helper");
    expect(page.main).toMatchObject({ working: true, waiting: true });
    expect(page.topics.map((item) => [item.working, item.waiting])).toEqual([[true, false]]);
    own.end();
    other.end();
    await chatEvent(f, "bot-helper", "message", 2);
    expect((await f.api.readBotPage("helper")).main).toMatchObject({ working: false });
    await f.stop();
  });

  test("the chats that wait are the chats the open questions are listed of, whatever became of a question", async () => {
    const f = await httpFixture();
    const put = (chat: string, kind: string, payload: Record<string, string>): void => {
      if (f.chats.head(chat) === undefined) f.chats.open({ id: chat, agent: "fake", folder: f.root, access: { level: "full" } });
      f.store.append([{ kind, payload, cause: "test", object: { type: "chat", id: chat } }]);
    };
    ask(f, "open");
    ask(f, "ended");
    put("ended", "chat.question-end", { id: "q-ended", reason: "closed" });
    ask(f, "asked-again");
    put("asked-again", "chat.question-end", { id: "q-asked-again", reason: "answered" });
    put("asked-again", "chat.question", { id: "q-2", prompt: "And now?" });
    // A fact that is no question: the history's reader passes over it.
    put("unreadable", "chat.question", { id: "q-unreadable" });
    ask(f, "closed-chat");
    await f.api.closeTopic((await f.api.makeTopic("helper")).chat);
    f.chats.setClosed("closed-chat", true);
    const asking = await f.chats.askingChats();
    expect(asking).toEqual(["asked-again", "closed-chat", "open"]);
    expect([...(await f.chats.openQuestions()).keys()]).toEqual([...asking]);
    await f.stop();
  });

  test("the open one-off tasks, not the finished, the repeating or their runs; a run that waits shows on its repeating task", async () => {
    const f = await httpFixture();
    const daily = openOwn(f, "daily", DAILY);
    f.alpha.tasks.runNow(daily);
    const run = f.alpha.tasks.list({ owner: { type: "bot", id: "helper" } }).find((task) => task.seriesId === daily);
    if (run === undefined) throw new Error("no run");
    expect(f.alpha.tasks.start(run.id).state).toBe("working");
    const open = openOwn(f, "compare");
    const closed = openOwn(f, "dropped");
    f.alpha.tasks.close(closed);
    let page = await f.api.readBotPage("helper");
    expect(page.tasks.map((item) => [item.task.id, item.asking])).toEqual([[open, false]]);
    expect(page.scheduled.map((item) => [item.scheduled.id, item.waiting?.id])).toEqual([[daily, undefined]]);

    page = await f.api.readBotPage("helper");
    expect(page.tasks.map((item) => item.task.id)).toEqual([open]);
    expect(page.scheduled[0]?.scheduled.runCount).toBe(1);
    expect(page.scheduled[0]?.waiting).toBeUndefined();

    // A question of the run's makes it wait; so does a question of a one-off task.
    ask(f, run.id);
    ask(f, open);
    page = await f.api.readBotPage("helper");
    expect(page.scheduled[0]?.waiting?.id).toBe(run.id);
    expect(page.tasks[0]?.asking).toBe(true);
    await f.stop();
  });

  test("a repeating task that waits to be confirmed waits on its own row, and a bot the server does not have is refused", async () => {
    const f = await httpFixture();
    const proposed = openOwn(f, "proposed", DAILY, false);
    const page = await f.api.readBotPage("helper");
    expect(page.scheduled[0]?.scheduled).toMatchObject({ id: proposed, confirmed: false });
    expect(page.scheduled[0]?.waiting?.id).toBe(f.alpha.tasks.get(proposed)?.state === "pending" ? proposed : undefined);
    await expect(f.api.readBotPage("nobody")).rejects.toMatchObject({ status: 404 });
    await f.stop();
  });

  test("a message in the bot's own chat says to read the page again", async () => {
    const f = await httpFixture();
    await f.api.makeTopic("helper");
    say(f, "bot-helper.topic-1", "before");
    const abort = new AbortController();
    const events = readEvents<ChangeEvent>(await f.api.changeEvents(undefined, abort.signal));
    say(f, "bot-helper", "hello");
    expect((await events.next()).value?.data).toEqual({ type: "topics", bot: "helper" });
    abort.abort();
    await f.stop();
  });
});
