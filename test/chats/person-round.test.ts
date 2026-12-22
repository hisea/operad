/**
 * Whose round takes a place of its agent (ADR 0002 D8): one the person started
 * in a chat that is no task's starts at once and is not counted; every other
 * waits under the limit, and gives way when the person writes in its chat.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AgentLimiter,
  AgentSessions,
  openChats,
  openStore,
  type AgentPlace,
  type ChatMcp,
  type ChatMessageSender,
  type ChatRoundPlace,
  type SendMessageInput,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});
afterAll(cleanupTempRoots);

const SERVER: ChatMessageSender = { type: "server" };

interface Extra {
  readonly mcpFor?: () => Promise<ChatMcp | undefined>;
  readonly newMessageId?: () => string;
}

/** A bot's chat "c" and a task's chat "t" on one agent with one place, which a task "T-1" holds when `full`. */
async function world(full: boolean, extra: Extra = {}) {
  const root = await tempRoot();
  const adapter = new AwaitedAdapter("fake");
  const limiter = new AgentLimiter();
  const store = openStore({ path: join(root, "store.sqlite") });
  stops.push(() => store.close());
  const chats = openChats({
    store,
    adapters: [adapter],
    sessions: new AgentSessions({ limiter }),
    taskChat: (id) => id === "t",
    attachmentsDir: join(root, "attachments"),
    ...extra,
  });
  chats.open({ id: "c", agent: "fake", folder: root });
  chats.open({ id: "t", agent: "fake", folder: root });
  const task: AgentPlace | undefined = full ? limiter.tryAcquire("fake", { holder: "T-1" }) : undefined;
  /** How the round of a chat stands, as it is told; `reaches` resolves at the first that fits. */
  const follow = (chat: string) => {
    const told: ChatRoundPlace[] = [];
    const looks = new Set<() => void>();
    stops.push(
      chats.watchPlace(chat, (place) => {
        told.push(place);
        for (const look of [...looks]) look();
      }),
    );
    return {
      told,
      reaches: (fits: (place: ChatRoundPlace) => boolean): Promise<void> =>
        new Promise((resolve) => {
          const look = (): void => {
            if (!told.some(fits)) return;
            looks.delete(look);
            resolve();
          };
          looks.add(look);
          look();
        }),
    };
  };
  const texts = async (chat = "c"): Promise<string[]> =>
    (await chats.messages(chat)).map((message) => `${message.role}: ${message.text}`);
  return { root, adapter, limiter, chats, task, follow, texts };
}

const waits = (place: ChatRoundPlace): boolean => place.waits;

interface Case {
  readonly who: string;
  readonly chat?: string;
  readonly input?: SendMessageInput;
  readonly sender?: ChatMessageSender;
  readonly counted: boolean;
}

describe("who starts a round, and whether it takes a place", () => {
  const cases: readonly Case[] = [
    { who: "the person in an app", counted: false },
    { who: "the person in Telegram", sender: { type: "person", telegram: { chat: 7, from: 7 } }, counted: false },
    { who: "the person with Save memory", input: { text: "Save memory", saveMemory: true }, counted: false },
    { who: "the person with a new session", input: { text: "go", newSession: true }, counted: false },
    { who: "another session", sender: { type: "session", id: "s" }, counted: true },
    { who: "the server", sender: SERVER, counted: true },
    { who: "the person in a task's chat", chat: "t", counted: true },
    { who: "the server in a task's chat", chat: "t", sender: SERVER, counted: true },
  ];
  for (const { who, chat = "c", input = { text: "go" }, sender, counted } of cases) {
    for (const full of [false, true]) {
      const outcome = !counted ? "starts, not counted" : full ? "waits" : "starts, counted";
      test(`${who}, places ${full ? "full" : "free"}: ${outcome}`, async () => {
        const f = await world(full);
        const place = f.follow(chat);
        const holders = full ? ["T-1"] : [];
        await f.chats.post(chat, input, sender === undefined ? {} : { sender });
        const round = f.chats.run(chat);
        if (counted && full) {
          await place.reaches(waits);
          expect(f.chats.waitsForPlace(chat)).toBe(true);
          expect(f.adapter.sessions).toHaveLength(0);
          f.task?.release();
          holders.pop();
        }
        const session = await f.adapter.session();
        expect(place.told.some(waits)).toBe(counted && full);
        expect(f.chats.waitsForPlace(chat)).toBe(false);
        expect(f.limiter.holders("fake")).toEqual(counted ? [chat] : holders);
        expect(f.limiter.used("fake")).toBe(counted ? 1 : holders.length);
        session.end("done");
        await round;
        // What was not counted gives nothing back.
        expect(f.limiter.used("fake")).toBe(holders.length);
      });
    }
  }

  test("a round of the person goes on in the chat's session without a place too", async () => {
    const f = await world(true);
    for (const text of ["one", "two"]) {
      const sent = f.chats.sendMessage("c", { text });
      (await f.adapter.session()).end("done", { sessionId: "s1" });
      await sent;
    }
    expect(f.adapter.resumes.map((request) => request.sessionId)).toEqual(["s1"]);
    expect(f.limiter.holders("fake")).toEqual(["T-1"]);
  });
});

