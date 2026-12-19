import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ChatReplyFailedError,
  chatContext,
  contextOfUsage,
  openChats,
  openStore,
  type ChatMessage,
  type Chats,
  type Store,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

interface Fixture {
  readonly chats: Chats;
  readonly store: Store;
  readonly adapter: AwaitedAdapter;
  readonly path: string;
  readonly root: string;
}

function open(root: string, path: string, adapter: AwaitedAdapter): { chats: Chats; store: Store } {
  const store = openStore({ path, clock: () => 1_000 });
  let chatSeq = 1;
  let messageSeq = 1;
  const chats = openChats({
    store,
    adapters: [adapter],
    attachmentsDir: join(root, "attachments"),
    clock: () => 1_000,
    newId: () => `c${chatSeq++}`,
    newMessageId: () => `m${messageSeq++}`,
  });
  return { chats, store };
}

async function setup(): Promise<Fixture> {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const adapter = new AwaitedAdapter("fake");
  return { ...open(root, path, adapter), adapter, path, root };
}

/** Sends one message and ends the session's turn with what `finish` does. */
async function round(
  f: Fixture,
  chat: string,
  text: string,
  finish: (session: Awaited<ReturnType<AwaitedAdapter["session"]>>) => void,
  options: { readonly newSession?: boolean } = {},
): Promise<void> {
  const sending = f.chats.sendMessage(chat, { text, ...(options.newSession === true ? { newSession: true } : {}) });
  const session = await f.adapter.session();
  session.text("reply");
  finish(session);
  await sending.catch((error: unknown) => {
    // A failed or stopped reply settles its message with this error; the reply is stored all the same.
    if (!(error instanceof ChatReplyFailedError)) throw error;
  });
}

function agentReplies(messages: readonly ChatMessage[]): readonly ChatMessage[] {
  return messages.filter((message) => message.role === "agent");
}

describe("the context a reply leaves", () => {
  test("only a pair with both numbers known and a window above zero counts, and the later report wins", () => {
    expect(contextOfUsage({ contextUsed: 10, contextWindow: 100 })).toEqual({ used: 10, window: 100 });
    expect(contextOfUsage({ contextUsed: 10 })).toBeUndefined();
    expect(contextOfUsage({ contextWindow: 100 })).toBeUndefined();
    expect(contextOfUsage({ contextUsed: 0, contextWindow: 0 })).toBeUndefined();
    expect(contextOfUsage({ contextUsed: -1, contextWindow: 100 })).toBeUndefined();
    expect(contextOfUsage(undefined, undefined)).toBeUndefined();
    expect(contextOfUsage({ contextUsed: 10, contextWindow: 100 }, { contextUsed: 20 })).toEqual({
      used: 20,
      window: 100,
    });
    expect(contextOfUsage({ contextUsed: 0, contextWindow: 100 })).toEqual({ used: 0, window: 100 });
  });

  test("a chat shows the context of its latest agent reply and nothing older", () => {
    const reply = (id: string, context?: { used: number; window: number }): ChatMessage => ({
      id,
      role: "agent",
      text: "x",
      attachments: [],
      ...(context === undefined ? {} : { context }),
      time: 1,
      seq: 1,
    });
    const person: ChatMessage = { id: "p", role: "person", text: "x", attachments: [], time: 1, seq: 1 };
    expect(chatContext([])).toBeUndefined();
    expect(chatContext([reply("a", { used: 1, window: 2 }), person])).toEqual({ used: 1, window: 2 });
    expect(chatContext([reply("a", { used: 1, window: 2 }), person, reply("b", { used: 5, window: 9 })])).toEqual({
      used: 5,
      window: 9,
    });
    // A later session's reply without numbers does not borrow the earlier one's.
    expect(chatContext([reply("a", { used: 1, window: 2 }), person, reply("b")])).toBeUndefined();
  });

  test("a reply stores the numbers its agent ended with, and they survive a restart", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work", access: { level: "edits" } });
      await round(f, chat.id, "hi", (session) =>
        session.end("done", { usage: { contextUsed: 40_000, contextWindow: 200_000 } }),
      );
      const stored = await f.chats.get(chat.id);
      expect(agentReplies(stored?.messages ?? []).at(-1)?.context).toEqual({ used: 40_000, window: 200_000 });
      expect(chatContext(stored?.messages ?? [])).toEqual({ used: 40_000, window: 200_000 });
      f.store.close();

      const again = open(f.root, f.path, new AwaitedAdapter("fake"));
      try {
        const reread = await again.chats.get(chat.id);
        expect(chatContext(reread?.messages ?? [])).toEqual({ used: 40_000, window: 200_000 });
      } finally {
        again.store.close();
      }
    } finally {
      f.store.close();
    }
  });

  test("the last step's numbers fill in what a run that ended without them did not say", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work", access: { level: "edits" } });
      await round(f, chat.id, "hi", (session) => {
        session.emit({ type: "usage", usage: { contextUsed: 7, contextWindow: 70 } });
        session.emit({ type: "usage", usage: { contextUsed: 9, contextWindow: 70 } });
        session.end("cancelled", { usage: { inputTokens: 3 } });
      });
      expect(chatContext((await f.chats.get(chat.id))?.messages ?? [])).toEqual({ used: 9, window: 70 });
    } finally {
      f.store.close();
    }
  });

  test("an agent that reports only the used number, or none, leaves the chat without a context", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work", access: { level: "edits" } });
      await round(f, chat.id, "one", (session) => session.end("done", { usage: { contextUsed: 12 } }));
      expect(chatContext((await f.chats.get(chat.id))?.messages ?? [])).toBeUndefined();
      await round(f, chat.id, "two", (session) => session.end("done"));
      expect(chatContext((await f.chats.get(chat.id))?.messages ?? [])).toBeUndefined();
    } finally {
      f.store.close();
    }
  });

  test("a new session starts from its own numbers: its reply without any shows none", async () => {
    const f = await setup();
    try {
      const chat = f.chats.open({ agent: "fake", folder: "/work", access: { level: "edits" } });
      await round(f, chat.id, "one", (session) =>
        session.end("done", { sessionId: "s1", usage: { contextUsed: 90, contextWindow: 100 } }),
      );
      await round(
        f,
        chat.id,
        "fresh",
        (session) => session.end("done", { sessionId: "s2", usage: { contextUsed: 3, contextWindow: 100 } }),
        { newSession: true },
      );
      expect(chatContext((await f.chats.get(chat.id))?.messages ?? [])).toEqual({ used: 3, window: 100 });
      await round(f, chat.id, "again", (session) => session.end("done", { sessionId: "s3" }), { newSession: true });
      expect(chatContext((await f.chats.get(chat.id))?.messages ?? [])).toBeUndefined();
    } finally {
      f.store.close();
    }
  });
});
