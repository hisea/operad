import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ChatReplyFailedError,
  FakeSession,
  QUESTION_END_FACT,
  QUESTION_FACT,
  openChats,
  openStore,
  type AgentSession,
  type ChatEvent,
  type ChatEventStream,
  type ChatMessage,
  type ChatMessageItem,
  type Chats,
  type ChatsOptions,
  type Fact,
  type Store,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface Fixture {
  readonly chats: Chats;
  readonly store: Store;
  readonly adapter: AwaitedAdapter;
  readonly root: string;
  readonly attachmentsDir: string;
  readonly path: string;
  setNow(value: number): void;
}

async function setup(
  options: {
    readonly adapter?: AwaitedAdapter;
    readonly chats?: Partial<ChatsOptions>;
  } = {},
): Promise<Fixture> {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const attachmentsDir = join(root, "attachments");
  let now = 1_000;
  const store = openStore({ path, clock: () => now });
  const adapter = options.adapter ?? new AwaitedAdapter("fake");
  let chatSeq = 1;
  let messageSeq = 1;
  const chats = openChats({
    store,
    adapters: [adapter],
    attachmentsDir,
    clock: () => now,
    newId: () => `c${chatSeq++}`,
    newMessageId: () => `m${messageSeq++}`,
    ...options.chats,
  });
  return {
    chats,
    store,
    adapter,
    root,
    attachmentsDir,
    path,
    setNow(value: number) {
      now = value;
    },
  };
}

function sessionStart(adapter: AwaitedAdapter): {
  readonly promise: Promise<FakeSession>;
  stop(): void;
} {
  const started = Promise.withResolvers<FakeSession>();
  const start = adapter.start;
  const resume = adapter.resume;
  adapter.start = async (request) => {
    const session = await start.call(adapter, request);
    if (session instanceof FakeSession) started.resolve(session);
    return session;
  };
  adapter.resume = async (request) => {
    const session = await resume.call(adapter, request);
    if (session instanceof FakeSession) started.resolve(session);
    return session;
  };
  return {
    promise: started.promise,
    stop: () => {
      adapter.start = start;
      adapter.resume = resume;
    },
  };
}

const awaitedSessions = new WeakMap<AwaitedAdapter, number>();

async function waitForSession(adapter: AwaitedAdapter, count: number): Promise<FakeSession> {
  let have = awaitedSessions.get(adapter) ?? 0;
  let session: FakeSession | undefined;
  while (have < count) {
    session = await adapter.session();
    have += 1;
  }
  awaitedSessions.set(adapter, have);
  const found = session ?? adapter.sessions[count - 1];
  if (found === undefined) throw new Error(`no session ${count}`);
  return found;
}

async function nextEvent(stream: ChatEventStream): Promise<ChatEvent> {
  const iterator = stream[Symbol.asyncIterator]();
  const result = await iterator.next();
  if (result.done) throw new Error("the stream ended");
  return result.value;
}

async function letTurn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function chatFacts(store: Store, chatId: string): Promise<readonly Fact[]> {
  const facts: Fact[] = [];
  for await (const fact of store.read({ object: { type: "chat", id: chatId } })) {
    facts.push(fact);
  }
  return facts;
}

