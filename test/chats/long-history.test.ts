/**
 * What a list or the inbox needs of the chats is read without their history, and
 * stays what the store alone says, also after a restart.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { messageFactPayload, questionEndFactPayload, questionFactPayload, unansweredMessages } from "../../src/chats/persistence.ts";
import { CHAT_OBJECT_TYPE, MESSAGE_FACT, QUESTION_END_FACT, QUESTION_FACT } from "../../src/chats/types.ts";
import { openChats, openStore, type Chats, type NewFact, type Store } from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const object = (chat: string): { readonly type: string; readonly id: string } => ({ type: CHAT_OBJECT_TYPE, id: chat });

function said(chat: string, at: number, role: "person" | "note" = "person"): NewFact {
  return {
    kind: MESSAGE_FACT,
    cause: "test:said",
    object: object(chat),
    payload: messageFactPayload({ id: `${chat}-m${at}`, role, text: `message ${at}`, attachments: [] }),
  };
}

function replied(chat: string, at: number, replyTo: readonly string[]): NewFact {
  return {
    kind: MESSAGE_FACT,
    cause: "test:replied",
    object: object(chat),
    payload: messageFactPayload({ id: `${chat}-m${at}`, role: "agent", text: `reply ${at}`, attachments: [], replyTo }),
  };
}

const asked = (chat: string, id: string, after = ""): NewFact => ({
  kind: QUESTION_FACT,
  cause: "test:asked",
  object: object(chat),
  payload: questionFactPayload({ id, prompt: `may ${id}?` }, {}, after),
});

const answered = (chat: string, id: string): NewFact => ({
  kind: QUESTION_END_FACT,
  cause: "test:answered",
  object: object(chat),
  payload: questionEndFactPayload(id, "answered", { text: "yes" }),
});

/** The store, with every fact it hands out counted. */
function counted(store: Store): { readonly store: Store; readonly read: () => number } {
  let read = 0;
  const own: Store = Object.assign(Object.create(store) as Store, {
    readSync: (options: Parameters<Store["readSync"]>[0]) => {
      const facts = store.readSync(options);
      read += facts.length;
      return facts;
    },
    read: async function* (options: Parameters<Store["read"]>[0]) {
      for await (const fact of store.read(options)) {
        read += 1;
        yield fact;
      }
    },
  });
  return { store: own, read: () => read };
}

async function setup(): Promise<{ store: Store; path: string; chats: Chats; open: (id: string) => void }> {
  const path = join(await tempRoot(), "store.sqlite");
  const store = openStore({ path });
  const chats = openChats({ store, adapters: [new FakeAdapter()] });
  return { store, path, chats, open: (id) => void chats.open({ id, agent: "fake", folder: "/tmp" }) };
}

const questions = async (chats: Chats, chat?: string): Promise<readonly string[]> =>
  [...(await chats.openQuestions(chat))].flatMap(([id, open]) => open.map((question) => `${id}/${question.id}`));

/** A chat with this much history and one more with an open question, and as many other chats with an answered one. */
async function used(history: number): Promise<Awaited<ReturnType<typeof setup>>> {
  const made = await setup();
  made.open("long");
  made.open("waits");
  for (let at = 0; at < history; at += 1) {
    made.open(`old-${at}`);
    made.store.append([asked(`old-${at}`, "q"), answered(`old-${at}`, "q"), said("long", at), asked("long", `q${at}`), answered("long", `q${at}`)]);
  }
  made.store.append([asked("waits", "now")]);
  return made;
}

