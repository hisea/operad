import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FakeAdapter,
  FakeSession,
  openChats,
  openStore,
  type ChatEvent,
  type ChatEventStream,
  type Chats,
  type ChatsOptions,
  type Store,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

interface Fixture {
  readonly chats: Chats;
  readonly store: Store;
  readonly adapter: FakeAdapter;
  readonly root: string;
  readonly attachmentsDir: string;
  readonly path: string;
  setNow(value: number): void;
}

async function setup(
  options: {
    readonly adapter?: FakeAdapter;
    readonly chats?: Partial<ChatsOptions>;
  } = {},
): Promise<Fixture> {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const attachmentsDir = join(root, "attachments");
  let now = 1_000;
  const store = openStore({ path, clock: () => now });
  const adapter = options.adapter ?? new FakeAdapter("fake");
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

async function waitForSession(adapter: FakeAdapter, count: number): Promise<FakeSession> {
  await waitUntil(() => adapter.sessions.length >= count);
  const session = adapter.sessions[count - 1];
  if (session === undefined) throw new Error(`no session ${count}`);
  return session;
}

async function nextEvent(stream: ChatEventStream): Promise<ChatEvent> {
  const iterator = stream[Symbol.asyncIterator]();
  const result = await iterator.next();
  if (result.done) throw new Error("the stream ended");
  return result.value;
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

  test("messages arriving during a reply go to an agent that takes them mid-run", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work" });
      const first = f.chats.sendMessage(chat.id, { text: "first" });
      const session = await waitForSession(f.adapter, 1);
      const second = f.chats.sendMessage(chat.id, { text: "second" });
      await waitUntil(() => session.messages.length === 1);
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
    const adapter = new FakeAdapter({ name: "quiet", supportsMessages: false });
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

      const restartedAdapter = new FakeAdapter("fake");
      let messageSeq = 10;
      const restarted = openChats({
        store: f.store,
        adapters: [restartedAdapter],
        attachmentsDir: f.attachmentsDir,
        clock: () => 5_000,
        newMessageId: () => `m${messageSeq++}`,
      });
      let runDone = false;
      const running = restarted.run(chat.id).then(() => {
        runDone = true;
      });
      await waitUntil(() => runDone || restartedAdapter.sessions.length > 0);
      if (!runDone) {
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