describe("chats and their messages", () => {
  test("a chat stores messages as facts and starts then resumes the agent's session", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({
        agent: "fake",
        folder: "/work/project",
        access: { level: "edits" },
      });
      expect(chat.id).toBe("c1");
      expect(chat.agent).toBe("fake");
      expect(chat.folder).toBe("/work/project");
      expect(chat.access).toEqual({ level: "edits" });
      expect(chat.messages).toEqual([]);
      expect(chat.pending).toEqual([]);

      const first = f.chats.sendMessage(chat.id, { text: "hello" });
      const session = await waitForSession(f.adapter, 1);
      expect(f.adapter.starts).toEqual([
        { cwd: "/work/project", prompt: "hello", access: { level: "edits" } },
      ]);
      session.text("hi there");
      session.end("done", { sessionId: "session-1" });
      const firstMessage = await first;
      expect(firstMessage.role).toBe("person");
      expect(firstMessage.text).toBe("hello");
      expect(firstMessage.seq).toBeGreaterThan(0);

      const afterFirst = await f.chats.get(chat.id);
      if (afterFirst === undefined) throw new Error("chat missing");
      expect(afterFirst.sessionId).toBe("session-1");
      expect(afterFirst.messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "hello"],
        ["agent", "hi there"],
      ]);
      const reply = afterFirst.messages[1];
      expect(reply?.replyTo).toEqual([firstMessage.id]);
      expect(reply?.sessionId).toBe("session-1");

      const facts = [];
      for await (const fact of f.store.read({
        object: { type: "chat", id: chat.id },
      })) {
        facts.push(fact);
      }
      expect(facts.filter((fact) => fact.kind === "chat.message")).toHaveLength(2);

      const second = f.chats.sendMessage(chat.id, { text: "again" });
      const resumed = await waitForSession(f.adapter, 2);
      expect(f.adapter.starts).toHaveLength(1);
      expect(f.adapter.resumes).toEqual([
        {
          cwd: "/work/project",
          prompt: "again",
          access: { level: "edits" },
          sessionId: "session-1",
        },
      ]);
      resumed.text("second reply");
      resumed.end("done", { sessionId: "session-1" });
      await second;

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "hello"],
        ["agent", "hi there"],
        ["person", "again"],
        ["agent", "second reply"],
      ]);
      const stored = await f.chats.list();
      expect(stored).toHaveLength(1);
      expect(stored[0]?.messages).toHaveLength(4);
    } finally {
      f.store.close();
    }
  });

  test("a failed round keeps the session it asked for, and a failed first round stores its own", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const refused = first.catch((error: unknown) => error);
      (await waitForSession(f.adapter, 1)).end("failed", { sessionId: "session-1" });
      expect(await refused).toBeInstanceOf(ChatReplyFailedError);
      expect((await f.chats.get(chat.id))?.sessionId).toBe("session-1");

      const second = f.chats.sendMessage(chat.id, { text: "second" });
      const again = second.catch((error: unknown) => error);
      (await waitForSession(f.adapter, 2)).end("failed", { sessionId: "another" });
      expect(await again).toBeInstanceOf(ChatReplyFailedError);
      const kept = await f.chats.get(chat.id);
      expect(kept?.sessionId).toBe("session-1");
      expect(kept?.messages.at(-1)?.sessionId).toBe("session-1");

      const third = f.chats.sendMessage(chat.id, { text: "third" });
      (await waitForSession(f.adapter, 3)).end("done", { sessionId: "session-1" });
      await third;
      expect(f.adapter.resumes.map((request) => request.sessionId)).toEqual(["session-1", "session-1"]);
      expect(f.adapter.starts).toHaveLength(1);
    } finally {
      f.store.close();
    }
  });

  test("messages arriving during a reply go to an agent that takes them mid-run", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(f.adapter, 1);
      const delivered = Promise.withResolvers<void>();
      const send = session.sendMessage.bind(session);
      session.sendMessage = async (text: string): Promise<boolean> => {
        const accepted = await send(text);
        if (text === "second") delivered.resolve();
        return accepted;
      };
      const second = f.chats.sendMessage(chat.id, { text: "second" });
      await delivered.promise;
      expect(session.messages).toEqual(["second"]);

      session.text("one reply for both");
      session.end("done");
      const [firstMessage, secondMessage] = await Promise.all([first, second]);

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "first"],
        ["person", "second"],
        ["agent", "one reply for both"],
      ]);
      expect(messages[2]?.replyTo).toEqual([firstMessage.id, secondMessage.id]);
      expect(f.adapter.starts).toHaveLength(1);
      expect(f.adapter.resumes).toHaveLength(0);
    } finally {
      f.store.close();
    }
  });

  test("a message arriving during a reply waits for the next round when the agent takes no mid-run messages", async () => {
    const adapter = new AwaitedAdapter({ name: "quiet", supportsMessages: false });
    const f = await setup({ adapter });
    try {
      const chat = f.chats.open({ agent: "quiet", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(adapter, 1);
      const second = f.chats.sendMessage(chat.id, { text: "second" });

      session.text("first answer");
      session.end("done");
      const next = await waitForSession(adapter, 2);
      expect(adapter.resumes).toHaveLength(1);
      expect(adapter.resumes[0]?.prompt).toBe("second");
      expect(adapter.resumes[0]?.sessionId).toBe("fake-1");
      next.text("second answer");
      next.end("done", { sessionId: "fake-1" });
      const [firstMessage, secondMessage] = await Promise.all([first, second]);

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "first"],
        ["person", "second"],
        ["agent", "first answer"],
        ["agent", "second answer"],
      ]);
      expect(messages[2]?.replyTo).toEqual([firstMessage.id]);
      expect(messages[3]?.replyTo).toEqual([secondMessage.id]);
      expect(adapter.starts).toHaveLength(1);
    } finally {
      f.store.close();
    }
  });

  test("a question the server asks after a restart follows the last message stored before it", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(f.adapter, 1);
      session.text("reply");
      session.end("done", { sessionId: "session-1" });
      await first;
      const last = (await f.chats.get(chat.id))?.messages.at(-1)?.id;
      expect(last).toBeDefined();
      const restarted = openChats({ store: f.store, adapters: [new AwaitedAdapter("fake")], attachmentsDir: f.attachmentsDir, clock: () => 5_000 });
      restarted.addServerQuestions({ owns: () => true, answer: () => false, settle: () => undefined });
      const asked = await restarted.ask(chat.id, { id: "sq1", prompt: "Add it?" });
      expect(asked.after).toBe(last ?? "");
    } finally {
      f.store.close();
    }
  });

  test("a question of a chat whose last message is cached follows the newest message stored when it is written", async () => {
    const f = await setup();
    try {
      f.chats.addServerQuestions({ owns: () => true, answer: () => false, settle: () => undefined });
      const landed = new Set<boolean>();
      // The message is stored a different number of steps into each question's taking, each time in a new chat.
      for (let steps = 0; steps < 60; steps += 1) {
        const chat = f.chats.open({ agent: "fake", folder: "/work" });
        await f.chats.post(chat.id, { text: "first" });
        await f.chats.ask(chat.id, { id: "sq1", prompt: "Add it?" });
        const posted = f.chats.post(chat.id, { text: "second" });
        for (let step = 0; step < steps; step += 1) await null;
        const asked = await f.chats.ask(chat.id, { id: "sq2", prompt: "Add it?" });
        const message = await posted;
        const facts = f.store.readSync({ object: { type: "chat", id: chat.id }, kinds: ["chat.message"] });
        const newest = facts.filter((fact) => fact.seq < asked.seq).at(-1)?.payload as { id: string };
        expect(asked.after).toBe(newest.id);
        landed.add(message.seq < asked.seq);
      }
      // Both orders happened, so the steps went past the moment the question is written.
      expect(landed.size).toBe(2);
    } finally {
      f.store.close();
    }
  });

  test("a question whose chat is still being read takes the message stored meanwhile as the one it follows", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(f.adapter, 1);
      session.end("done", { sessionId: "session-1" });
      await first;
      // The restarted chats read the next chat read late: the test lets it go when it wants.
      const gate = Promise.withResolvers<void>();
      let held = false;
      const slow = new Proxy(f.store, {
        get(target, name) {
          const value: unknown = Reflect.get(target, name, target);
          if (name === "read" && typeof value === "function") {
            return (options: Parameters<Store["read"]>[0]) => {
              const read = value.call(target, options) as AsyncIterable<Fact>;
              if (!held) return read;
              held = false;
              return (async function* () {
                await gate.promise;
                yield* read;
              })();
            };
          }
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const restartedAdapter = new AwaitedAdapter("fake");
      const restarted = openChats({ store: slow, adapters: [restartedAdapter], attachmentsDir: f.attachmentsDir, clock: () => 5_000 });
      restarted.addServerQuestions({ owns: () => true, answer: () => false, settle: () => undefined });
      await restarted.get(chat.id);
      held = true;
      const asking = restarted.ask(chat.id, { id: "sq1", prompt: "Add it?" });
      // A message is stored while the question's chat read waits.
      const second = restarted.sendMessage(chat.id, { text: "second" });
      const newest = (await waitForSession(restartedAdapter, 1)) && (await restarted.get(chat.id))?.messages.at(-1)?.id;
      expect(newest).toBeDefined();
      gate.resolve();
      const asked = await asking;
      expect(asked.after).toBe(newest ?? "");
      restartedAdapter.sessions[0]?.end("done", { sessionId: "session-2" });
      await second;
    } finally {
      f.store.close();
    }
  });

  test("after a restart a recorded reply is not given twice", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(f.adapter, 1);
      session.text("already answered");
      session.end("done", { sessionId: "session-1" });
      await first;

      // Simulate a crash after the reply fact was recorded but before the chat
      // object learned the session id: the reply fact still carries it.
      const stored = f.store.get("chat", chat.id);
      if (stored === undefined) throw new Error("chat missing");
      const crashedData = { ...stored.data };
      delete crashedData.sessionId;
      f.store.put("chat", chat.id, crashedData, "test:crash");

      const restartedAdapter = new AwaitedAdapter("fake");
      let messageSeq = 10;
      const restarted = openChats({
        store: f.store,
        adapters: [restartedAdapter],
        attachmentsDir: f.attachmentsDir,
        clock: () => 5_000,
        newMessageId: () => `m${messageSeq++}`,
      });
      const running = restarted.run(chat.id);
      const firstSession = sessionStart(restartedAdapter);
      const outcome = await Promise.race([
        running.then(() => "done" as const),
        firstSession.promise.then(() => "session" as const),
      ]);
      firstSession.stop();
      if (outcome === "session") {
        await Promise.all(restartedAdapter.sessions.map((extra) => extra.stop()));
        await running;
      }
      expect(restartedAdapter.starts).toHaveLength(0);
      expect(restartedAdapter.resumes).toHaveLength(0);
      expect(restartedAdapter.sessions).toHaveLength(0);

      const second = restarted.sendMessage(chat.id, { text: "second" });
      const resumed = await waitForSession(restartedAdapter, 1);
      expect(restartedAdapter.starts).toHaveLength(0);
      expect(restartedAdapter.resumes).toHaveLength(1);
      expect(restartedAdapter.resumes[0]?.prompt).toBe("second");
      expect(restartedAdapter.resumes[0]?.sessionId).toBe("session-1");
      resumed.text("new reply");
      resumed.end("done", { sessionId: "session-1" });
      await second;

      const messages = await restarted.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "first"],
        ["agent", "already answered"],
        ["person", "second"],
        ["agent", "new reply"],
      ]);
    } finally {
      f.store.close();
    }
  });

  test("an empty message is refused and a missing chat throws", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      await expect(f.chats.sendMessage(chat.id, { text: "   " })).rejects.toThrow(
        "needs text or an attachment",
      );
      await expect(f.chats.sendMessage("missing", { text: "hi" })).rejects.toThrow(
        "there is no chat",
      );
      expect(await f.chats.get("missing")).toBeUndefined();
      expect(() => f.chats.open({ agent: "nobody", folder: "/work" })).toThrow(
        "there is no agent",
      );
    } finally {
      f.store.close();
    }
  });
});

describe("the chat's live stream", () => {
  test("a reconnect after a reply ended gets the reply and no old steps, and a new reply starts at index 0", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const firstStream = f.chats.stream(chat.id);
      const person = nextEvent(firstStream);
      const firstRound = f.chats.sendMessage(chat.id, { text: "one" });
      const personEvent = await person;
      const firstSession = await waitForSession(f.adapter, 1);
      firstSession.emit({ type: "thinking", text: "old thought" });
      firstSession.emit({ type: "tool-start", id: "old", name: "bash", summary: "old" });
      firstSession.emit({ type: "tool-end", id: "old", name: "bash" });
      firstSession.text("first reply");
      firstSession.end("done");
      await firstRound;
      firstStream.close();

      // The client was away when the reply ended; its last id is the person message's.
      const away = f.chats.stream(chat.id, { after: personEvent.seq });
      const missed = nextEvent(away);
      expect(await missed).toMatchObject({
        type: "message",
        message: { role: "agent", text: "first reply" },
      });
      const marker = nextEvent(away);
      f.chats.note(chat.id, "marker");
      expect(await marker).toMatchObject({
        type: "message",
        message: { role: "note", text: "marker" },
      });
      away.close();

      // A reconnect between the two replies gets the next person message, then only new steps.
      const replay = f.chats.stream(chat.id, { after: f.store.lastSeq() });
      const secondPerson = nextEvent(replay);
      const secondRound = f.chats.sendMessage(chat.id, { text: "two" });
      expect(await secondPerson).toMatchObject({
        type: "message",
        message: { role: "person", text: "two" },
      });
      const secondSession = await waitForSession(f.adapter, 2);
      const newThought = nextEvent(replay);
      secondSession.emit({ type: "thinking", text: "new thought" });
      expect(await newThought).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "thinking", text: "new thought" },
      });
      replay.close();
      secondSession.end("done");
      await secondRound;
    } finally {
      f.store.close();
    }
  });

  test("yields new messages and can replay from a sequence", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const next = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "live" });
      const event = await next;
      expect(event.type).toBe("message");
      if (event.type === "message") {
        expect(event.message.role).toBe("person");
        expect(event.message.text).toBe("live");
      }
      stream.close();

      const session = await waitForSession(f.adapter, 1);
      session.text("live reply");
      session.end("done");
      await sending;

      const replayed: ChatEvent[] = [];
      const replay = f.chats.stream(chat.id, { after: 0 });
      for (let index = 0; index < 2; index += 1) replayed.push(await nextEvent(replay));
      replay.close();
      expect(replayed.map((item) => (item.type === "message" ? item.message.text : item.type))).toEqual([
        "live",
        "live reply",
      ]);
      expect(replayed[0]?.seq).toBeLessThan(replayed[1]?.seq ?? 0);
    } finally {
      f.store.close();
    }
  });
});