describe("what is read of the chats grows with what is asked for, not with their history", () => {
  const ASKED: readonly (readonly [string, (chats: Chats) => Promise<unknown>])[] = [
    ["the open questions of every chat", (chats) => chats.openQuestions()],
    ["the open questions of a chat with none", (chats) => chats.openQuestions("long")],
    ["the last thing said of a chat", (chats) => chats.latestMessage("long")],
    ["the newest messages of a chat", async (chats) => expect((await chats.part("long", { limit: 4 }))?.chat.messages).toHaveLength(4)],
    ["a message stored in a chat", (chats) => chats.post("long", { text: "more" })],
    ["a message offered to a reply that does not run", async (chats) => expect(await chats.deliver("long", "more")).toBe(false)],
    ["a message put to wait when no reply runs", async (chats) => expect(await chats.enqueue("long", { text: "more" })).toBeUndefined()],
    ["what waits in a chat", (chats) => chats.waiting("long")],
    ["what was chosen for a chat", (chats) => chats.chosen("long")],
    ["the open questions of a chat, by itself", async (chats) => expect(await chats.pending("long")).toEqual([])],
    ["a question the server asks", (chats) => {
      chats.addServerQuestions({ owns: () => true, answer: () => false, settle: () => undefined });
      return chats.ask("long", { id: "asked-now", prompt: "may it?" });
    }],
  ];

  test.each(ASKED)("%s", async (_name, ask) => {
    const reads = async (history: number): Promise<number> => {
      const made = await used(history);
      const count = counted(made.store);
      const chats = openChats({ store: made.store, adapters: [] });
      made.store.append([asked("waits", "again")]);
      const reader = openChats({ store: count.store, adapters: [] });
      await reader.openQuestions();
      const before = count.read();
      made.store.append([said("waits", 1)]);
      await ask(reader);
      const read = count.read() - before;
      expect(await questions(chats)).toEqual(await questions(reader));
      made.store.close();
      return read;
    };
    const few = await reads(10);
    // Ten times the history: not one fact more.
    expect(await reads(100)).toBe(few);
  });
});

describe("a chat read in parts", () => {
  test("each part has its own messages and questions, says whether older ones were left out, and the parts are the chat", async () => {
    const { store, chats, open } = await setup();
    open("one");
    // A question asked among the first messages and answered after the last; one still open; one that waits.
    store.append([said("one", 0), asked("one", "early", "one-m0"), said("one", 1), replied("one", 2, ["one-m1"]), said("one", 3), asked("one", "late", "one-m3"), answered("one", "late")]);
    store.append([said("one", 4), answered("one", "early"), asked("one", "open")]);
    const whole = await chats.get("one");
    const read = async (ask: { limit?: number; before?: string }) => {
      const part = await chats.part("one", ask);
      return {
        messages: part?.chat.messages.map((message) => message.id),
        answered: part?.chat.answered.map((question) => [question.id, question.after]),
        pending: part?.chat.pending.map((question) => question.id),
        earlier: part?.earlier,
      };
    };
    expect(await read({ limit: 2 })).toEqual({ messages: ["one-m3", "one-m4"], answered: [["late", "one-m3"]], pending: ["open"], earlier: true });
    expect(await read({ limit: 2, before: "one-m3" })).toEqual({ messages: ["one-m1", "one-m2"], answered: [], pending: ["open"], earlier: true });
    expect(await read({ limit: 2, before: "one-m1" })).toEqual({ messages: ["one-m0"], answered: [["early", "one-m0"]], pending: ["open"], earlier: false });
    expect(await read({ before: "one-m3" })).toMatchObject({ messages: ["one-m0", "one-m1", "one-m2"], earlier: false });
    expect(await read({ limit: 50 })).toMatchObject({ messages: whole?.messages.map((message) => message.id), earlier: false });
    expect((await chats.part("one", {}))?.chat).toEqual(whole);
    await expect(chats.part("one", { before: "nobody" })).rejects.toThrow("has no message");
    expect(await chats.part("none", { limit: 1 })).toBeUndefined();
    store.close();
  });
});

