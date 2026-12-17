import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MESSAGE_FACT,
  createSessionToken,
  startMcpServer,
} from "../../src/index.ts";
import { makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { fixture, ok, open, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

interface ChatEntry {
  readonly from: string;
  readonly text: string;
  readonly session_id?: string;
}

async function runningWorld() {
  const root = await tempRoot();
  makeProject(join(root, "p"), { checks: ["true"], openerMayAccept: true });
  const w = openWorld({ root });
  const server = startMcpServer({
    store: w.store,
    chats: w.runner.chats,
    projects: w.runner.served,
  });
  const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
  const client = { server, token } as unknown as Fixture;
  return { w, client, token, server };
}

describe("who sent a task's chat messages", () => {
  test("open_task's first message reads from the opener, without the server's line", async () => {
    const { w, client, server } = await runningWorld();
    try {
      const opened = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
      const task = String(opened.task);
      const session = await w.adapter.session();
      expect(session.request.prompt).toContain("do one");
      expect(session.request.prompt).toContain("Work in this folder");
      const read = await ok(client, "read_task", { task });
      const chat = read.chat as ChatEntry[];
      expect(chat).toEqual([{ from: "opener", text: "do one" }]);
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("reply_to_task by the opener reads from the opener", async () => {
    const { w, client, server } = await runningWorld();
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      const session = await w.adapter.session();
      expect(await ok(client, "reply_to_task", { task, text: "from the opener" })).toMatchObject({
        delivery: "running session",
      });
      expect(session.messages).toEqual(["from the opener"]);
      const read = await ok(client, "read_task", { task });
      const chat = read.chat as ChatEntry[];
      expect(chat).toContainEqual({ from: "opener", text: "from the opener" });
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("reply_to_task by another session reads from that session", async () => {
    const { w, client, server } = await runningWorld();
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      const session = await w.adapter.session();
      const { token: other } = createSessionToken(w.store, { session: "other", projects: ["p"] });
      expect(
        await ok(client, "reply_to_task", { task, text: "from another session" }, other),
      ).toMatchObject({ delivery: "running session" });
      expect(session.messages).toEqual(["from another session"]);
      const read = await ok(client, "read_task", { task });
      const chat = read.chat as ChatEntry[];
      expect(chat).toContainEqual({
        from: "session",
        session_id: "other",
        text: "from another session",
      });
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a person's message through the chats function reads from the person", async () => {
    const f = await fixture();
    try {
      const task = await open(f, "one");
      f.chats.open({ id: task, agent: "fake", folder: f.root });
      await f.chats.post(task, { text: "from the person" });
      const read = await ok(f, "read_task", { task });
      expect(read.chat).toEqual([{ from: "person", text: "from the person" }]);
    } finally {
      await f.stop();
    }
  });

  test("a message stored before senders were kept reads as it did", async () => {
    const f = await fixture();
    try {
      const task = await open(f, "one");
      f.chats.open({ id: task, agent: "fake", folder: f.root });
      f.store.append([
        {
          kind: MESSAGE_FACT,
          payload: { id: "old-person", role: "person", text: "old person", attachments: [] },
          cause: "test",
          object: { type: "chat", id: task },
        },
        {
          kind: MESSAGE_FACT,
          payload: { id: "old-agent", role: "agent", text: "old agent", attachments: [] },
          cause: "test",
          object: { type: "chat", id: task },
        },
        {
          kind: MESSAGE_FACT,
          payload: { id: "old-note", role: "note", text: "old note", attachments: [] },
          cause: "test",
          object: { type: "chat", id: task },
        },
      ]);
      const read = await ok(f, "read_task", { task });
      expect(read.chat).toEqual([
        { from: "person", text: "old person" },
        { from: "agent", text: "old agent" },
        { from: "note", text: "old note" },
      ]);
    } finally {
      await f.stop();
    }
  });
});