describe("a question asked in the middle", () => {
  test("waits for the person's answer and is shown as pending", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const firstEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "ask me" });
      await firstEvent;
      const session = await waitForSession(f.adapter, 1);

      const questionEvent = nextEvent(stream);
      session.ask({
        id: "q1",
        prompt: "Which branch?",
        choices: [{ label: "main" }, { label: "feature", description: "new work" }],
        freeText: true,
      });
      const asked = await questionEvent;
      expect(asked.type).toBe("question");
      if (asked.type === "question") {
        expect(asked.question.id).toBe("q1");
        expect(asked.question.prompt).toBe("Which branch?");
        expect(asked.question.choices).toEqual([
          { label: "main" },
          { label: "feature", description: "new work" },
        ]);
        expect(asked.question.freeText).toBe(true);
      }

      const pending = await f.chats.pending(chat.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.id).toBe("q1");
      expect(pending[0]?.chatId).toBe(chat.id);
      const shown = await f.chats.get(chat.id);
      expect(shown?.pending.map((question) => question.id)).toEqual(["q1"]);

      const answerEvent = nextEvent(stream);
      expect(
        await f.chats.answerQuestion(chat.id, "q1", { choices: ["main"], text: "because" }),
      ).toBe(true);
      expect(session.answers).toEqual([
        { questionId: "q1", answer: { choices: ["main"], text: "because" } },
      ]);
      expect(await f.chats.pending(chat.id)).toEqual([]);
      const ended = await answerEvent;
      expect(ended.type).toBe("question-end");
      if (ended.type === "question-end") {
        expect(ended.questionId).toBe("q1");
        expect(ended.reason).toBe("answered");
        expect(ended.answer).toEqual({ choices: ["main"], text: "because" });
      }
      expect(await f.chats.answerQuestion(chat.id, "q1", { text: "again" })).toBe(false);

      const closedEvent = nextEvent(stream);
      session.ask({ id: "q2", prompt: "Still there?" });
      await closedEvent;
      expect((await f.chats.pending(chat.id)).map((question) => question.id)).toEqual(["q2"]);
      const closedQuestionEvent = nextEvent(stream);
      session.closeQuestion("q2");
      const closed = await closedQuestionEvent;
      expect(closed.type).toBe("question-end");
      if (closed.type === "question-end") {
        expect(closed.questionId).toBe("q2");
        expect(closed.reason).toBe("closed");
      }
      expect(await f.chats.pending(chat.id)).toEqual([]);
      expect(await f.chats.answerQuestion(chat.id, "q2", { text: "late" })).toBe(false);

      session.text("all done");
      session.end("done");
      await sending;
      stream.close();
      expect(await f.chats.answerQuestion(chat.id, "q1", { text: "no run" })).toBe(false);
    } finally {
      f.store.close();
    }
  });
});

