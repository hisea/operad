import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ChatInputError,
  FakeSession,
  openChats,
  openStore,
  type ChatEvent,
  type ChatEventStream,
  type Chats,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function setup(adapter = new AwaitedAdapter("fake")) {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const attachmentsDir = join(root, "attachments");
  const store = openStore({ path, clock: () => 1_000 });
  let messageSeq = 1;
  const chats = openChats({
    store,
    adapters: [adapter],
    attachmentsDir,
    clock: () => 1_000,
    newId: () => "c1",
    newMessageId: () => `m${messageSeq++}`,
  });
  chats.open({ agent: adapter.name, folder: "/work" });
  return { chats, store, adapter, root, path, attachmentsDir };
}

/** The first event of the stream that fits. */
async function until(stream: ChatEventStream, fits: (event: ChatEvent) => boolean): Promise<ChatEvent> {
  for await (const event of stream) if (fits(event)) return event;
  throw new Error("the stream ended");
}

/** Starts a reply and waits until its session runs. */
async function running(chats: Chats, adapter: AwaitedAdapter): Promise<FakeSession> {
  void chats.sendMessage("c1", { text: "first" }).catch(() => undefined);
  return await adapter.session();
}

describe("messages that wait for a reply to end", () => {
  test("a message sent while a reply runs waits; sent while none runs it is not taken", async () => {
    const f = await setup();
    try {
      expect(await f.chats.enqueue("c1", { text: "nothing runs" })).toBeUndefined();
      expect(await f.chats.waiting("c1")).toEqual([]);
      expect(await f.chats.messages("c1")).toEqual([]);

      const session = await running(f.chats, f.adapter);
      const held = await f.chats.enqueue("c1", { text: "later" });
      expect(held?.text).toBe("later");
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(["later"]);
      // It is no message of the chat yet and the agent was given nothing.
      expect((await f.chats.messages("c1")).map((message) => message.text)).toEqual(["first"]);
      expect(session.messages).toEqual([]);
      expect((await f.chats.get("c1"))?.waiting.map((message) => message.id)).toEqual([held?.id ?? ""]);
    } finally {
      f.store.close();
    }
  });

  test("when the reply ends the waiting messages are sent in their order as one turn", async () => {
    const f = await setup();
    try {
      const first = await running(f.chats, f.adapter);
      const one = await f.chats.enqueue("c1", { text: "one" });
      const two = await f.chats.enqueue("c1", { text: "two" });
      first.text("answer");
      first.end("done", { sessionId: "s1" });
      const second = await f.adapter.session();
      expect(f.adapter.resumes[0]?.prompt).toBe("one\n\n---\n\ntwo");
      second.text("both");
      second.end("done", { sessionId: "s1" });
      await f.chats.run("c1");
      const messages = await f.chats.messages("c1");
      expect(messages.map((message) => [message.role, message.text])).toEqual([
        ["person", "first"],
        ["agent", "answer"],
        ["person", "one"],
        ["person", "two"],
        ["agent", "both"],
      ]);
      expect(messages[4]?.replyTo).toEqual([one?.id ?? "", two?.id ?? ""]);
      expect(await f.chats.waiting("c1")).toEqual([]);
    } finally {
      f.store.close();
    }
  });

  test("a waiting message can be given a new text, which is the text that is sent", async () => {
    const f = await setup();
    try {
      const first = await running(f.chats, f.adapter);
      const held = await f.chats.enqueue("c1", { text: "draft" });
      const id = held?.id ?? "";
      const stream = f.chats.stream("c1", { after: 0 });
      const outcome = await f.chats.changeWaiting("c1", id, "better");
      expect(outcome).toMatchObject({ ok: true, message: { id, text: "better" } });
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(["better"]);
      expect(await until(stream, (event) => event.type === "waiting-edit")).toMatchObject({ messageId: id, text: "better" });
      stream.close();
      await expect(f.chats.changeWaiting("c1", id, "  ")).rejects.toBeInstanceOf(ChatInputError);
      first.end("done", { sessionId: "s1" });
      await f.adapter.session();
      expect(f.adapter.resumes[0]?.prompt).toBe("better");
    } finally {
      f.store.close();
    }
  });

  test("a withdrawn message is never sent, and its files are deleted", async () => {
    const f = await setup();
    try {
      const first = await running(f.chats, f.adapter);
      const held = await f.chats.enqueue("c1", { text: "oops", attachments: [{ bytes: new Uint8Array([1, 2, 3]), name: "a.txt" }] });
      const id = held?.id ?? "";
      const path = held?.attachments[0]?.path ?? "";
      expect(existsSync(path)).toBe(true);
      const stream = f.chats.stream("c1", { after: 0 });
      expect(await f.chats.withdrawWaiting("c1", id)).toMatchObject({ ok: true });
      expect(existsSync(path)).toBe(false);
      expect(await until(stream, (event) => event.type === "waiting-end")).toMatchObject({ messageId: id, reason: "withdrawn" });
      stream.close();
      expect(await f.chats.waiting("c1")).toEqual([]);
      first.end("done", { sessionId: "s1" });
      await f.chats.run("c1");
      expect(f.adapter.resumes).toHaveLength(0);
      expect((await f.chats.messages("c1")).map((message) => message.text)).toEqual(["first", ""]);
      expect(await f.chats.withdrawWaiting("c1", id)).toEqual({ ok: false, why: "withdrawn" });
      expect(await f.chats.changeWaiting("c1", "nope", "x")).toEqual({ ok: false, why: "unknown" });
    } finally {
      f.store.close();
    }
  });

  test("sending one now hands it to the running reply and it becomes a message of that reply", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      const held = await f.chats.enqueue("c1", { text: "now please" });
      const other = await f.chats.enqueue("c1", { text: "still waits" });
      const stream = f.chats.stream("c1", { after: 0 });
      expect(await f.chats.sendWaitingNow("c1", held?.id ?? "")).toMatchObject({ ok: true });
      expect(session.messages).toEqual(["now please"]);
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(["still waits"]);
      expect(await until(stream, (event) => event.type === "waiting-end")).toMatchObject({ messageId: held?.id, reason: "sent" });
      stream.close();
      expect(await f.chats.sendWaitingNow("c1", held?.id ?? "")).toEqual({ ok: false, why: "sent" });
      session.text("answer");
      session.end("done", { sessionId: "s1" });
      const next = await f.adapter.session();
      next.end("done", { sessionId: "s1" });
      await f.chats.run("c1");
      const messages = await f.chats.messages("c1");
      expect(messages.find((message) => message.role === "agent")?.replyTo).toEqual([messages[0]?.id ?? "", held?.id ?? ""]);
      expect(other).toBeDefined();
    } finally {
      f.store.close();
    }
  });

  test("where the agent cannot take it now, it stays waiting and the outcome says so", async () => {
    const f = await setup(new AwaitedAdapter({ name: "quiet", supportsMessages: false }));
    try {
      const session = await running(f.chats, f.adapter);
      const held = await f.chats.enqueue("c1", { text: "sooner" });
      expect(await f.chats.sendWaitingNow("c1", held?.id ?? "")).toEqual({ ok: false, why: "refused" });
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(["sooner"]);
      // It can be changed again once the attempt is over.
      expect(await f.chats.changeWaiting("c1", held?.id ?? "", "later")).toMatchObject({ ok: true });
      session.end("done", { sessionId: "s1" });
      await f.adapter.session();
      expect(f.adapter.resumes[0]?.prompt).toBe("later");
    } finally {
      f.store.close();
    }
  });

  test("a change or a withdrawal that comes as the message is being sent is refused, and it is only sent", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      const held = await f.chats.enqueue("c1", { text: "going" });
      const id = held?.id ?? "";
      const gate = Promise.withResolvers<void>();
      const take = session.sendMessage.bind(session);
      session.sendMessage = async (text) => {
        await gate.promise;
        return take(text);
      };
      const sending = f.chats.sendWaitingNow("c1", id);
      expect(await f.chats.changeWaiting("c1", id, "edited")).toEqual({ ok: false, why: "sending" });
      expect(await f.chats.withdrawWaiting("c1", id)).toEqual({ ok: false, why: "sending" });
      gate.resolve();
      expect(await sending).toMatchObject({ ok: true });
      expect(session.messages).toEqual(["going"]);
      expect(await f.chats.withdrawWaiting("c1", id)).toEqual({ ok: false, why: "sent" });
      expect((await f.chats.messages("c1")).map((message) => message.text)).toEqual(["first", "going"]);
    } finally {
      f.store.close();
    }
  });

  test("a stop keeps the waiting messages; the next message the person sends takes them with it, in order", async () => {
    const f = await setup();
    try {
      await running(f.chats, f.adapter);
      await f.chats.enqueue("c1", { text: "w1" });
      await f.chats.enqueue("c1", { text: "w2" });
      await f.chats.stop("c1");
      expect(f.adapter.resumes).toHaveLength(0);
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(["w1", "w2"]);
      const sent = f.chats.sendMessage("c1", { text: "w3" });
      const next = await f.adapter.session();
      expect(f.adapter.resumes[0]?.prompt ?? f.adapter.starts.at(-1)?.prompt).toContain("w1\n\n---\n\nw2\n\n---\n\nw3");
      next.end("done", { sessionId: "s1" });
      await sent;
      expect(await f.chats.waiting("c1")).toEqual([]);
      const texts = (await f.chats.messages("c1")).filter((message) => message.role === "person").map((message) => message.text);
      expect(texts).toEqual(["first", "w1", "w2", "w3"]);
    } finally {
      f.store.close();
    }
  });

  test.each([
    ["the person's", { type: "person" } as const, [], true],
    ["another session's", { type: "session", id: "s9" } as const, ["w1"], undefined],
  ])("after a stop, %s message takes the waiting ones and the request for a new session only if it is the person's", async (_, sender, left, fresh) => {
    const f = await setup();
    try {
      await running(f.chats, f.adapter);
      await f.chats.enqueue("c1", { text: "w1" });
      await f.chats.stop("c1");
      f.chats.startNewSession("c1");
      const posted = await f.chats.post("c1", { text: "next" }, { sender });
      expect(posted.newSession).toBe(fresh);
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(left);
      expect((await f.chats.get("c1"))?.fresh).toBe(true);
    } finally {
      f.store.close();
    }
  });

  test("one sent by now after a stop goes alone as a turn of its own", async () => {
    const f = await setup();
    try {
      await running(f.chats, f.adapter);
      await f.chats.enqueue("c1", { text: "w1" });
      const two = await f.chats.enqueue("c1", { text: "w2" });
      await f.chats.stop("c1");
      expect(await f.chats.sendWaitingNow("c1", two?.id ?? "")).toMatchObject({ ok: true });
      const next = await f.adapter.session();
      expect(next.request.prompt).toBe("w2");
      expect((await f.chats.waiting("c1")).map((message) => message.text)).toEqual(["w1"]);
      next.end("done", { sessionId: "s1" });
    } finally {
      f.store.close();
    }
  });

  test("a restart loses none and sends none twice", async () => {
    const f = await setup();
    const first = await running(f.chats, f.adapter);
    const held = await f.chats.enqueue("c1", { text: "kept" });
    first.end("done", { sessionId: "s1" });
    await f.adapter.session();
    f.store.close();

    // A new process: the reply that ran had sent the waiting message once, as a message.
    const store = openStore({ path: f.path, clock: () => 1_000 });
    try {
      const chats = openChats({ store, adapters: [new AwaitedAdapter("fake")], attachmentsDir: f.attachmentsDir, clock: () => 1_000 });
      const messages = await chats.messages("c1");
      expect(messages.filter((message) => message.id === held?.id)).toHaveLength(1);
      expect(await chats.waiting("c1")).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a message still waiting after a restart is there, and goes once with the next message", async () => {
    const f = await setup();
    await running(f.chats, f.adapter);
    const held = await f.chats.enqueue("c1", { text: "kept" });
    await f.chats.stop("c1");
    f.store.close();

    const store = openStore({ path: f.path, clock: () => 1_000 });
    try {
      const adapter = new AwaitedAdapter("fake");
      const chats = openChats({ store, adapters: [adapter], attachmentsDir: f.attachmentsDir, clock: () => 1_000 });
      expect((await chats.waiting("c1")).map((message) => message.id)).toEqual([held?.id ?? ""]);
      const sent = chats.sendMessage("c1", { text: "next" });
      const session = await adapter.session();
      session.end("done", { sessionId: "s1" });
      await sent;
      expect(await chats.waiting("c1")).toEqual([]);
      const texts = (await chats.messages("c1")).filter((message) => message.role === "person").map((message) => message.text);
      expect(texts).toEqual(["first", "kept", "next"]);
    } finally {
      store.close();
    }
  });

  test("a message whose files were still being kept when the reply ended is not left waiting", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      let ended = false;
      // The reply ends while the message's file is being stored.
      const file = {
        bytes: new Uint8Array([1]),
        get name(): string {
          if (!ended) {
            ended = true;
            session.end("done", { sessionId: "s1" });
          }
          return "a.txt";
        },
      };
      const held = await f.chats.enqueue("c1", { text: "late", attachments: [file] });
      expect(held).toBeDefined();
      const next = await f.adapter.session();
      expect(next.request.prompt).toContain("late");
      next.end("done", { sessionId: "s1" });
      await f.chats.run("c1");
      expect(await f.chats.waiting("c1")).toEqual([]);
    } finally {
      f.store.close();
    }
  });

  test("a waiting message is announced on the stream, and a client that reads the chat later sees the same", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      const stream = f.chats.stream("c1", { after: 0 });
      const held = await f.chats.enqueue("c1", { text: "hello" });
      const event = await until(stream, (item) => item.type === "waiting");
      expect(event).toMatchObject({ type: "waiting", message: { id: held?.id, text: "hello" } });
      stream.close();
      session.end("done", { sessionId: "s1" });
    } finally {
      f.store.close();
    }
  });
});

