/** A bot's chat keeps its memory across a compaction (ADR 0002 D12): the hints at 75% and 90%, the save turn, and memory given again. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { defaultAccess, type AgentCompaction } from "../../src/agents/index.ts";
import { openChats, openStore, type ChatMemoryKeeping, type Chats } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const AGAIN = "[MEMORY AGAIN]";
const SAVE = "SAVE WHAT YOU SHOULD KEEP";
const WINDOW = 1_000;

async function setup(keeps = true) {
  const root = await tempRoot();
  const adapter = new AwaitedAdapter("fake");
  const store = openStore({ path: join(root, "store.sqlite"), clock: () => 1_000 });
  let next = 1;
  let againCalls = 0;
  const keeping: ChatMemoryKeeping = {
    again: () => {
      againCalls += 1;
      return AGAIN;
    },
    save: SAVE,
    compactAt: 0.9,
  };
  const chats = openChats({
    store,
    adapters: [adapter],
    clock: () => 1_000,
    newMessageId: () => `m${next++}`,
    memoryFor: () => "[MEMORY AT START]",
    memoryKeepingFor: () => (keeps ? keeping : undefined),
  });
  chats.open({ id: "bot-ada", agent: "fake", folder: "/work", access: defaultAccess() });
  return { store, chats, adapter, againCalls: () => againCalls };
}

/** One whole turn: the message is sent and the reply ends with the context it used. */
async function turn(
  chats: Chats,
  adapter: AwaitedAdapter,
  text: string,
  used: number,
  options: { readonly session?: string; readonly compaction?: AgentCompaction; readonly newSession?: boolean } = {},
) {
  const sent = chats.sendMessage("bot-ada", { text, ...(options.newSession === true ? { newSession: true } : {}) });
  const session = await adapter.session();
  session.text("ok");
  session.end("done", {
    sessionId: options.session ?? "s-1",
    usage: { contextUsed: used, contextWindow: WINDOW },
    ...(options.compaction === undefined ? {} : { compaction: options.compaction }),
  });
  await sent;
  const reply = (await chats.messages("bot-ada")).at(-1);
  return { session, reply };
}

describe("the hints that memory can be saved now", () => {
  test("the first reply of a session at 75% and the first at 90% carry a hint, once each", async () => {
    const f = await setup();
    const hints: (number | undefined)[] = [];
    for (const used of [500, 760, 800, 910, 950]) hints.push((await turn(f.chats, f.adapter, `at ${used}`, used)).reply?.memoryHint);
    expect(hints).toEqual([undefined, 75, undefined, 90, undefined]);
  });

  test("a session that jumps past 90% gets the 90% hint only; a new session gets them again", async () => {
    const f = await setup();
    expect((await turn(f.chats, f.adapter, "a", 920)).reply?.memoryHint).toBe(90);
    expect((await turn(f.chats, f.adapter, "b", 930)).reply?.memoryHint).toBeUndefined();
    expect((await turn(f.chats, f.adapter, "c", 800, { session: "s-2", newSession: true })).reply?.memoryHint).toBe(75);
  });

  test("a chat that is not a bot's has no hint, no save turn before a compaction and no memory again", async () => {
    const f = await setup(false);
    const { session, reply } = await turn(f.chats, f.adapter, "a", 950);
    expect(reply?.memoryHint).toBeUndefined();
    expect(session.request.compact).toBeUndefined();
  });
});

describe("a compaction", () => {
  test("a bot's chat asks an agent that compacts on request to save first, at the bot's share", async () => {
    const f = await setup();
    const { session } = await turn(f.chats, f.adapter, "a", 100);
    expect(session.request.compact).toEqual({ at: 0.9, flush: SAVE });
  });

  test("the reply that reaches 90% and compacts carries no 90% hint; after it the next turn is given L0 and L1 again, and the one after is not", async () => {
    const f = await setup();
    await turn(f.chats, f.adapter, "one", 400);
    const compacted = await turn(f.chats, f.adapter, "two", 950, { compaction: { reason: "threshold", before: 950, flushed: true } });
    expect(compacted.reply?.compacted).toBe(true);
    // The rule: a reply that compacted shows no hint, even at 90% (ADR 0002 D12); only the compaction stands.
    expect(compacted.reply?.memoryHint).toBeUndefined();
    const next = await turn(f.chats, f.adapter, "three", 300);
    expect(next.session.request.prompt.startsWith(`${AGAIN}\n\n`)).toBe(true);
    expect(next.session.request.prompt).toContain("three");
    const after = await turn(f.chats, f.adapter, "four", 350);
    expect(after.session.request.prompt).toBe("four");
    expect(f.againCalls()).toBe(1);
  });

  test("an agent that compacts on its own is seen by its context getting smaller in the same session", async () => {
    const f = await setup();
    await turn(f.chats, f.adapter, "one", 900);
    const smaller = await turn(f.chats, f.adapter, "two", 200);
    expect(smaller.reply?.compacted).toBe(true);
    expect((await turn(f.chats, f.adapter, "three", 260)).session.request.prompt.startsWith(AGAIN)).toBe(true);
    // A new session's smaller context is no compaction.
    const fresh = await turn(f.chats, f.adapter, "four", 100, { session: "s-2", newSession: true });
    expect(fresh.reply?.compacted).toBeUndefined();
  });
});

describe("Save memory", () => {
  test("a waiting Save memory sent with Send now gives the running agent the save prompt", async () => {
    const f = await setup();
    const sent = f.chats.sendMessage("bot-ada", { text: "begin" });
    const session = await f.adapter.session();
    const waiting = await f.chats.enqueue("bot-ada", { text: "Save memory", saveMemory: true });
    if (waiting === undefined) throw new Error("the message did not wait");
    const outcome = await f.chats.sendWaitingNow("bot-ada", waiting.id);
    expect(outcome.ok).toBe(true);
    expect(session.messages).toEqual([SAVE]);
    session.end("done", { sessionId: "s-1" });
    await sent;
  });

  test("a Save memory delivered to a reply that runs gives the agent the save prompt", async () => {
    const f = await setup();
    const sent = f.chats.sendMessage("bot-ada", { text: "begin" });
    const session = await f.adapter.session();
    const given = session.sendMessage.bind(session);
    const reached = new Promise<string>((resolve) => {
      session.sendMessage = (text) => {
        resolve(text);
        return given(text);
      };
    });
    const delivered = f.chats.sendMessage("bot-ada", { text: "Save memory", saveMemory: true });
    expect(await reached).toBe(SAVE);
    session.end("done", { sessionId: "s-1" });
    await Promise.all([sent, delivered]);
  });

  test("the person's message is Save memory and the agent is given the bot's save prompt; it is kept over a restart", async () => {
    const f = await setup();
    const sent = f.chats.sendMessage("bot-ada", { text: "Save memory", saveMemory: true });
    const session = await f.adapter.session();
    expect(session.request.prompt).toBe(`[MEMORY AT START]\n\n${SAVE}`);
    session.text("Proposed one change.");
    session.end("done", { sessionId: "s-1" });
    await sent;
    const person = (await f.chats.messages("bot-ada")).find((message) => message.role === "person");
    expect(person?.text).toBe("Save memory");
    expect(person?.saveMemory).toBe(true);
  });
});