describe("review regressions", () => {
  test("a failed round still lets a message queued during it start its own round", async () => {
    const adapter = new AwaitedAdapter({ name: "quiet", supportsMessages: false });
    const f = await setup({ adapter });
    try {
      const chat = f.chats.open({ agent: "quiet", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const firstEvent = nextEvent(stream);
      const first = f.chats.sendMessage(chat.id, { text: "one" });
      const firstOutcome = first.then(
        () => "ok",
        (error: unknown) => error,
      );
      await firstEvent;
      const session = await waitForSession(adapter, 1);
      const secondEvent = nextEvent(stream);
      const second = f.chats.sendMessage(chat.id, { text: "two" });
      const secondOutcome = second.then(
        () => "ok",
        (error: unknown) => error,
      );
      await secondEvent;

      session.end("failed");
      const failed = await firstOutcome;
      expect(failed).toBeInstanceOf(ChatReplyFailedError);
      if (failed instanceof ChatReplyFailedError) expect(failed.reason).toBe("failed");

      const next = await waitForSession(adapter, 2);
      expect(adapter.resumes).toHaveLength(1);
      expect(adapter.resumes[0]?.prompt).toBe("two");
      next.text("two answered");
      next.end("done");
      expect(await secondOutcome).toBe("ok");

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text, message.failed === true])).toEqual([
        ["person", "one", false],
        ["person", "two", false],
        ["agent", "", true],
        ["agent", "two answered", false],
      ]);
      const users = messages.filter((message) => message.role === "person");
      const firstUser = users[0];
      const secondUser = users[1];
      if (firstUser === undefined || secondUser === undefined) throw new Error("missing person messages");
      expect(messages[2]?.replyTo).toEqual([firstUser.id]);
      expect(messages[3]?.replyTo).toEqual([secondUser.id]);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a failed round without text records a failed reply for the stream and sender and keeps its session", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "one" });
      const outcome = sending.then(
        () => "ok",
        (error: unknown) => error,
      );
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      const replyEvent = nextEvent(stream);
      session.end("failed", { sessionId: "s-fail", message: "boom" });

      const event = await replyEvent;
      expect(event.type).toBe("message");
      if (event.type === "message") {
        expect(event.message.role).toBe("agent");
        expect(event.message.failed).toBe(true);
        expect(event.message.failureReason).toBe("failed");
        expect(event.message.failureMessage).toBe("boom");
        expect(event.message.sessionId).toBe("s-fail");
      }
      const failed = await outcome;
      expect(failed).toBeInstanceOf(ChatReplyFailedError);
      if (failed instanceof ChatReplyFailedError) {
        expect(failed.reason).toBe("failed");
        expect(failed.detail).toBe("boom");
      }

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "one"],
        ["agent", ""],
      ]);
      const personMessage = messages[0];
      if (personMessage === undefined) throw new Error("no person message");
      expect(messages[1]?.failed).toBe(true);
      expect(messages[1]?.failureReason).toBe("failed");
      expect(messages[1]?.failureMessage).toBe("boom");
      expect(messages[1]?.sessionId).toBe("s-fail");
      expect(messages[1]?.replyTo).toEqual([personMessage.id]);

      const next = f.chats.sendMessage(chat.id, { text: "two" });
      const resumed = await waitForSession(f.adapter, 2);
      expect(f.adapter.resumes).toHaveLength(1);
      expect(f.adapter.resumes[0]?.cwd).toBe("/work");
      expect(f.adapter.resumes[0]?.prompt).toBe("two");
      expect(f.adapter.resumes[0]?.sessionId).toBe("s-fail");
      resumed.text("second reply");
      resumed.end("done", { sessionId: "s-fail" });
      await next;
      expect((await f.chats.messages(chat.id)).map((message) => message.text)).toEqual([
        "one",
        "",
        "two",
        "second reply",
      ]);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a failed round with partial text is stored as failed, not as an ordinary reply", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "one" });
      const outcome = sending.then(
        () => "ok",
        (error: unknown) => error,
      );
      const session = await waitForSession(f.adapter, 1);
      session.text("half written");
      session.end("cancelled", { sessionId: "s-cancel" });
      const failed = await outcome;
      expect(failed).toBeInstanceOf(ChatReplyFailedError);
      if (failed instanceof ChatReplyFailedError) expect(failed.reason).toBe("cancelled");
      const messages = await f.chats.messages(chat.id);
      expect(messages[1]?.text).toBe("half written");
      expect(messages[1]?.failed).toBe(true);
      expect(messages[1]?.failureReason).toBe("cancelled");
      expect(messages[1]?.sessionId).toBe("s-cancel");
    } finally {
      f.store.close();
    }
  });

  test("a mid-run message accepted after the session ends is not delivered again", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(f.adapter, 1);
      const originalSend = session.sendMessage.bind(session);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const delivered = Promise.withResolvers<void>();
      session.sendMessage = async (text: string): Promise<boolean> => {
        const accepted = await originalSend(text);
        if (text === "second") delivered.resolve();
        await gate;
        return accepted;
      };

      const second = f.chats.sendMessage(chat.id, { text: "second" });
      await delivered.promise;
      session.text("one reply");
      session.end("done");
      await letTurn();
      release();

      const extraSession = sessionStart(f.adapter);
      const outcome = await Promise.race([
        Promise.allSettled([first, second]).then(() => ({ kind: "settled" as const })),
        extraSession.promise.then((extra) => ({ kind: "extra" as const, extra })),
      ]);
      extraSession.stop();
      if (outcome.kind === "extra") {
        outcome.extra.text("duplicate answer");
        outcome.extra.end("done");
        await Promise.allSettled([first, second]);
      }
      expect(f.adapter.resumes).toHaveLength(0);
      const messages = await f.chats.messages(chat.id);
      const users = messages.filter((message) => message.role === "person");
      const agentMessages = messages.filter((message) => message.role === "agent");
      expect(agentMessages).toHaveLength(1);
      expect(agentMessages[0]?.replyTo).toEqual(users.map((message) => message.id));
    } finally {
      f.store.close();
    }
  });

  test("a follow-up sent from a watch listener on the reply is still answered", async () => {
    const adapter = new AwaitedAdapter({ name: "quiet", supportsMessages: false });
    const f = await setup({ adapter });
    try {
      const chat = f.chats.open({ agent: "quiet", folder: "/work" });
      let followUp: Promise<ChatMessage> | undefined;
      const followUpSettled = Promise.withResolvers<boolean>();
      const stopWatch = f.store.watch(
        (fact) => {
          if (followUp !== undefined || fact.kind !== "chat.message") return;
          const payload = fact.payload;
          if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return;
          if (payload.role !== "agent") return;
          const sending = f.chats.sendMessage(chat.id, { text: "follow-up" });
          followUp = sending;
          void sending.then(
            () => followUpSettled.resolve(true),
            () => followUpSettled.resolve(false),
          );
        },
        { object: { type: "chat", id: chat.id } },
      );

      const first = f.chats.sendMessage(chat.id, { text: "one" });
      const session = await waitForSession(adapter, 1);
      session.text("first reply");
      session.end("done");
      await first;

      const nextSession = sessionStart(adapter);
      const outcome = await Promise.race([
        nextSession.promise.then((session) => ({ kind: "session" as const, session })),
        followUpSettled.promise.then((ok) => ({ kind: "followUp" as const, ok })),
      ]);
      nextSession.stop();
      if (outcome.kind === "followUp") {
        throw new Error("the follow-up send resolved without a new round");
      }
      const next = outcome.session;
      expect(adapter.sessions.length).toBeGreaterThanOrEqual(2);
      expect(adapter.resumes).toHaveLength(1);
      expect(adapter.resumes[0]?.prompt).toBe("follow-up");
      next.text("follow-up reply");
      next.end("done");
      expect(await followUpSettled.promise).toBe(true);
      if (followUp === undefined) throw new Error("no follow-up was sent");
      await followUp;
      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "one"],
        ["agent", "first reply"],
        ["person", "follow-up"],
        ["agent", "follow-up reply"],
      ]);
      stopWatch();
    } finally {
      f.store.close();
    }
  });

  test("a person's answer is stored as answered even when the agent closes the question first", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "ask" });
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      const questionEvent = nextEvent(stream);
      session.ask({ id: "q1", prompt: "Yes?" });
      await questionEvent;

      const originalAnswer = session.answerQuestion.bind(session);
      session.answerQuestion = async (questionId, answer) => {
        const accepted = await originalAnswer(questionId, answer);
        session.closeQuestion(questionId);
        await letTurn();
        return accepted;
      };
      const answerEvent = nextEvent(stream);
      expect(await f.chats.answerQuestion(chat.id, "q1", { text: "yes" })).toBe(true);
      const ended = await answerEvent;
      expect(ended.type).toBe("question-end");
      if (ended.type === "question-end") {
        expect(ended.reason).toBe("answered");
        expect(ended.answer).toEqual({ text: "yes" });
      }
      expect(await f.chats.pending(chat.id)).toEqual([]);

      session.text("done");
      session.end("done");
      await sending;
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a round that throws rejects only its own senders and the queued message gets its own round", async () => {
    const adapter = new AwaitedAdapter("flaky");
    const f = await setup({ adapter });
    try {
      const chat = f.chats.open({ agent: "flaky", folder: "/work" });
      const originalStart = adapter.start.bind(adapter);
      let started = (): void => undefined;
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      let failStart: (error: unknown) => void = () => undefined;
      let startCalls = 0;
      adapter.start = (request) => {
        startCalls += 1;
        if (startCalls === 1) {
          adapter.starts.push(request);
          started();
          return new Promise<AgentSession>((_resolve, reject) => {
            failStart = reject;
          });
        }
        return originalStart(request);
      };

      const stream = f.chats.stream(chat.id);
      const firstPerson = nextEvent(stream);
      const first = f.chats.sendMessage(chat.id, { text: "one" });
      const firstOutcome = first.then(
        () => "ok",
        (error: unknown) => error,
      );
      await firstPerson;
      await entered;
      const secondPerson = nextEvent(stream);
      const second = f.chats.sendMessage(chat.id, { text: "two" });
      const secondOutcome = second.then(
        () => "ok",
        (error: unknown) => error,
      );
      await secondPerson;

      failStart(new Error("boom"));
      const failed = await firstOutcome;
      expect(failed).toBeInstanceOf(Error);
      if (failed instanceof Error) expect(failed.message).toBe("boom");

      const next = await waitForSession(adapter, 1);
      expect(adapter.starts).toHaveLength(2);
      expect(adapter.starts[0]?.prompt).toBe("one");
      expect(adapter.starts[1]?.prompt).toBe("two");
      next.text("answered two");
      next.end("done");
      expect(await secondOutcome).toBe("ok");

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text, message.failed === true])).toEqual([
        ["person", "one", false],
        ["person", "two", false],
        ["agent", "", true],
        ["agent", "answered two", false],
      ]);
      expect(messages[2]?.failureMessage).toBe("boom");
      const firstMessage = messages[0];
      const secondMessage = messages[1];
      if (firstMessage === undefined || secondMessage === undefined) {
        throw new Error("missing person messages");
      }
      expect(messages[2]?.replyTo).toEqual([firstMessage.id]);
      expect(messages[3]?.replyTo).toEqual([secondMessage.id]);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a second concurrent answer is refused without touching the first claim", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "ask" });
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      const questionEvent = nextEvent(stream);
      session.ask({ id: "q1", prompt: "Yes?" });
      await questionEvent;

      const originalAnswer = session.answerQuestion.bind(session);
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let calls = 0;
      const entered = Promise.withResolvers<void>();
      session.answerQuestion = async (questionId, answer) => {
        calls += 1;
        entered.resolve();
        const accepted = await originalAnswer(questionId, answer);
        await gate;
        return accepted;
      };
      const first = f.chats.answerQuestion(chat.id, "q1", { text: "first" });
      await entered.promise;
      expect(await f.chats.answerQuestion(chat.id, "q1", { text: "second" })).toBe(false);
      expect(calls).toBe(1);
      expect(session.answers).toEqual([
        { questionId: "q1", answer: { text: "first" } },
      ]);
      release();
      expect(await first).toBe(true);
      expect(await f.chats.pending(chat.id)).toEqual([]);
      const ends = (await chatFacts(f.store, chat.id)).filter(
        (fact) => fact.kind === "chat.question-end",
      );
      expect(ends).toHaveLength(1);
      const payload = ends[0]?.payload;
      expect(payload).toMatchObject({ id: "q1", reason: "answered", answer: { text: "first" } });

      session.text("done");
      session.end("done");
      await sending;
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a question has one answered end when the session ends while the answer is in flight", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "ask" });
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      const questionEvent = nextEvent(stream);
      session.ask({ id: "q1", prompt: "Yes?" });
      await questionEvent;

      const originalAnswer = session.answerQuestion.bind(session);
      session.answerQuestion = async (questionId, answer) => {
        const accepted = await originalAnswer(questionId, answer);
        session.end("done", { sessionId: "s-end" });
        await letTurn();
        return accepted;
      };
      expect(await f.chats.answerQuestion(chat.id, "q1", { text: "yes" })).toBe(true);
      await sending;
      expect(await f.chats.pending(chat.id)).toEqual([]);
      const ends = (await chatFacts(f.store, chat.id)).filter(
        (fact) => fact.kind === "chat.question-end",
      );
      expect(ends).toHaveLength(1);
      const payload = ends[0]?.payload;
      expect(payload).toMatchObject({ id: "q1", reason: "answered", answer: { text: "yes" } });
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a round that fails before its try block still rejects its senders", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const other = new AwaitedAdapter("other");
      const restarted = openChats({
        store: f.store,
        adapters: [other],
        attachmentsDir: f.attachmentsDir,
        clock: () => 2_000,
      });
      const sending = restarted.sendMessage(chat.id, { text: "hello" });
      const outcome = sending.then(
        () => "ok",
        (error: unknown) => error,
      );
      const failed = await outcome;
      expect(failed).toBeInstanceOf(Error);
      if (failed instanceof Error) expect(failed.message).toContain("there is no agent");
      expect(other.starts).toHaveLength(0);
    } finally {
      f.store.close();
    }
  });

  test("a claimed question is closed when the adapter rejects after the session ends", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "ask" });
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      const questionEvent = nextEvent(stream);
      session.ask({ id: "q1", prompt: "Yes?" });
      await questionEvent;

      session.answerQuestion = async () => {
        session.end("done", { sessionId: "s-end" });
        await letTurn();
        throw new Error("answer failed");
      };
      const outcome = f.chats.answerQuestion(chat.id, "q1", { text: "yes" }).then(
        () => "ok",
        (error: unknown) => error,
      );
      await sending;
      const failed = await outcome;
      expect(failed).toBeInstanceOf(Error);
      if (failed instanceof Error) expect(failed.message).toBe("answer failed");
      expect(await f.chats.pending(chat.id)).toEqual([]);
      const ends = (await chatFacts(f.store, chat.id)).filter(
        (fact) => fact.kind === "chat.question-end",
      );
      expect(ends).toHaveLength(1);
      expect(ends[0]?.payload).toMatchObject({ id: "q1", reason: "closed" });
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a rejected mid-run delivery leaves the message for the next round without failing its sender", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const firstOutcome = first.then(
        () => "ok",
        (error: unknown) => error,
      );
      const session = await waitForSession(f.adapter, 1);
      session.sendMessage = async () => {
        throw new Error("delivery failed");
      };
      const second = f.chats.sendMessage(chat.id, { text: "second" });
      const secondOutcome = second.then(
        () => "ok",
        (error: unknown) => error,
      );
      await letTurn();
      session.text("first reply");
      session.end("done", { sessionId: "s-1" });

      const next = await waitForSession(f.adapter, 2);
      expect(f.adapter.resumes).toHaveLength(1);
      expect(f.adapter.resumes[0]?.prompt).toBe("second");
      next.text("second reply");
      next.end("done", { sessionId: "s-1" });
      expect(await firstOutcome).toBe("ok");
      expect(await secondOutcome).toBe("ok");

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "first"],
        ["person", "second"],
        ["agent", "first reply"],
        ["agent", "second reply"],
      ]);
      const users = messages.filter((message) => message.role === "person");
      const firstUser = users[0];
      const secondUser = users[1];
      if (firstUser === undefined || secondUser === undefined) throw new Error("missing person messages");
      expect(messages[2]?.replyTo).toEqual([firstUser.id]);
      expect(messages[3]?.replyTo).toEqual([secondUser.id]);
    } finally {
      f.store.close();
    }
  });

  test("a session update failure does not record a second failed reply", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const originalPut = f.store.put.bind(f.store);
      let failPut = true;
      f.store.put = (type, id, data, cause) => {
        if (failPut && type === "chat") {
          failPut = false;
          throw new Error("put failed");
        }
        return originalPut(type, id, data, cause);
      };
      const stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "hello" });
      const outcome = sending.then(
        () => "ok",
        (error: unknown) => error,
      );
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      session.text("reply");
      session.end("done", { sessionId: "s-update" });
      expect(await outcome).toBe("ok");
      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text, message.failed === true])).toEqual([
        ["person", "hello", false],
        ["agent", "reply", false],
      ]);
      const messageFacts = (await chatFacts(f.store, chat.id)).filter(
        (fact) => fact.kind === "chat.message",
      );
      expect(messageFacts).toHaveLength(2);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("crash recovery closes an open question when the module starts inside a store watch listener", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      f.store.append([
        {
          kind: "chat.question",
          payload: { id: "q1", prompt: "Still there?" },
          cause: "test",
          object: { type: "chat", id: chat.id },
        },
      ]);
      let restarted: Chats | undefined;
      const stopWatch = f.store.watch(
        (fact) => {
          if (fact.kind !== "trigger" || restarted !== undefined) return;
          restarted = openChats({
            store: f.store,
            adapters: [new AwaitedAdapter("fake")],
            attachmentsDir: f.attachmentsDir,
            clock: () => 2_000,
          });
        },
        { object: { type: "chat", id: chat.id } },
      );
      f.store.append([
        {
          kind: "trigger",
          payload: {},
          cause: "test",
          object: { type: "chat", id: chat.id },
        },
      ]);
      stopWatch();
      if (restarted === undefined) throw new Error("the module did not start");
      expect(await restarted.pending(chat.id)).toEqual([]);
      const ends = (await chatFacts(f.store, chat.id)).filter(
        (fact) => fact.kind === "chat.question-end",
      );
      expect(ends).toHaveLength(1);
      expect(ends[0]?.payload).toMatchObject({ id: "q1", reason: "closed" });
    } finally {
      f.store.close();
    }
  });

  test("a message sent while the session is starting is delivered once the session opens", async () => {
    const adapter = new AwaitedAdapter("slow");
    const f = await setup({ adapter });
    try {
      const chat = f.chats.open({ agent: "slow", folder: "/work" });
      const originalStart = adapter.start.bind(adapter);
      let releaseStart = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
      let enteredStart = (): void => undefined;
      const entered = new Promise<void>((resolve) => {
        enteredStart = resolve;
      });
      const delivered = Promise.withResolvers<void>();
      adapter.start = async (request) => {
        enteredStart();
        await gate;
        const session = await originalStart(request);
        if (session instanceof FakeSession) {
          const send = session.sendMessage.bind(session);
          session.sendMessage = async (text: string): Promise<boolean> => {
            const accepted = await send(text);
            if (text === "two" && accepted) delivered.resolve();
            return accepted;
          };
        }
        return session;
      };
      const stream = f.chats.stream(chat.id);
      const personOne = nextEvent(stream);
      const first = f.chats.sendMessage(chat.id, { text: "one" });
      const firstOutcome = first.then(
        () => "ok",
        (error: unknown) => error,
      );
      await personOne;
      await entered;
      const personTwo = nextEvent(stream);
      const second = f.chats.sendMessage(chat.id, { text: "two" });
      const secondOutcome = second.then(
        () => "ok",
        (error: unknown) => error,
      );
      await personTwo;
      releaseStart();

      const session = await waitForSession(adapter, 1);
      await delivered.promise;
      expect(session.messages).toEqual(["two"]);
      session.text("one reply");
      session.end("done");
      expect(await firstOutcome).toBe("ok");
      expect(await secondOutcome).toBe("ok");

      const messages = await f.chats.messages(chat.id);
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "one"],
        ["person", "two"],
        ["agent", "one reply"],
      ]);
      const users = messages.filter((message) => message.role === "person");
      const firstUser = users[0];
      const secondUser = users[1];
      if (firstUser === undefined || secondUser === undefined) throw new Error("missing person messages");
      expect(messages[2]?.replyTo).toEqual([firstUser.id, secondUser.id]);
      expect(adapter.starts).toHaveLength(1);
      expect(adapter.resumes).toHaveLength(0);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("reads never append facts and crash recovery closes open questions once when the module starts", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      f.store.append([
        {
          kind: "chat.question",
          payload: { id: "q-crash", prompt: "Still there?" },
          cause: "test",
          object: { type: "chat", id: chat.id },
        },
      ]);
      const before = f.store.lastSeq();
      expect((await f.chats.pending(chat.id)).map((question) => question.id)).toEqual(["q-crash"]);
      expect((await f.chats.get(chat.id))?.pending.map((question) => question.id)).toEqual([
        "q-crash",
      ]);
      await f.chats.messages(chat.id);
      await f.chats.list();
      expect(f.store.lastSeq()).toBe(before);

      const restarted = openChats({
        store: f.store,
        adapters: [new AwaitedAdapter("fake")],
        attachmentsDir: f.attachmentsDir,
      });
      const afterStart = f.store.lastSeq();
      expect(afterStart).toBe(before + 1);
      expect(await restarted.pending(chat.id)).toEqual([]);
      expect((await f.chats.pending(chat.id)).map((question) => question.id)).toEqual([]);
      expect(f.store.lastSeq()).toBe(afterStart);
      openChats({
        store: f.store,
        adapters: [new AwaitedAdapter("fake")],
        attachmentsDir: f.attachmentsDir,
      });
      expect(f.store.lastSeq()).toBe(afterStart);
    } finally {
      f.store.close();
    }
  });

  test("starting chats with 300 long histories reads only question facts and closes both open questions", async () => {
    const root = await tempRoot();
    const path = join(root, "store.sqlite");
    const store = openStore({ path });
    try {
      const seed = openChats({ store, adapters: [new AwaitedAdapter("fake")] });
      const opened = [];
      const text = "history ".repeat(200);
      for (let index = 0; index < 300; index += 1) {
        const chat = seed.open({ agent: "fake", folder: "/work" });
        opened.push(chat);
        const facts = [];
        for (let message = 0; message < 12; message += 1) {
          facts.push({
            kind: "chat.message",
            payload: {
              id: `m-${index}-${message}`,
              role: "person",
              text,
              attachments: [],
            },
            cause: "test",
            object: { type: "chat", id: chat.id },
          });
        }
        store.append(facts);
      }
      const first = opened[0];
      const second = opened[1];
      if (first === undefined || second === undefined) throw new Error("no chats were opened");
      store.append([
        {
          kind: QUESTION_FACT,
          payload: { id: "q-one", prompt: "Still there?" },
          cause: "test",
          object: { type: "chat", id: first.id },
        },
        {
          kind: QUESTION_FACT,
          payload: { id: "q-two", prompt: "And here?" },
          cause: "test",
          object: { type: "chat", id: second.id },
        },
      ]);

      let factsRead = 0;
      const kindsRead: string[] = [];
      const counted: Store = {
        append: (facts, options) => store.append(facts, options),
        read: (options) => {
          const inner = store.read(options);
          return (async function* () {
            for await (const fact of inner) {
              factsRead += 1;
              kindsRead.push(fact.kind);
              yield fact;
            }
          })();
        },
        readSync: (options) => {
          const facts = store.readSync(options);
          for (const fact of facts) {
            factsRead += 1;
            kindsRead.push(fact.kind);
          }
          return facts;
        },
        watch: (listener, options) =>
          store.watch((fact) => {
            factsRead += 1;
            kindsRead.push(fact.kind);
            listener(fact);
          }, options),
        lastSeq: () => store.lastSeq(),
        put: (type, id, data, cause) => store.put(type, id, data, cause),
        insert: (type, id, data, cause) => store.insert(type, id, data, cause),
        update: (type, id, change, cause) => store.update(type, id, change, cause),
        get: (type, id) => store.get(type, id),
        list: (type, options) => store.list(type, options),
        purge: (objects, cause) => store.purge(objects, cause),
        remove: (type, id, cause) => store.remove(type, id, cause),
        putMany: (writes, cause) => store.putMany(writes, cause),
        versions: (type) => store.versions(type),
        latestSeqs: (type, after) => store.latestSeqs(type, after),
        changeStamp: (type) => store.changeStamp(type),
        snapshot: (work) => store.snapshot(work),
        close: () => store.close(),
      };

      const restarted = openChats({ store: counted, adapters: [new AwaitedAdapter("fake")] });
      const startupKinds = [...kindsRead];
      expect(factsRead).toBe(2);
      expect(startupKinds).toHaveLength(factsRead);
      expect(
        startupKinds.every((kind) => kind === QUESTION_FACT || kind === QUESTION_END_FACT),
      ).toBe(true);
      expect((await restarted.pending(first.id)).map((question) => question.id)).toEqual([]);
      expect((await restarted.pending(second.id)).map((question) => question.id)).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a question left open by a crash is closed on restart", async () => {
    const f = await setup();
    let stream: ChatEventStream | undefined;
    let store2: Store | undefined;
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      stream = f.chats.stream(chat.id);
      const personEvent = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "ask" });
      void sending.catch(() => undefined);
      await personEvent;
      const session = await waitForSession(f.adapter, 1);
      const questionEvent = nextEvent(stream);
      session.ask({ id: "q1", prompt: "Still there?" });
      await questionEvent;
      stream.close();
      stream = undefined;
      f.store.close();

      const adapter = new AwaitedAdapter("fake");
      store2 = openStore({ path: f.path, clock: () => 2_000 });
      const restarted = openChats({
        store: store2,
        adapters: [adapter],
        attachmentsDir: f.attachmentsDir,
        clock: () => 2_000,
      });
      const running = restarted.run(chat.id);
      const recovered = await waitForSession(adapter, 1);
      expect(await restarted.pending(chat.id)).toEqual([]);
      expect((await restarted.get(chat.id))?.pending).toEqual([]);
      expect(await restarted.answerQuestion(chat.id, "q1", { text: "late" })).toBe(false);
      recovered.text("recovered");
      recovered.end("done");
      await running;
      expect(await restarted.pending(chat.id)).toEqual([]);
    } finally {
      stream?.close();
      if (store2 !== undefined) store2.close();
      else f.store.close();
    }
  });
});

