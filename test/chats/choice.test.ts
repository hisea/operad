import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { defaultAccess, withAccessLevel } from "../../src/agents/index.ts";
import { openChats, openStore, type Chats } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PLAN = withAccessLevel({ ...defaultAccess() }, "plan");
const EDITS = withAccessLevel({ ...defaultAccess() }, "edits");

async function setup(options: { readonly memory?: string } = {}) {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const adapter = new AwaitedAdapter("fake");
  const open = () => {
    const store = openStore({ path, clock: () => 1_000 });
    let next = 1;
    const chats = openChats({
      store,
      adapters: [adapter],
      clock: () => 1_000,
      newMessageId: () => `m${next++}-${store.lastSeq()}`,
      settingsFor: () => ({ effort: "low" }),
      ...(options.memory === undefined ? {} : { memoryFor: () => options.memory }),
    });
    return { store, chats };
  };
  const first = open();
  first.chats.open({ id: "c1", agent: "fake", model: "small", folder: "/work", access: PLAN });
  return { ...first, adapter, open };
}

/** One whole turn: the message is sent and the reply ends. */
async function turn(chats: Chats, adapter: AwaitedAdapter, text: string) {
  const sent = chats.sendMessage("c1", { text });
  const session = await adapter.session();
  session.text("ok");
  session.end("done", { sessionId: "s-1" });
  await sent;
  return session;
}

describe("what a person chose for one chat", () => {
  test("a chat runs with its own values until one is chosen, and the chosen ones hold from the next turn", async () => {
    const f = await setup();
    try {
      const before = await turn(f.chats, f.adapter, "one");
      expect(before.request).toMatchObject({ model: "small", effort: "low", access: { level: "plan", readOnly: true } });
      expect(await f.chats.chosen("c1")).toEqual({});

      expect(f.chats.choose("c1", { model: "large", effort: "high", access: "full" })).toEqual({
        model: "large",
        effort: "high",
        access: "full",
      });
      const after = await turn(f.chats, f.adapter, "two");
      expect(after.request).toMatchObject({ model: "large", effort: "high", access: { level: "full" } });
      // The plan level's read-only is not kept at another level.
      expect(after.request.access.readOnly).toBeUndefined();
    } finally {
      f.store.close();
    }
  });

  test("a value is put back to the default by null, and one not named stays", async () => {
    const f = await setup();
    try {
      f.chats.choose("c1", { model: "large", effort: "high", access: "edits" });
      expect(f.chats.choose("c1", { effort: null })).toEqual({ model: "large", access: "edits" });
      expect(f.chats.choose("c1", { model: null, access: null })).toEqual({});
      const session = await turn(f.chats, f.adapter, "one");
      expect(session.request).toMatchObject({ model: "small", effort: "low", access: { level: "plan" } });
    } finally {
      f.store.close();
    }
  });

  test("a chosen agent is kept over a restart and over a change of the chat's own settings, with what was chosen for it", async () => {
    const f = await setup();
    const other = new AwaitedAdapter("claude");
    f.chats.setAdapters([f.adapter, other]);
    f.chats.choose("c1", { model: "large", effort: "high", access: "full" });
    // Another agent: what was chosen for the earlier one is dropped.
    expect(f.chats.choose("c1", { agent: "claude" })).toEqual({ agent: "claude" });
    expect(f.chats.choose("c1", { model: "haiku" })).toEqual({ agent: "claude", model: "haiku" });
    f.store.close();
    const again = f.open();
    try {
      again.chats.setAdapters([f.adapter, other]);
      again.chats.configure("c1", { agent: "fake", model: "newer", folder: "/work", access: EDITS });
      expect(await again.chats.chosen("c1")).toEqual({ agent: "claude", model: "haiku" });
      const session = await turn(again.chats, other, "one");
      expect(session.request).toMatchObject({ model: "haiku", access: { level: "edits" } });
      expect(session.request.effort).toBeUndefined();
    } finally {
      again.store.close();
    }
  });

  test("an agent the server does not run is not chosen", async () => {
    const f = await setup();
    try {
      expect(() => f.chats.choose("c1", { agent: "nobody" })).toThrow('there is no agent "nobody"');
      expect(await f.chats.chosen("c1")).toEqual({});
    } finally {
      f.store.close();
    }
  });

  test("the choice is kept over a restart and over a change to the chat's own settings", async () => {
    const f = await setup();
    f.chats.choose("c1", { model: "large", access: "full" });
    // The owner's settings are brought in line with the chat: the default access changes.
    f.chats.configure("c1", { agent: "fake", model: "medium", folder: "/work", access: EDITS });
    f.store.close();
    const again = f.open();
    try {
      expect(await again.chats.chosen("c1")).toEqual({ model: "large", access: "full" });
      const session = await turn(again.chats, f.adapter, "one");
      expect(session.request).toMatchObject({ model: "large", effort: "low", access: { level: "full" } });
      // The default, put back, is the one the settings now give.
      again.chats.choose("c1", { model: null, access: null });
      const last = await turn(again.chats, f.adapter, "two");
      expect(last.request).toMatchObject({ model: "medium", access: { level: "edits" } });
    } finally {
      again.store.close();
    }
  });

  test("a reply that runs keeps what it started with", async () => {
    const f = await setup();
    try {
      const sent = f.chats.sendMessage("c1", { text: "one" });
      const session = await f.adapter.session();
      f.chats.choose("c1", { model: "large", access: "full" });
      session.text("ok");
      session.end("done", { sessionId: "s-1" });
      await sent;
      expect(session.request).toMatchObject({ model: "small", access: { level: "plan" } });
      const next = await turn(f.chats, f.adapter, "two");
      expect(next.request).toMatchObject({ model: "large", access: { level: "full" } });
    } finally {
      f.store.close();
    }
  });

  test("another agent does not take the values chosen for the first", async () => {
    const f = await setup();
    try {
      f.chats.choose("c1", { model: "large", effort: "high", access: "full" });
      const other = new AwaitedAdapter("other");
      f.chats.setAdapters([f.adapter, other]);
      f.chats.configure("c1", { agent: "other", folder: "/work", access: PLAN });
      expect(await f.chats.chosen("c1")).toEqual({});
    } finally {
      f.store.close();
    }
  });
});