test("a round of the person starts while tasks hold every place, and a place given back still goes to the task that waited", async () => {
  const f = await world(true);
  let next: AgentPlace | undefined;
  const waited = f.limiter.acquire("fake", { holder: "T-2" }).then((place) => (next = place));
  const sent = f.chats.sendMessage("c", { text: "hello" });
  const session = await f.adapter.session();
  expect(f.limiter.waiting("fake")).toBe(1);
  // The end of the person's round frees nothing: the task waits for the task.
  session.end("done");
  await sent;
  expect(next).toBeUndefined();
  const again = f.chats.sendMessage("c", { text: "and now" });
  const second = await f.adapter.session();
  f.task?.release();
  await waited;
  expect(f.limiter.holders("fake")).toEqual(["T-2"]);
  second.end("done");
  await again;
});

describe("the person writes while a round of the same chat waits for a place", () => {
  /** The server's message whose round waits. */
  async function waiting(extra: Extra = {}) {
    const f = await world(true, extra);
    const place = f.follow("c");
    const told = f.chats.sendMessage("c", { text: "task done" }, { sender: SERVER });
    await place.reaches(waits);
    return { ...f, place, told };
  }

  test("it starts at once and answers both, neither lost", async () => {
    const f = await waiting();
    // As the server does for a message from an app: one that need not wait for a reply is posted.
    expect(await f.chats.enqueue("c", { text: "hello" })).toBeUndefined();
    await f.chats.post("c", { text: "hello" });
    const round = f.chats.run("c");
    const session = await f.adapter.session();
    expect(session.request.prompt).toBe("task done\n\n---\n\nhello");
    expect(f.limiter.holders("fake")).toEqual(["T-1"]);
    expect(f.limiter.waiting("fake")).toBe(0);
    session.text("both");
    session.end("done");
    await round;
    // Who sent the first is told of its answer, and there is one reply, to both.
    await f.told;
    expect(await f.texts()).toEqual(["person: task done", "person: hello", "agent: both"]);
    const messages = await f.chats.messages("c");
    expect(messages[2]?.replyTo).toEqual(messages.slice(0, 2).map((message) => message.id));
    expect(f.adapter.sessions).toHaveLength(1);
    // It waited, then did not, and that round never started its agent.
    expect(f.place.told.slice(1, 3)).toEqual([
      { waits: true, runs: false },
      { waits: false, runs: false },
    ]);
  });

  test("a message that came while the round was made ready, before it waited, starts it too", async () => {
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<undefined>();
    let asked = 0;
    const f = await world(true, {
      mcpFor: () => {
        asked += 1;
        if (asked > 1) return Promise.resolve(undefined);
        reached.resolve();
        return gate.promise;
      },
    });
    const told = f.chats.sendMessage("c", { text: "task done" }, { sender: SERVER });
    await reached.promise;
    // A reply is about to run, as far as the server knows: the message waits for it.
    expect((await f.chats.enqueue("c", { text: "hello" }))?.text).toBe("hello");
    gate.resolve(undefined);
    const session = await f.adapter.session();
    expect(session.request.prompt).toBe("task done\n\n---\n\nhello");
    expect(await f.chats.waiting("c")).toEqual([]);
    session.end("done");
    await told;
  });

  /** A background round held while it is made ready, and a message the person left waiting for its reply. */
  async function held(extra: Extra = {}) {
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<undefined>();
    let asked = 0;
    const f = await world(true, {
      mcpFor: () => {
        asked += 1;
        if (asked > 1) return Promise.resolve(undefined);
        reached.resolve();
        return gate.promise;
      },
      ...extra,
    });
    const place = f.follow("c");
    const told = f.chats.sendMessage("c", { text: "task done" }, { sender: SERVER });
    await reached.promise;
    return { ...f, place, told, ready: () => gate.resolve(undefined) };
  }

  /** One round answers both messages, each once, and the round that waited never started its agent. */
  async function answersBoth(f: Awaited<ReturnType<typeof held>>): Promise<void> {
    const session = await f.adapter.session();
    expect(session.request.prompt).toStartWith("task done\n\n---\n\nhello");
    expect(f.limiter.holders("fake")).toEqual(["T-1"]);
    expect(f.limiter.waiting("fake")).toBe(0);
    session.text("both");
    session.end("done");
    await f.told;
    expect(await f.texts()).toEqual(["person: task done", "person: hello", "agent: both"]);
    expect(await f.chats.waiting("c")).toEqual([]);
    expect(f.adapter.sessions).toHaveLength(1);
  }

  test("a waiting message sent now while the round is made ready is sent when the round comes to wait", async () => {
    const f = await held();
    const message = await f.chats.enqueue("c", { text: "hello" });
    const sent = f.chats.sendWaitingNow("c", message?.id ?? "");
    // It is being sent, and waits to hear of the round's agent.
    expect(await f.chats.withdrawWaiting("c", message?.id ?? "")).toEqual({ ok: false, why: "sending" });
    f.ready();
    expect(await sent).toMatchObject({ ok: true });
    await answersBoth(f);
  });

  test("a message stored while the round comes to wait starts it, though it was to wait for a reply", async () => {
    const named = Promise.withResolvers<void>();
    let ids = 0;
    const f = await held({
      newMessageId: () => {
        ids += 1;
        // The second message is the person's: it is named once it is known that it waits for a reply.
        if (ids === 2) named.resolve();
        return `m${ids}`;
      },
    });
    // The file is a pipe: the message is kept only when it was written, after the round came to wait without seeing it.
    const pipe = join(f.root, "pipe.txt");
    expect(Bun.spawnSync(["mkfifo", pipe]).exitCode).toBe(0);
    const stored = f.chats.enqueue("c", { text: "hello", attachments: [{ path: pipe }] });
    await named.promise;
    f.ready();
    await f.place.reaches(waits);
    expect(f.adapter.sessions).toHaveLength(0);
    await writeFile(pipe, "note");
    expect((await stored)?.text).toBe("hello");
    await answersBoth(f);
  });

  test("another message of the server does not move it, and it gets the next free place", async () => {
    const f = await waiting();
    await f.chats.post("c", { text: "task two done" }, { sender: SERVER });
    expect(f.chats.waitsForPlace("c")).toBe(true);
    expect(f.adapter.sessions).toHaveLength(0);
    f.task?.release();
    const session = await f.adapter.session();
    expect(f.place.told.at(-1)).toEqual({ waits: false, runs: true });
    expect(f.limiter.holders("fake")).toEqual(["c"]);
    session.end("done");
    (await f.adapter.session()).end("done");
    await f.told;
  });

  test("a message that comes just as the round got its place does not end the round", async () => {
    const f = await waiting();
    f.task?.release();
    await f.chats.post("c", { text: "hello" });
    const round = f.chats.run("c");
    const first = await f.adapter.session();
    expect(first.request.prompt).toBe("task done");
    first.end("done", { sessionId: "s1" });
    (await f.adapter.session()).end("done", { sessionId: "s1" });
    await round;
    await f.told;
    expect((await f.chats.messages("c")).filter((message) => message.failed === true)).toEqual([]);
  });

  test("a stop of the waiting round ends it, and nothing waits for a place any more", async () => {
    const f = await waiting();
    const failed = f.told.then(
      () => "answered",
      () => "stopped",
    );
    await f.chats.stop("c");
    expect(await failed).toBe("stopped");
    expect(f.limiter.waiting("fake")).toBe(0);
    expect(f.place.told.at(-1)).toEqual({ waits: false, runs: false });
    expect(f.adapter.sessions).toHaveLength(0);
  });

  test("a stop just as the person wrote starts no round and loses neither message", async () => {
    const f = await waiting();
    const failed = f.told.then(
      () => "answered",
      () => "stopped",
    );
    await f.chats.post("c", { text: "hello" });
    await f.chats.stop("c");
    expect(await failed).toBe("stopped");
    expect(f.adapter.sessions).toHaveLength(0);
    expect(f.limiter.waiting("fake")).toBe(0);
    expect(await f.texts()).toEqual(["person: task done", "person: hello"]);
    const next = f.chats.sendMessage("c", { text: "go on" });
    const session = await f.adapter.session();
    expect(session.request.prompt).toBe("task done\n\n---\n\nhello\n\n---\n\ngo on");
    session.end("done");
    await next;
  });

  test("the line about a tool server that is off is said once, and again by the next round", async () => {
    const line = 'Tool server "x" is off: gone.';
    const f = await waiting({ mcpFor: () => Promise.resolve({ servers: [], lines: [line], secrets: [] }) });
    const said = async (): Promise<number> => (await f.texts()).filter((text) => text === `note: ${line}`).length;
    await f.chats.post("c", { text: "hello" });
    const round = f.chats.run("c");
    (await f.adapter.session()).end("done");
    await round;
    await f.told;
    expect(await said()).toBe(1);
    const next = f.chats.sendMessage("c", { text: "again" });
    (await f.adapter.session()).end("done");
    await next;
    expect(await said()).toBe(2);
  });
});

test("a person's message to a task leaves the task's round waiting for its place", async () => {
  const f = await world(true);
  const place = f.follow("t");
  await f.chats.post("t", { text: "do it" });
  const round = f.chats.run("t");
  await place.reaches(waits);
  await f.chats.post("t", { text: "and this" });
  expect(f.chats.waitsForPlace("t")).toBe(true);
  expect(f.adapter.sessions).toHaveLength(0);
  f.task?.release();
  (await f.adapter.session()).end("done");
  (await f.adapter.session()).end("done");
  await round;
});