describe("a reply's steps", () => {
  test("records text, thinking and tool calls in order, keeps the text, and stores no tool output", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      session.text("Before");
      session.emit({ type: "thinking", text: "weigh " });
      session.emit({ type: "thinking", text: "the options" });
      session.emit({
        type: "tool-start",
        id: "t1",
        name: "bash",
        input: { command: "ls -la", output: "OUTPUT_MUST_NOT_BE_STORED" },
      });
      session.emit({ type: "tool-end", id: "t1", name: "bash", durationMs: 1 });
      session.text("After");
      session.end("done");
      await sending;

      const messages = await f.chats.messages(chat.id);
      const reply = messages.find((message) => message.role === "agent");
      expect(reply?.text).toBe("Before\n\nAfter");
      expect(reply?.items).toEqual([
        { kind: "text", text: "Before" },
        { kind: "thinking", text: "weigh the options" },
        { kind: "tool", name: "bash", summary: "ls -la", result: "ok" },
        { kind: "text", text: "After" },
      ]);
      const stored = JSON.stringify(await chatFacts(f.store, chat.id));
      expect(stored).not.toContain("OUTPUT_MUST_NOT_BE_STORED");
    } finally {
      f.store.close();
    }
  });

  test("records a failed tool with its error and a refused one with its reason, reading the call when it has no summary", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({
        agent: "fake",
        folder: "/work",
        access: { level: "edits", denyCommands: ["rm"] },
      });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      session.emit({ type: "tool-start", id: "f1", name: "bash", input: { command: "cat notes.txt" } });
      session.emit({ type: "tool-end", id: "f1", name: "bash", error: "boom\nmore detail" });
      session.emit({ type: "tool-start", id: "r1", name: "bash", input: { command: "rm -rf /tmp/x" } });
      session.emit({ type: "tool-end", id: "r1", name: "bash", error: "failed" });
      session.text("done");
      session.end("done");
      await sending;

      const messages = await f.chats.messages(chat.id);
      const items = messages.find((message) => message.role === "agent")?.items;
      expect(items).toEqual([
        { kind: "tool", name: "bash", summary: "cat notes.txt", result: "failed", error: "boom more detail" },
        {
          kind: "tool",
          name: "bash",
          summary: "bash denied by the access profile (rule: rm)",
          result: "refused",
          reason: "bash denied by the access profile (rule: rm)",
        },
        { kind: "text", text: "done" },
      ]);
    } finally {
      f.store.close();
    }
  });

  test("cuts a thinking item to 4,000 characters and a summary or error to 300", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      session.emit({ type: "thinking", text: "t".repeat(3_000) });
      session.emit({ type: "thinking", text: "t".repeat(3_000) });
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "s".repeat(500) });
      session.emit({ type: "tool-end", id: "t1", name: "bash", error: "e".repeat(500) });
      session.end("done");
      await sending;

      const items = (await f.chats.messages(chat.id)).find((message) => message.role === "agent")?.items ?? [];
      const thinking = items[0];
      const tool = items[1];
      expect(thinking?.kind === "thinking" ? thinking.text.length : 0).toBe(4_000);
      expect(tool?.kind === "tool" ? tool.summary?.length : 0).toBe(300);
      expect(tool?.kind === "tool" ? tool.error?.length : 0).toBe(300);
      expect(thinking?.kind === "thinking" ? thinking.text.endsWith("…") : false).toBe(true);
      expect(tool?.kind === "tool" ? tool.summary?.endsWith("…") : false).toBe(true);
      expect(tool?.kind === "tool" ? tool.error?.endsWith("…") : false).toBe(true);
    } finally {
      f.store.close();
    }
  });

  test("keeps at most 500 items and counts the rest", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      for (let index = 0; index < 505; index += 1) {
        session.emit({ type: "tool-start", id: `t${index}`, name: "bash", summary: `run ${index}` });
        session.emit({ type: "tool-end", id: `t${index}`, name: "bash" });
      }
      session.end("done");
      await sending;

      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.items).toHaveLength(500);
      expect(reply?.items?.at(-1)).toEqual({
        kind: "tool",
        name: "bash",
        summary: "run 499",
        result: "ok",
      });
      expect(reply?.itemsOmitted).toBe(5);
    } finally {
      f.store.close();
    }
  });

  test("masks a secret in a tool's input or summary before it reaches the store", async () => {
    const secret = "not-a-real-secret-123";
    process.env["OPERAD_TEST_STEP_TOKEN"] = secret;
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      session.emit({ type: "thinking", text: `think ${secret}` });
      session.emit({ type: "tool-start", id: "t1", name: "bash", input: { command: `echo ${secret}` } });
      session.emit({ type: "tool-start", id: "t2", name: "bash", summary: `echo ${secret}` });
      session.emit({ type: "tool-end", id: "t2", name: "bash", error: `failed with ${secret}` });
      session.text("done");
      session.end("done");
      await sending;

      const stored = JSON.stringify(await chatFacts(f.store, chat.id));
      expect(stored).not.toContain(secret);
      const items = (await f.chats.messages(chat.id)).find((message) => message.role === "agent")?.items ?? [];
      expect(JSON.stringify(items)).not.toContain(secret);
      expect(JSON.stringify(items)).toContain("***");
    } finally {
      delete process.env["OPERAD_TEST_STEP_TOKEN"];
      f.store.close();
    }
  });

  test("sends thinking and tool calls as they start and end", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const person = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      await person;
      const session = await waitForSession(f.adapter, 1);

      const thought = nextEvent(stream);
      session.emit({ type: "thinking", text: "weigh " });
      expect(await thought).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "thinking", text: "weigh " },
      });
      const moreThought = nextEvent(stream);
      session.emit({ type: "thinking", text: "it" });
      expect(await moreThought).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "thinking", text: "weigh it" },
      });

      const started = nextEvent(stream);
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
      expect(await started).toEqual({
        type: "item",
        index: 1,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
      });
      const ended = nextEvent(stream);
      session.emit({ type: "tool-end", id: "t1", name: "bash" });
      expect(await ended).toEqual({
        type: "item",
        index: 1,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      });

      session.text("done");
      session.end("done");
      await sending;
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("watchItems replays the steps sent so far while a reply is written", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      const processed = Promise.withResolvers<void>();
      const stopEvents = f.chats.watchItems(chat.id, (item) => {
        if (item.item.kind === "tool" && item.item.result === "ok") processed.resolve();
      });
      session.emit({ type: "thinking", text: "weigh it" });
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
      session.emit({ type: "tool-end", id: "t1", name: "bash" });
      await processed.promise;
      stopEvents();

      const seen: ChatMessageItem[] = [];
      const stop = f.chats.watchItems(chat.id, (item) => seen.push(item.item));
      stop();
      expect(seen).toEqual([
        { kind: "thinking", text: "weigh it" },
        { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      ]);

      session.end("done");
      await sending;
      const later: ChatMessageItem[] = [];
      const stopLater = f.chats.watchItems(chat.id, (item) => later.push(item.item));
      stopLater();
      expect(later).toEqual([]);
    } finally {
      f.store.close();
    }
  });

  test("sends each step at its index and at the words before it, and a reconnect keeps them", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const person = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const personEvent = await person;
      const after = personEvent.seq;
      const session = await waitForSession(f.adapter, 1);

      session.text("Hello");
      const thought = nextEvent(stream);
      session.emit({ type: "thinking", text: "weigh " });
      expect(await thought).toEqual({
        type: "item",
        index: 0,
        at: 5,
        item: { kind: "thinking", text: "weigh " },
      });
      const secondThought = nextEvent(stream);
      session.emit({ type: "thinking", text: "it" });
      expect(await secondThought).toEqual({
        type: "item",
        index: 0,
        at: 5,
        item: { kind: "thinking", text: "weigh it" },
      });
      stream.close();

      const again = f.chats.stream(chat.id, { after });
      expect(await nextEvent(again)).toEqual({
        type: "item",
        index: 0,
        at: 5,
        item: { kind: "thinking", text: "weigh it" },
      });
      const more = nextEvent(again);
      session.emit({ type: "thinking", text: " more" });
      expect(await more).toEqual({
        type: "item",
        index: 0,
        at: 5,
        item: { kind: "thinking", text: "weigh it more" },
      });
      const toolStarted = nextEvent(again);
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
      expect(await toolStarted).toEqual({
        type: "item",
        index: 1,
        at: 5,
        item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
      });
      const toolEnded = nextEvent(again);
      session.emit({ type: "tool-end", id: "t1", name: "bash" });
      expect(await toolEnded).toEqual({
        type: "item",
        index: 1,
        at: 5,
        item: { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      });
      const nextThought = nextEvent(again);
      session.text(" world");
      session.emit({ type: "thinking", text: "after words" });
      expect(await nextThought).toEqual({
        type: "item",
        index: 2,
        at: 13,
        item: { kind: "thinking", text: "after words" },
      });
      again.close();
      session.end("done");
      await sending;
    } finally {
      f.store.close();
    }
  });

  test("a thought that grew 2000 times is one item in the replay, with its latest form", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      const grown = Promise.withResolvers<void>();
      const stopProgress = f.chats.watchItems(chat.id, (item) => {
        if (item.item.kind === "thinking" && item.item.text.length === 2000) grown.resolve();
      });
      for (let piece = 0; piece < 2000; piece += 1) {
        session.emit({ type: "thinking", text: "a" });
      }
      await grown.promise;
      stopProgress();
      const replay: ChatMessageItem[] = [];
      const stop = f.chats.watchItems(chat.id, (item) => replay.push(item.item));
      stop();
      expect(replay).toEqual([{ kind: "thinking", text: "a".repeat(2000) }]);
      const events: ChatEvent[] = [];
      const live = f.chats.stream(chat.id, { after: f.store.lastSeq() });
      events.push(await nextEvent(live));
      const updated = nextEvent(live);
      session.emit({ type: "thinking", text: "b" });
      events.push(await updated);
      live.close();
      expect(events).toEqual([
        { type: "item", index: 0, at: 0, item: { kind: "thinking", text: "a".repeat(2000) } },
        { type: "item", index: 0, at: 0, item: { kind: "thinking", text: `${"a".repeat(2000)}b` } },
      ]);
      session.end("done");
      await sending;
    } finally {
      f.store.close();
    }
  });

  test("sends a thought again only when its stored form changes, including the exact 4000 boundary", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      const seen: ChatEvent[] = [];
      const tool = Promise.withResolvers<void>();
      const stop = f.chats.watchItems(chat.id, (item) => {
        seen.push({ type: "item", index: item.index, at: item.at, item: item.item });
        if (item.item.kind === "tool" && item.item.result === "ok") tool.resolve();
      });
      const exact = "a".repeat(4_000);
      const cut = `${"a".repeat(3_999)}…`;
      session.emit({ type: "thinking", text: exact });
      session.emit({ type: "thinking", text: "b" });
      session.emit({ type: "thinking", text: "c" });
      session.emit({ type: "thinking", text: "d" });
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
      session.emit({ type: "tool-end", id: "t1", name: "bash" });
      await tool.promise;
      stop();
      expect(seen).toEqual([
        { type: "item", index: 0, at: 0, item: { kind: "thinking", text: exact } },
        { type: "item", index: 0, at: 0, item: { kind: "thinking", text: cut } },
        { type: "item", index: 1, at: 0, item: { kind: "tool", name: "bash", summary: "ls", result: "running" } },
        { type: "item", index: 1, at: 0, item: { kind: "tool", name: "bash", summary: "ls", result: "ok" } },
      ]);
      session.end("done");
      await sending;
      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.items).toEqual([
        { kind: "thinking", text: cut },
        { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      ]);
    } finally {
      f.store.close();
    }
  });

  test("past the item limit a growing thought and growing words stay one item, counted once, and are not sent live", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const session = await waitForSession(f.adapter, 1);
      const live = new Map<number, ChatEvent>();
      const stop = f.chats.watchItems(chat.id, (item) => {
        live.set(item.index, { type: "item", index: item.index, at: item.at, item: item.item });
      });
      for (let index = 0; index < 500; index += 1) {
        session.emit({ type: "tool-start", id: `t${index}`, name: "bash", summary: `run ${index}` });
        session.emit({ type: "tool-end", id: `t${index}`, name: "bash" });
      }
      for (let piece = 0; piece < 300; piece += 1) {
        session.emit({ type: "thinking", text: "t" });
      }
      for (let piece = 0; piece < 300; piece += 1) {
        session.text("w");
      }
      session.end("done");
      await sending;
      stop();

      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.items).toHaveLength(500);
      expect(reply?.itemsOmitted).toBe(2);
      expect(live.size).toBe(500);
      expect([...live.values()].map((event) => (event.type === "item" ? event.index : -1))).toEqual([
        ...Array.from({ length: 500 }, (_, index) => index),
      ]);
      expect(live.size).toBe(reply?.items?.filter((item) => item.kind !== "text").length ?? -1);
    } finally {
      f.store.close();
    }
  });

  test("two overlapping tool calls keep their indexes when they end in the other order", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const person = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      await person;
      const session = await waitForSession(f.adapter, 1);

      const firstStart = nextEvent(stream);
      session.emit({ type: "tool-start", id: "a", name: "bash", summary: "first" });
      expect(await firstStart).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "first", result: "running" },
      });
      const secondStart = nextEvent(stream);
      session.emit({ type: "tool-start", id: "b", name: "bash", summary: "second" });
      expect(await secondStart).toEqual({
        type: "item",
        index: 1,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "second", result: "running" },
      });
      const secondEnd = nextEvent(stream);
      session.emit({ type: "tool-end", id: "b", name: "bash" });
      expect(await secondEnd).toEqual({
        type: "item",
        index: 1,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "second", result: "ok" },
      });
      const firstEnd = nextEvent(stream);
      session.emit({ type: "tool-end", id: "a", name: "bash" });
      expect(await firstEnd).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "first", result: "ok" },
      });

      session.end("done");
      await sending;
      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.items).toEqual([
        { kind: "tool", name: "bash", summary: "first", result: "ok" },
        { kind: "tool", name: "bash", summary: "second", result: "ok" },
      ]);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a thought while a tool call is open takes the next index and the call keeps its own", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const person = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      await person;
      const session = await waitForSession(f.adapter, 1);

      const started = nextEvent(stream);
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "open" });
      expect(await started).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "open", result: "running" },
      });
      const thought = nextEvent(stream);
      session.emit({ type: "thinking", text: "while open" });
      expect(await thought).toEqual({
        type: "item",
        index: 1,
        at: 0,
        item: { kind: "thinking", text: "while open" },
      });
      const ended = nextEvent(stream);
      session.emit({ type: "tool-end", id: "t1", name: "bash" });
      expect(await ended).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "open", result: "ok" },
      });

      session.end("done");
      await sending;
      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.items).toEqual([
        { kind: "tool", name: "bash", summary: "open", result: "ok" },
        { kind: "thinking", text: "while open" },
      ]);
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("a call still running when the reply is stopped is live running and stored without it", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const stream = f.chats.stream(chat.id);
      const person = nextEvent(stream);
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const outcome = sending.then(
        () => "ok",
        (error: unknown) => error,
      );
      await person;
      const session = await waitForSession(f.adapter, 1);
      const started = nextEvent(stream);
      session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
      expect(await started).toEqual({
        type: "item",
        index: 0,
        at: 0,
        item: { kind: "tool", name: "bash", summary: "ls", result: "running" },
      });

      await f.chats.stop(chat.id);
      const stopped = await outcome;
      expect(stopped).toBeInstanceOf(ChatReplyFailedError);
      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.items).toEqual([
        { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      ]);
      expect(JSON.stringify(reply)).not.toContain('"running"');
      stream.close();
    } finally {
      f.store.close();
    }
  });

  test("keeps a refused call with its reason when the agent ends with no words", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const sending = f.chats.sendMessage(chat.id, { text: "go" });
      const outcome = sending.then(
        () => "ok",
        (error: unknown) => error,
      );
      const session = await waitForSession(f.adapter, 1);
      // The shape agy emits: a denied summary, then a failed end that hides the refusal.
      session.emit({
        type: "tool-start",
        id: "c1",
        name: "run_command",
        summary: "bash denied by the access profile (rule: make test)",
      });
      session.emit({ type: "tool-end", id: "c1", name: "run_command", error: "failed" });
      session.end("failed", { message: "the agent ended without an answer" });
      const failed = await outcome;
      expect(failed).toBeInstanceOf(ChatReplyFailedError);

      const reply = (await f.chats.messages(chat.id)).find((message) => message.role === "agent");
      expect(reply?.text).toBe("");
      expect(reply?.failed).toBe(true);
      expect(reply?.items).toEqual([
        {
          kind: "tool",
          name: "run_command",
          summary: "bash denied by the access profile (rule: make test)",
          result: "refused",
          reason: "bash denied by the access profile (rule: make test)",
        },
      ]);
    } finally {
      f.store.close();
    }
  });
});