describe("a message that is to start a new session", () => {
  test("withdrawing it keeps the request for the next message", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      f.chats.startNewSession("c1");
      const held = await f.chats.enqueue("c1", { text: "changed my mind" });
      expect(await f.chats.withdrawWaiting("c1", held?.id ?? "")).toMatchObject({ ok: true });
      expect((await f.chats.get("c1"))?.fresh).toBe(true);
      const again = await f.chats.enqueue("c1", { text: "this one" });
      expect(again?.newSession).toBe(true);
      session.end("done", { sessionId: "s1" });
      const next = await f.adapter.session();
      expect(f.adapter.starts).toHaveLength(2);
      next.end("done", { sessionId: "s2" });
      await f.chats.run("c1");
      expect((await f.chats.get("c1"))?.fresh).toBeUndefined();
    } finally {
      f.store.close();
    }
  });
});

describe("a message the agent is asked to take during a reply", () => {
  /** Makes the session answer only when the test says; resolves once it was asked. */
  function held(session: FakeSession) {
    const asked = Promise.withResolvers<(taken: boolean) => void>();
    const texts: string[] = [];
    session.sendMessage = (text) =>
      new Promise<boolean>((resolve) => {
        texts.push(text);
        asked.resolve(resolve);
      });
    return { asked: asked.promise, texts };
  }

  test.each<[string, (chats: Chats, text: string) => Promise<unknown>]>([
    ["sent", (chats, text) => chats.sendMessage("c1", { text })],
    ["given by `deliver`", (chats, text) => chats.deliver("c1", text)],
    ["sent now from waiting", async (chats, text) => chats.sendWaitingNow("c1", (await chats.enqueue("c1", { text }))?.id ?? "")],
  ])("is answered once when taken, and not asked again in the next round: %s", async (_, give) => {
    const f = await setup();
    try {
      const first = f.chats.sendMessage("c1", { text: "first" });
      const session = await f.adapter.session();
      const agent = held(session);
      const second = give(f.chats, "do not commit yet");
      const answer = await agent.asked;
      session.text("done, nothing committed");
      // The run has ended and the reply is not stored yet: it waits for the answer.
      session.end("done");
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect((await f.chats.messages("c1")).map((message) => message.role)).not.toContain("agent");
      answer(true);
      await Promise.all([first, second]);
      const messages = await f.chats.messages("c1");
      const asked = messages.filter((message) => message.role === "person").map((message) => message.id);
      expect(asked).toHaveLength(2);
      expect(messages.at(-1)?.replyTo).toEqual(asked);
      expect(agent.texts).toEqual(["do not commit yet"]);
      expect(f.adapter.resumes).toHaveLength(0);
    } finally {
      f.store.close();
    }
  });

  test.each([
    ["is given to the running reply", false, ["now"]],
    ["that asks for a new session is not given to it", true, []],
  ])("a posted message %s", async (_, newSession, given) => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await f.chats.post("c1", { text: "now", newSession }, { toRunning: true });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(session.messages).toEqual(given);
      await f.chats.stop("c1");
    } finally {
      f.store.close();
    }
  });

  test("goes to the next round when not taken", async () => {
    const f = await setup();
    try {
      const first = f.chats.sendMessage("c1", { text: "first" });
      const session = await f.adapter.session();
      const agent = held(session);
      const second = f.chats.sendMessage("c1", { text: "do not commit yet" });
      const answer = await agent.asked;
      answer(false);
      session.end("done");
      const next = await f.adapter.session();
      expect(f.adapter.resumes[0]?.prompt).toBe("do not commit yet");
      next.end("done");
      const [one, two] = await Promise.all([first, second]);
      const replies = (await f.chats.messages("c1")).filter((message) => message.role === "agent");
      expect(replies.map((reply) => reply.replyTo)).toEqual([[one.id], [two.id]]);
    } finally {
      f.store.close();
    }
  });

  test("by \"send now\" goes on waiting when not taken, and is sent when the reply ends", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      const agent = held(session);
      const waiting = await f.chats.enqueue("c1", { text: "do not commit yet" });
      if (waiting === undefined) throw new Error("it did not wait");
      const sending = f.chats.sendWaitingNow("c1", waiting.id);
      (await agent.asked)(false);
      expect(await sending).toEqual({ ok: false, why: "refused" });
      expect((await f.chats.waiting("c1")).map((message) => message.id)).toEqual([waiting.id]);
      session.end("done");
      const next = await f.adapter.session();
      expect(f.adapter.resumes[0]?.prompt).toBe("do not commit yet");
      next.end("done");
    } finally {
      f.store.close();
    }
  });

  test("by `deliver` is not stored when not taken", async () => {
    const f = await setup();
    try {
      const session = await running(f.chats, f.adapter);
      const agent = held(session);
      const delivering = f.chats.deliver("c1", "do not commit yet");
      (await agent.asked)(false);
      expect(await delivering).toBe(false);
      expect((await f.chats.messages("c1")).map((message) => message.text)).toEqual(["first"]);
      session.end("done");
    } finally {
      f.store.close();
    }
  });
});
