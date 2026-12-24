import { afterAll, describe, expect, test } from "bun:test";
import { changeEventStream, chatEventStream } from "../../src/connection/stream.ts";
import { API, schemaProblem } from "../../src/connection/api.ts";
import { BOT_OBJECT_TYPE, getBot } from "../../src/bots/bots.ts";
import { NODE_ID, NODE_TYPE } from "../../src/connection/tailnet/index.ts";
import { readEvents, type ChangeEvent, type StreamEvent } from "../../desktop/src/api/operad-api.ts";
import {
  createClientToken,
  markClientTokenUsed,
  revokeClientToken,
  servedProjectsFact,
  verifyClientToken,
  type Fact,
} from "../../src/index.ts";
import { cleanupTempRoots, waitUntil } from "../support.ts";
import { forgetUsageReadings, readAgentUsage, watchAgentUsage } from "../../src/agents/usage/index.ts";
import { testEnv } from "../agents/usage/support.ts";
import { httpFixture, type HttpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

/** The change stream over HTTP, each event checked against the description. */
async function followChanges(f: HttpFixture, lastEventId?: string) {
  const abort = new AbortController();
  const response = await f.api.changeEvents(lastEventId, abort.signal);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const events = readEvents<ChangeEvent>(response);
  return {
    async next(): Promise<StreamEvent<ChangeEvent>> {
      const result = await events.next();
      if (result.done === true) throw new Error("the stream ended");
      expect(schemaProblem(API, { $ref: "#/components/schemas/ChangeEvent" }, result.value.data, "the event")).toBeUndefined();
      return result.value;
    },
    close: () => abort.abort(),
  };
}

const openTask = async (f: HttpFixture, title: string): Promise<string> =>
  (await f.api.openTask("alpha", { title, text: `do ${title}` })).id;

describe("the change stream", () => {
  test("a reading of a plan that ends is told once, and the read that follows gets it and starts no other", async () => {
    forgetUsageReadings();
    const reads: ((snapshot: { windows: { label: string; usedPercent: number }[] }) => void)[] = [];
    const sources = [
      {
        id: "claude",
        title: "Claude",
        available: () => Promise.resolve(true),
        read: () => new Promise<{ windows: { label: string; usedPercent: number }[] }>((resolve) => reads.push(resolve)),
      },
    ];
    const f = await httpFixture({
      readUsage: () => readAgentUsage({ agents: ["claude"], sources, env: testEnv() }),
      watchUsage: watchAgentUsage,
    });
    const stream = await followChanges(f);
    expect((await f.api.readAgentUsage()).usage).toEqual([{ id: "claude", title: "Claude", windows: [], stale: false }]);
    await waitUntil(() => reads.length === 1);
    reads[0]?.({ windows: [{ label: "5h", usedPercent: 10 }] });
    expect((await stream.next()).data).toEqual({ type: "usage" });
    expect((await f.api.readAgentUsage()).usage[0]?.windows).toEqual([{ label: "5h", leftPercent: 90 }]);
    expect(reads).toHaveLength(1);
    stream.close();
    await f.stop();
    forgetUsageReadings();
  });

  test("a task's state change is sent with its id and owner, and no content", async () => {
    const f = await httpFixture();
    const task = await openTask(f, "one");
    const stream = await followChanges(f);
    f.alpha.tasks.finishWork(task);
    const event = await stream.next();
    expect(event.data).toEqual({ type: "task", task, owner: { type: "project", id: "alpha" } });
    expect(event.id).toBeDefined();
    stream.close();
    await f.stop();
  });

  test("a task that is removed is sent, so the lists read again", async () => {
    const f = await httpFixture();
    const task = await openTask(f, "one");
    const stream = await followChanges(f);
    f.store.purge([{ type: "task", id: task }], "test");
    expect((await stream.next()).data).toEqual({ type: "task", task, owner: { type: "project", id: "alpha" } });
    stream.close();
    await f.stop();
  });

  test("the streams ask the store for what they send alone, and for no stored object's data", async () => {
    const f = await httpFixture();
    const task = await openTask(f, "one");
    const facts: Fact[] = [];
    const watch = f.store.watch.bind(f.store);
    f.store.watch = (listener, options) =>
      watch((fact) => {
        facts.push(fact);
        listener(fact);
      }, options);
    f.store.put("mcp-told", "lead/one", { key: "", reports: 0, questions: [] }, "test");
    f.store.put("task-text", `${task}/result`, { value: "long" }, "test");
    f.store.put("chat", "another", { agent: "fake" }, "test");
    const tail = { lastEventId: "0", authorised: () => true, track: () => () => undefined };
    const changes = changeEventStream(f.resources, tail);
    expect(new Set(facts.map((fact) => fact.object?.type))).not.toContain("mcp-told");
    expect(new Set(facts.map((fact) => fact.object?.type))).not.toContain("task-text");
    expect(facts.some((fact) => fact.object?.id === task)).toBe(true);
    expect(facts.filter((fact) => fact.kind === "object.put").every((fact) => fact.payload === null)).toBe(true);
    facts.length = 0;
    const chat = chatEventStream(f.resources, { ...tail, chat: "bot-helper" });
    expect(facts.filter((fact) => fact.object?.type === "chat" && fact.object.id !== "bot-helper")).toEqual([]);
    expect(facts.filter((fact) => fact.object?.type === "task")).toEqual([]);
    await changes.body?.cancel();
    await chat.body?.cancel();
    await f.stop();
  });

  test("a task that opens, and a rename, are sent", async () => {
    const f = await httpFixture();
    const stream = await followChanges(f);
    const task = await openTask(f, "one");
    expect((await stream.next()).data).toMatchObject({ type: "task", task });
    f.alpha.tasks.rename(task, "renamed");
    expect((await stream.next()).data).toMatchObject({ type: "task", task });
    stream.close();
    await f.stop();
  });

  test("a question opened and ended is sent with its chat", async () => {
    const f = await httpFixture();
    const task = await openTask(f, "one");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    const count = f.adapter.sessions.length;
    const round = f.chats.sendMessage(task, { text: "start" });
    await waitUntil(() => f.adapter.sessions.length > count);
    const session = f.adapter.lastSession;
    if (session === undefined) throw new Error("no session");
    const stream = await followChanges(f);
    session.ask({ id: "q1", prompt: "Which branch?", freeText: true });
    expect((await stream.next()).data).toEqual({ type: "question", chat: task });
    session.end("done");
    await round;
    // The question ends with the reply.
    expect((await stream.next()).data).toEqual({ type: "question", chat: task });
    stream.close();
    await f.stop();
  });

  test("a change of the list of served projects is sent, with no content", async () => {
    const f = await httpFixture();
    const stream = await followChanges(f);
    f.store.append([servedProjectsFact()]);
    const event = await stream.next();
    expect(event.data).toEqual({ type: "projects" });
    expect(event.id).toBeDefined();
    stream.close();
    await f.stop();
  });

  test("a bot and a waiting login are sent, and a login that stays is not sent again", async () => {
    const f = await httpFixture();
    const stream = await followChanges(f);
    const bot = f.bots.apply({ name: "second", agent: "fake", model: "small" });
    expect((await stream.next()).data).toEqual({ type: "bot", bot: bot.id });
    const node = { state: "needs login", enabled: true, authUrl: "https://login.example/a", checkedAt: 5 };
    f.store.put(NODE_TYPE, NODE_ID, node, "test");
    expect((await stream.next()).data).toEqual({ type: "login" });
    // The same link checked again changes nothing a person sees; the next event is the task's.
    f.store.put(NODE_TYPE, NODE_ID, { ...node, checkedAt: 9 }, "test");
    const task = await openTask(f, "after");
    expect((await stream.next()).data).toMatchObject({ type: "task", task });
    stream.close();
    await f.stop();
  });

  test("a tailnet node that comes up, with no login link before or after, is sent so an open settings page reads it", async () => {
    const f = await httpFixture();
    const node = { state: "stopped", enabled: true, hostname: "operad-test", checkedAt: 5 };
    f.store.put(NODE_TYPE, NODE_ID, node, "test");
    const stream = await followChanges(f);
    // Read again with nothing a person sees changed: not sent.
    f.store.put(NODE_TYPE, NODE_ID, { ...node, checkedAt: 6 }, "test");
    f.store.put(
      NODE_TYPE,
      NODE_ID,
      { ...node, state: "running", selfName: "operad-test.example.ts.net", selfAddress: "100.64.0.7", checkedAt: 7 },
      "test",
    );
    expect((await stream.next()).data).toEqual({ type: "login" });
    const task = await openTask(f, "after");
    expect((await stream.next()).data).toMatchObject({ type: "task", task });
    stream.close();
    await f.stop();
  });

  test("a bot is sent when what the list shows of it changes, is created or is removed, and not for a stored change nobody sees", async () => {
    const f = await httpFixture();
    const bot = f.bots.apply({ name: "first", agent: "fake", model: "small" });
    const stream = await followChanges(f);
    // The same model saved again, and a save that changes nothing the list shows: facts are stored, nothing is sent.
    f.bots.apply({ ...getBot(f.store, bot.id), model: "small" });
    f.bots.apply(getBot(f.store, bot.id));
    // A new model is what the list shows, and the first event: the two silent changes before it sent none.
    f.bots.apply({ ...getBot(f.store, bot.id), model: "large" });
    expect((await stream.next()).data).toEqual({ type: "bot", bot: bot.id });
    // A new name is what the list shows too: one event.
    const stored = f.store.get(BOT_OBJECT_TYPE, bot.id);
    expect(stored).toBeDefined();
    f.store.put(BOT_OBJECT_TYPE, bot.id, { ...stored?.data, name: "first, renamed" }, "test");
    expect((await stream.next()).data).toEqual({ type: "bot", bot: bot.id });
    // The rename was one event: the next one is the task's.
    const renamedTask = await openTask(f, "after the rename");
    expect((await stream.next()).data).toMatchObject({ type: "task", task: renamedTask });
    // The task goes on and says more of its own; only the bot events are looked for from here.
    const botEvent = async () => {
      let data = (await stream.next()).data;
      while (data.type === "task") data = (await stream.next()).data;
      return data;
    };
    const second = f.bots.apply({ name: "second", agent: "fake", model: "small" });
    expect(await botEvent()).toEqual({ type: "bot", bot: second.id });
    f.bots.remove(second.id);
    expect(await botEvent()).toEqual({ type: "bot", bot: second.id });
    stream.close();
    await f.stop();
  });

  test("a task moved to the front of its queue is sent", async () => {
    const f = await httpFixture();
    const task = await openTask(f, "one");
    const stream = await followChanges(f);
    f.alpha.tasks.moveToFront(task);
    expect((await stream.next()).data).toMatchObject({ type: "task", task });
    stream.close();
    await f.stop();
  });

  test("a change nobody sees is not sent", async () => {
    const f = await httpFixture();
    const hidden = await openTask(f, "hidden");
    const shown = await openTask(f, "shown");
    const stream = await followChanges(f);
    // A report is stored on the task but does not change its row.
    f.alpha.tasks.report(hidden, "something");
    f.alpha.tasks.rename(shown, "seen");
    const event = await stream.next();
    expect(event.data).toMatchObject({ type: "task", task: shown });
    // The same row again is not sent either.
    f.alpha.tasks.report(shown, "again");
    f.alpha.tasks.finishWork(hidden);
    expect((await stream.next()).data).toMatchObject({ type: "task", task: hidden });
    stream.close();
    await f.stop();
  });

  test("starts at the present, and a reconnect with the last id gets what it missed", async () => {
    const f = await httpFixture();
    const before = await openTask(f, "before");
    const first = await followChanges(f);
    const during = await openTask(f, "during");
    const seen = await first.next();
    expect(seen.data).toMatchObject({ type: "task", task: during });
    first.close();
    // Missed while away.
    f.alpha.tasks.rename(before, "missed one");
    f.alpha.tasks.rename(during, "missed two");
    const again = await followChanges(f, seen.id);
    // Each task changed while away is sent once, whatever its facts were.
    const got = new Set([(await again.next()).data, (await again.next()).data].map((event) => (event.type === "task" ? event.task : "")));
    expect(got).toEqual(new Set([before, during]));
    again.close();
    // Without an id nothing old is sent.
    const fresh = await followChanges(f);
    const last = await openTask(f, "last");
    expect((await fresh.next()).data).toMatchObject({ type: "task", task: last });
    fresh.close();
    await f.stop();
  });

  test("a last id that is not an id of the stream is refused", async () => {
    const f = await httpFixture();
    const error = await f.api.changeEvents("nope").catch((thrown: unknown) => thrown);
    expect(String(error)).toContain("Last-Event-ID");
    await f.stop();
  });

  test("is closed when the client's token is revoked", async () => {
    const f = await httpFixture();
    const mac = createClientToken(f.store, { client: "mac" }).token;
    const ended = Promise.withResolvers<void>();
    const response = changeEventStream(f.resources, {
      lastEventId: null,
      authorised: () => verifyClientToken(f.store, mac) !== undefined,
      track: () => () => ended.resolve(),
    });
    markClientTokenUsed(f.store, "mac", f.now);
    revokeClientToken(f.store, "mac");
    await ended.promise;
    expect(await response.text()).toStartWith(": open");
    await f.stop();
  });

  test("a heartbeat of the injected clock keeps it written to, and a reader that does not read is closed", async () => {
    const f = await httpFixture();
    let closed = false;
    const response = changeEventStream(
      { ...f.resources, heartbeatMs: 15_000, streamLimitBytes: 40 },
      { lastEventId: null, authorised: () => true, track: () => () => void (closed = true) },
    );
    // Nothing reads: the heartbeats pile up past the limit, and are dropped at the close.
    for (let beat = 0; beat < 10 && !closed; beat += 1) f.beats.fireTimeoutsOf(15_000);
    expect(closed).toBe(true);
    expect(await response.text()).toBe(": open\n\n");
    await f.stop();
  });
});