describe("attachments", () => {
  test("are stored with the message and named in the prompt", async () => {
    const f = await setup();
    try {
      const source = join(f.root, "notes.txt");
      await writeFile(source, "hello file");
      const chat = f.chats.open({ agent: "fake", folder: "/work" });

      const sending = f.chats.sendMessage(chat.id, {
        text: "look at these",
        attachments: [
          { path: source },
          {
            bytes: new Uint8Array([1, 2, 3]),
            name: "photo.png",
            type: "image/png",
            caption: "  the picture  ",
          },
        ],
      });
      const session = await waitForSession(f.adapter, 1);
      // The send stops at the reply; read the stored message while the session runs.
      const stored = await f.chats.messages(chat.id);
      expect(stored).toHaveLength(1);
      const person = stored[0];
      if (person === undefined) throw new Error("no person message");
      expect(person.text).toBe("look at these");
      expect(person.attachments).toHaveLength(2);
      const notes = person.attachments[0];
      const photo = person.attachments[1];
      if (notes === undefined || photo === undefined) throw new Error("attachments missing");
      expect(notes.name).toBe("notes.txt");
      expect(notes.type).toBe("text/plain");
      expect(notes.size).toBe("hello file".length);
      expect(notes.path.startsWith(f.attachmentsDir)).toBe(true);
      expect(readFileSync(notes.path, "utf8")).toBe("hello file");
      expect(existsSync(notes.path)).toBe(true);
      expect(photo.name).toBe("photo.png");
      expect(photo.type).toBe("image/png");
      expect(photo.size).toBe(3);
      expect(photo.caption).toBe("the picture");
      expect([...readFileSync(photo.path)]).toEqual([1, 2, 3]);

      const prompt = f.adapter.starts[0]?.prompt ?? "";
      expect(prompt).toContain("look at these");
      expect(prompt).toContain(`- ${notes.path} (notes.txt, text/plain, 10 B)`);
      expect(prompt).toContain(`- ${photo.path} (photo.png, image/png, 3 B)`);

      session.text("seen");
      session.end("done");
      await sending;

      const onlyFile = f.chats.sendMessage(chat.id, {
        attachments: [{ path: source }],
      });
      const next = await waitForSession(f.adapter, 2);
      const messages = await f.chats.messages(chat.id);
      expect(messages.at(-1)?.text).toBe("");
      expect(messages.at(-1)?.attachments).toHaveLength(1);
      next.text("got the file");
      next.end("done");
      await onlyFile;

      await expect(
        f.chats.sendMessage(chat.id, { text: "missing", attachments: [{ path: join(f.root, "nope") }] }),
      ).rejects.toThrow("is not there");
      await expect(f.chats.sendMessage(chat.id, {})).rejects.toThrow("needs text or an attachment");
    } finally {
      f.store.close();
    }
  });
});

