/** What a task's runner asks of its chat. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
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
  const chats = openChats({
    store: openStore({ path: join(root, "store.sqlite") }),
    adapters: [adapter],
    sessions: new AgentSessions(),
  });
  chats.open({ id: "t", agent: "fake", folder: root });
  return { root, adapter, chats };
}

describe("a task's chat", () => {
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
