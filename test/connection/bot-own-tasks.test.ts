/** The tasks of a bot itself: read, answered, renamed, closed and told of like a project's, and never another bot's. */

import { afterAll, describe, expect, test } from "bun:test";
import { createSessionToken, openBotFeeds } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const START = Date.parse("2026-03-02T12:00:00Z");
const DAY = 86_400_000;
const DAILY = { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], time: "09:00", zone: "UTC" };

function botToken(f: Fixture, bot: string): string {
  return createSessionToken(f.store, { session: `bot:${bot}`, projects: [], bot }).token;
}

async function timed(): Promise<{ f: Fixture; now: { value: number } }> {
  const now = { value: START };
  return { f: await fixture({ clock: () => now.value }), now };
}

/** Waits, on the store's own facts, until a chat has this many messages. */
async function messagesReach(f: Fixture, chat: string, count: number): Promise<void> {
  let stop: (() => void) | undefined;
  const reached = new Promise<void>((resolve) => {
    const check = (): void => {
      void f.chats.get(chat).then((found) => {
        if ((found?.messages.length ?? 0) >= count) resolve();
      });
    };
    stop = f.store.watch(check);
    check();
  });
  try {
    await reached;
  } finally {
    stop?.();
  }
}

describe("a bot's own tasks", () => {
  test("are listed, read, replied to, renamed and closed with the normal tools, by their bot only", async () => {
    const { f } = await timed();
    const ada = botToken(f, "ada");
    const bob = botToken(f, "bob");
    const id = String((await ok(f, "open_task", { title: "one", text: "look" }, ada)).task);
    const listed = (await ok(f, "list_tasks", {}, ada)).tasks as Record<string, unknown>[];
    expect(listed).toEqual([expect.objectContaining({ task: id, bot: "ada", title: "one" })]);
    expect(((await ok(f, "list_tasks", {}, bob)).tasks as unknown[]).length).toBe(0);
    expect(await ok(f, "read_task", { task: id }, ada)).toMatchObject({
      task: id,
      bot: "ada",
      opened_by_you: true,
      instructions: [{ text: "look" }],
    });
    expect(await refused(f, "read_task", { task: id }, bob)).toContain("no task");
    expect(await ok(f, "rename_task", { task: id, title: "two" }, ada)).toEqual({ task: id, title: "two" });
    expect(await refused(f, "rename_task", { task: id, title: "x" }, bob)).toContain("no task");
    expect((await ok(f, "reply_to_task", { task: id, text: "more" }, ada)).task).toBe(id);
    expect(f.home.get(id)?.messages.map((message) => message.text)).toEqual(["look", "more"]);
    expect(await refused(f, "reply_to_task", { task: id, text: "more" }, bob)).toContain("no task");
    expect(await refused(f, "close_task", { task: id }, bob)).toContain("no task");
    expect(await ok(f, "close_task", { task: id }, ada)).toMatchObject({ task: id, state: "closed" });
    await f.stop();
  });

  test("a project's tasks are listed with them, and a lead's session sees no bot's task", async () => {
    const { f } = await timed();
    const ada = botToken(f, "ada");
    const own = String((await ok(f, "open_task", { title: "own", text: "x" }, ada)).task);
    const project = String((await ok(f, "open_task", { project: "alpha", title: "proj", text: "x" }, ada)).task);
    const ids = ((await ok(f, "list_tasks", {}, ada)).tasks as { task: string }[]).map((item) => item.task);
    expect(ids.sort()).toEqual([own, project].sort());
    const lead = ((await ok(f, "list_tasks")).tasks as { task: string }[]).map((item) => item.task);
    expect(lead).toEqual([project]);
    expect(await refused(f, "read_task", { task: own })).toContain("no task");
    await f.stop();
  });

  test("a run of a scheduled one that ends tells the bot's chat once, with its result, also over a restart", async () => {
    const { f, now } = await timed();
    f.chats.open({ id: "bot-ada", agent: "fake", folder: f.root });
    f.chats.open({ id: "bot-bob", agent: "fake", folder: f.root });
    const feeds = (): ReturnType<typeof openBotFeeds> =>
      openBotFeeds({ store: f.store, chats: f.chats, served: [], tasks: f.home, log: (line) => f.logged.push(line) });
    const first = feeds();
    await ok(f, "open_task", { title: "Morning", text: "look at the logs", start: DAILY }, botToken(f, "ada"));
    f.home.setProjectSettings("bot:ada", {
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 1 } },
    } as never);
    now.value = START + 2 * DAY;
    const run = f.home.tick().opened[0];
    if (run === undefined) throw new Error("no run");
    f.home.startQueued();
    f.home.finishWork(run.id, { result: "found 3 errors" });
    f.home.checkPassed(run.id);
    f.home.accept(run.id, "person");
    expect(f.home.get(run.id)?.state).toBe("done");
    await messagesReach(f, "bot-ada", 1);
    const told = async (): Promise<string[]> =>
      ((await f.chats.get("bot-ada"))?.messages ?? [])
        .map((message) => message.text)
        .filter((text) => text.includes(run.id));
    const texts = await told();
    expect(texts.filter((text) => text.includes("is done") && text.includes("found 3 errors"))).toHaveLength(1);
    // The server starts again: the same feed opened over the same store repeats nothing.
    first.close();
    const again = feeds();
    // Another own task's news comes after anything the restart might repeat.
    const other = String((await ok(f, "open_task", { title: "x", text: "x" }, botToken(f, "ada"))).task);
    f.home.close(other);
    await messagesReach(f, "bot-ada", 2);
    expect((await told()).filter((text) => text.includes("is done"))).toHaveLength(1);
    expect(((await f.chats.get("bot-bob"))?.messages ?? []).length).toBe(0);
    again.close();
    await f.stop();
  });
});
