/** Which session a chat goes on with when its work moves between this machine and a worker node. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { nodeSessionId, openChats, openStore, type AgentNode } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const NODE: AgentNode = {
  name: "linux",
  run: () => {
    throw new Error("the fake adapter runs nothing on a node");
  },
};

async function world() {
  const root = await tempRoot();
  const store = openStore({ path: join(root, "store.sqlite") });
  const adapter = new AwaitedAdapter("fake");
  let node: AgentNode | undefined;
  const chats = openChats({ store, adapters: [adapter], nodeFor: () => node });
  chats.open({ id: "t", agent: "fake", folder: root, access: {} });
  /** One round, whose session ends as `sessionId`; gives the session it went on with. */
  const round = async (sessionId: string, input: { readonly newSession?: true } = {}): Promise<string | undefined> => {
    await chats.post("t", { text: "go", ...input }, { sender: { type: "server" } });
    const running = chats.run("t");
    const session = await adapter.session();
    session.end("done", { sessionId });
    await running;
    expect(session.request.node?.name).toBe(node?.name);
    return "sessionId" in session.request ? session.request.sessionId : undefined;
  };
  return {
    round,
    on: (next: AgentNode | undefined): void => {
      node = next;
    },
  };
}

describe("a chat whose work moves to a worker node", () => {
  test("goes on in a session only on the machine it is on", async () => {
    const w = await world();
    const there = nodeSessionId("linux", "/there/s.jsonl");
    expect(await w.round("/here/s.jsonl")).toBeUndefined();
    expect(await w.round("/here/s.jsonl")).toBe("/here/s.jsonl");
    w.on(NODE);
    expect(await w.round(there)).toBeUndefined();
    expect(await w.round(there)).toBe(there);
    w.on(undefined);
    expect(await w.round("/here/t.jsonl")).toBeUndefined();
  });

  test("starts a new session when the server's own message asks for one", async () => {
    const w = await world();
    expect(await w.round("one")).toBeUndefined();
    expect(await w.round("two", { newSession: true })).toBeUndefined();
    expect(await w.round("two")).toBe("two");
  });
});