describe("the answer is the store's", () => {
  test("after a restart the same open questions come from the store alone", async () => {
    const { store, path, chats, open } = await setup();
    open("one");
    open("two");
    store.append([asked("one", "a"), asked("two", "b"), asked("two", "c"), answered("two", "b")]);
    expect(await questions(chats)).toEqual(["one/a", "two/c"]);
    const again = openStore({ path });
    // A start ends what was open: its sessions are gone. Both say so.
    const restarted = openChats({ store: again, adapters: [] });
    expect(await questions(restarted)).toEqual([]);
    expect(await questions(chats)).toEqual([]);
    again.append([asked("one", "d")]);
    expect(await questions(chats)).toEqual(await questions(restarted));
    again.close();
    store.close();
  });

  test("a write that fails changes nothing", async () => {
    const { store, chats, open } = await setup();
    open("one");
    store.append([asked("one", "a")]);
    expect(await questions(chats)).toEqual(["one/a"]);
    expect(() => store.append([answered("one", "a"), asked("one", "b")], { expectedSeq: 0 })).toThrow();
    expect(await questions(chats)).toEqual(["one/a"]);
    store.close();
  });

  test("a removed chat has no open question, and one of its id made again has only its own", async () => {
    const { store, chats, open } = await setup();
    open("one");
    store.append([asked("one", "a")]);
    expect(await questions(chats)).toEqual(["one/a"]);
    store.purge([object("one")], "test:purge");
    expect(await questions(chats)).toEqual([]);
    expect(await questions(chats, "one")).toEqual([]);
    expect(await chats.latestMessage("one")).toBeUndefined();
    open("one");
    expect(await questions(chats)).toEqual([]);
    store.append([asked("one", "b")]);
    expect(await questions(chats)).toEqual(["one/b"]);
    store.close();
  });

  test("a question stored by a process that is then killed is there", async () => {
    const { store, path, chats, open } = await setup();
    open("one");
    expect(await questions(chats)).toEqual([]);
    const index = join(import.meta.dir, "../../src/index.ts");
    const script = [
      `import { openStore } from ${JSON.stringify(index)};`,
      `const store = openStore({ path: ${JSON.stringify(path)} });`,
      `store.append(${JSON.stringify([asked("one", "child")])});`,
      `process.stdout.write("stored\\n");`,
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const child = Bun.spawn({ cmd: [process.execPath, "-e", script], stdout: "pipe", stderr: "inherit" });
    try {
      const reader = child.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("stored");
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
    expect(await questions(chats)).toEqual(["one/child"]);
    store.close();
  });

  test("a question stored before it said what it came after still sits after the message before it", async () => {
    const { store, chats, open } = await setup();
    open("one");
    const payload = questionFactPayload({ id: "old", prompt: "may it?" }, {});
    store.append([said("one", 1), { kind: QUESTION_FACT, cause: "test:old", object: object("one"), payload }]);
    expect((await chats.openQuestions("one")).get("one")?.[0]?.after).toBe("one-m1");
    store.close();
  });

  test("a reply about to start counts as running, however many notes follow the message it is for", async () => {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    const adapter = new FakeAdapter();
    const chats = openChats({ store, adapters: [adapter] });
    chats.open({ id: "one", agent: "fake", folder: "/tmp" });
    await chats.post("one", { text: "go" });
    store.append(Array.from({ length: 20 }, (_, at) => said("one", at, "note")));
    const run = chats.run("one");
    expect(await chats.running("one")).toBe(true);
    while (adapter.lastSession === undefined) await new Promise((resolve) => setImmediate(resolve));
    adapter.lastSession.end();
    await run;
    expect(await chats.running("one")).toBe(false);
    store.close();
  });

  test("what is unanswered, read from the end, is what reading the whole chat gives", async () => {
    const { store, chats, open } = await setup();
    // A made history: rounds that answer all that waits, messages that come while one is written, and notes.
    let seed = 1;
    const chance = (of: number): number => (seed = (seed * 48_271) % 2_147_483_647) % of;
    for (let history = 0; history < 40; history += 1) {
      const chat = `c${history}`;
      open(chat);
      let waiting: string[] = [];
      let next = 0;
      const person = (): void => {
        waiting.push(`${chat}-m${next}`);
        store.append([said(chat, next++)]);
      };
      for (let step = chance(12); step > 0; step -= 1) {
        const what = chance(4);
        if (what === 0) person();
        else if (what === 1) store.append(Array.from({ length: 1 + chance(12) }, () => said(chat, next++, "note")));
        else if (waiting.length > 0) {
          const taken = waiting;
          waiting = [];
          for (let late = chance(3) * chance(6); late > 0; late -= 1) person();
          store.append([replied(chat, next++, taken)]);
        }
      }
      expect((await chats.unanswered(chat)).map((message) => message.id)).toEqual(waiting);
      expect(await chats.unanswered(chat)).toEqual(unansweredMessages((await chats.get(chat))?.messages ?? []));
    }
    store.close();
  });

  test("the last thing said of a chat is the newest message that is not a note, however many notes follow", async () => {
    const { store, chats, open } = await setup();
    open("one");
    expect(await chats.latestMessage("one")).toBeUndefined();
    for (const notes of [0, 1, 8, 9, 40]) {
      store.append([said("one", notes * 100), ...Array.from({ length: notes }, (_, at) => said("one", notes * 100 + at + 1, "note"))]);
      const whole = (await chats.get("one"))?.messages.findLast((message) => message.role !== "note");
      expect(await chats.latestMessage("one")).toEqual(whole);
    }
    store.close();
  });
});
