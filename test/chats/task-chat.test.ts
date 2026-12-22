/** What a task's runner asks of its chat. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentLimiter,
  AgentSessions,
  FakeAdapter,
  openChats,
  openStore,
} from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

async function chat() {
  const root = await tempRoot();
  const adapter = new AwaitedAdapter("fake");
  const limiter = new AgentLimiter();
  const chats = openChats({
    store: openStore({ path: join(root, "store.sqlite") }),
    adapters: [adapter],
    sessions: new AgentSessions({ limiter }),
    taskChat: () => true,
  });
  chats.open({ id: "t", agent: "fake", folder: root });
  return { root, adapter, limiter, chats };
}

describe("a task's chat", () => {
  test("a message for a round that waits for a free agent is not waited with", async () => {
    const { adapter, limiter, chats } = await chat();
    const taken = limiter.tryAcquire("fake");
    await chats.post("t", { text: "do it" });
    const waited = Promise.withResolvers<void>();
    const acquire = limiter.acquire.bind(limiter);
    limiter.acquire = (agent, options) => {
      const place = acquire(agent, options);
      waited.resolve();
      return place;
    };
    const round = chats.run("t");
    await waited.promise;
    expect(limiter.waiting("fake")).toBe(1);
    expect(await chats.deliver("t", "hurry")).toBe(false);
    await chats.stop("t");
    await round;
    expect(adapter.sessions).toHaveLength(0);
    expect((await chats.messages("t")).at(-1)?.failureReason).toBe("cancelled");
    taken?.release();
  });

  test("a stop right after run keeps the session from starting", async () => {
    const { adapter, chats } = await chat();
    await chats.post("t", { text: "do it" });
    const round = chats.run("t");
    await chats.stop("t");
    await round;
    expect(adapter.sessions).toHaveLength(0);
  });

  test("a note is never answered, and a new session is not resumed", async () => {
    const { adapter, chats } = await chat();
    const sent = chats.sendMessage("t", { text: "one" });
    const first = await adapter.session();
    first.end("done");
    await sent;
    chats.note("t", "Merged into main.");
    await chats.run("t");
    expect(adapter.sessions).toHaveLength(1);
    const again = chats.sendMessage("t", { text: "two", newSession: true });
    const second = await adapter.session();
    second.end("done");
    await again;
    expect(adapter.resumes).toHaveLength(0);
  });

  test("another agent does not get the earlier agent's session", async () => {
    const { root, chats } = await chat();
    const other = new FakeAdapter("other");
    const store = openStore({ path: join(root, "other.sqlite") });
    const both = openChats({ store, adapters: [new FakeAdapter("fake"), other] });
    both.open({ id: "u", agent: "fake", folder: root });
    both.configure("u", { agent: "other", folder: root });
    expect((await both.get("u"))?.agent).toBe("other");
    expect((await chats.get("t"))?.agent).toBe("fake");
  });
});