describe("reading open questions and ids", () => {
  test("open questions come by chat in id order, and a chat with none is never read", async () => {
    const f = await setup();
    try {
      const reads: (string | undefined)[] = [];
      const spied = new Proxy(f.store, {
        get(target, property) {
          if (property === "read") {
            return (options: Parameters<Store["read"]>[0]) => {
              reads.push(options?.object?.id);
              return target.read(options);
            };
          }
          const value: unknown = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const chats = openChats({ store: spied, adapters: [f.adapter], attachmentsDir: f.attachmentsDir, clock: () => 2_000 });
      chats.addServerQuestions({ owns: () => true, answer: () => false, settle: () => undefined });
      const asked = chats.open({ agent: "fake", folder: "/work" });
      const quiet = chats.open({ agent: "fake", folder: "/work" });
      const answered = chats.open({ agent: "fake", folder: "/work" });
      await chats.post(quiet.id, { text: "nothing to ask" });
      await chats.post(asked.id, { text: "before the question" });
      await chats.ask(asked.id, { id: "q1", prompt: "Which branch?" });
      await chats.ask(answered.id, { id: "q2", prompt: "Merge?" });
      await chats.ask(answered.id, { id: "q3", prompt: "Close it?" });
      expect(await chats.answerQuestion(answered.id, "q2", { choices: [], text: "yes" })).toBe(true);
      reads.length = 0;

      const open = await chats.openQuestions();
      expect([...open.keys()]).toEqual([asked.id, answered.id].sort());
      for (const id of [asked.id, answered.id]) expect(open.get(id)).toEqual((await chats.get(id))?.pending ?? []);
      expect(open.get(answered.id)?.map((question) => question.id)).toEqual(["q3"]);
      expect(open.get(asked.id)?.[0]?.after).toBe((await chats.get(asked.id))?.messages.at(-1)?.id ?? "missing");
      reads.length = 0;
      await chats.openQuestions();
      expect(reads).not.toContain(quiet.id);

      expect([...(await chats.openQuestions(quiet.id)).keys()]).toEqual([]);
      expect([...(await chats.openQuestions(answered.id)).keys()]).toEqual([answered.id]);
      expect([...(await chats.openQuestions("no-such-chat")).keys()]).toEqual([]);
      expect(chats.ids()).toEqual([asked.id, quiet.id, answered.id].sort());
    } finally {
      f.store.close();
    }
  });
});