describe("a new session on the next message", () => {
  test("the next message starts a new session, once, and the old messages stay", async () => {
    const f = await setup({ memory: "MEMORY SNAPSHOT" });
    try {
      const first = await turn(f.chats, f.adapter, "one");
      expect(first.request.prompt).toContain("MEMORY SNAPSHOT");
      // The agent named a session, so the next message would resume it.
      const resumed = await turn(f.chats, f.adapter, "two");
      expect(f.adapter.resumes).toHaveLength(1);
      expect(resumed.request.prompt).not.toContain("MEMORY SNAPSHOT");

      f.chats.startNewSession("c1");
      expect((await f.chats.get("c1"))?.fresh).toBe(true);
      // Asking twice is one request.
      f.chats.startNewSession("c1");
      const fresh = await turn(f.chats, f.adapter, "three");
      expect(f.adapter.starts).toHaveLength(2);
      expect(fresh.request.prompt).toContain("MEMORY SNAPSHOT");
      expect((await f.chats.get("c1"))?.fresh).toBeUndefined();

      const after = await turn(f.chats, f.adapter, "four");
      expect(f.adapter.resumes).toHaveLength(2);
      expect(after.request.prompt).not.toContain("MEMORY SNAPSHOT");
      const texts = (await f.chats.messages("c1")).filter((m) => m.role === "person").map((m) => m.text);
      expect(texts).toEqual(["one", "two", "three", "four"]);
    } finally {
      f.store.close();
    }
  });

  test("the request is kept over a restart, and a message that waits carries it", async () => {
    const f = await setup();
    await turn(f.chats, f.adapter, "one");
    f.chats.startNewSession("c1");
    f.store.close();
    const again = f.open();
    try {
      expect((await again.chats.get("c1"))?.fresh).toBe(true);
      const sent = again.chats.sendMessage("c1", { text: "two" });
      const session = await f.adapter.session();
      expect(f.adapter.starts).toHaveLength(2);
      // Asked while a reply runs: the message that waits is the next one.
      again.chats.startNewSession("c1");
      const held = await again.chats.enqueue("c1", { text: "three" });
      expect(held?.newSession).toBe(true);
      session.text("ok");
      session.end("done", { sessionId: "s-2" });
      await sent;
      const third = await f.adapter.session();
      expect(f.adapter.starts).toHaveLength(3);
      third.text("ok");
      third.end("done", { sessionId: "s-3" });
      await again.chats.run("c1");
      expect((await again.chats.messages("c1")).at(-1)?.role).toBe("agent");
    } finally {
      again.store.close();
    }
  });
});

describe("another agent chosen in a chat stored before sessions' starts were recorded", () => {
  /** The chat as an older server stored it: no record of its session's start, and the id where `keptIn` says. */
  function asOlder(store: Awaited<ReturnType<typeof setup>>["store"], keptIn: "meta" | "messages"): void {
    const held = store.get("chat", "c1");
    if (held === undefined) throw new Error("no chat");
    const { session: _session, sessionId, ...data } = held.data;
    store.put("chat", "c1", keptIn === "meta" && sessionId !== undefined ? { ...data, sessionId } : data, "test:older");
  }

  for (const keptIn of ["meta", "messages"] as const) {
    test(`with the session's id in the ${keptIn}: the old session is not resumed, the line stands there and the newest messages are given`, async () => {
      const f = await setup();
      const other = new AwaitedAdapter("claude");
      f.chats.setAdapters([f.adapter, other]);
      try {
        await turn(f.chats, f.adapter, "my cat is Momo");
        asOlder(f.store, keptIn);
        f.chats.choose("c1", { agent: "claude" });
        const session = await turn(f.chats, other, "what is my cat called?");
        expect(other.resumes).toHaveLength(0);
        expect(session.request.prompt).toContain("my cat is Momo");
        const marked = (await f.chats.messages("c1")).filter((message) => message.newAgent === true);
        expect(marked.map((message) => message.text)).toEqual(["what is my cat called?"]);
      } finally {
        f.store.close();
      }
    });
  }

  test("a chat that never had a session gets no record and no line", async () => {
    const f = await setup();
    const other = new AwaitedAdapter("claude");
    f.chats.setAdapters([f.adapter, other]);
    try {
      f.chats.choose("c1", { agent: "claude" });
      expect(f.store.get("chat", "c1")?.data["session"]).toBeUndefined();
      await turn(f.chats, other, "one");
      expect((await f.chats.messages("c1")).filter((message) => message.newAgent === true)).toEqual([]);
    } finally {
      f.store.close();
    }
  });
});
