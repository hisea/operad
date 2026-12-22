import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MESSAGE_FACT,
  createSessionToken,
  defaultBrief,
  openStore,
  openTasks,
  startMcpServer,
  type SendMessageInput,
} from "../../src/index.ts";
import { holdMessages } from "../fixtures/held-session.ts";
import { commitFile, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { fixture, ok, open, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

interface ChatEntry {
  readonly from: string;
  readonly text: string;
  readonly session_id?: string;
  readonly added?: string;
}

async function runningWorld(projectSettings: Record<string, unknown> = { checks: ["true"], openerMayAccept: true }) {
  const root = await tempRoot();
  makeProject(join(root, "p"), projectSettings);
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
  test("open_task's first message reads from the opener, with the server's line added", async () => {
    const { w, client, server } = await runningWorld();
    try {
      const opened = await ok(client, "open_task", { project: "p", title: "one", text: "do one" });
      const task = String(opened.task);
      const session = await w.adapter.session();
      expect(session.request.prompt).toContain("do one");
      expect(session.request.prompt).toContain("Work in this folder");
      const read = await ok(client, "read_task", { task });
      const chat = read.chat as ChatEntry[];
      expect(read.instructions).toEqual([
        {
          text: "do one",
          added: "Work in this folder, and commit your changes before you finish.",
        },
      ]);
      expect(chat).toEqual([
        {
          from: "opener",
          text: `do one\n\n---\n\n${defaultBrief("work")}`,
          added: "Work in this folder, and commit your changes before you finish.",
        },
      ]);
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("instructions keep server-added failure text out of the chat slice", async () => {
    const { w, client, server } = await runningWorld({ checks: ["false"], openerMayAccept: true });
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      const first = await w.adapter.session();
      commitFile(first.request.cwd, "other.txt");
      first.end("done");
      await w.adapter.session();
      const read = await ok(client, "read_task", { task });
      const instructions = read.instructions as { text: string; added?: string }[];
      expect(instructions).toHaveLength(1);
      expect(instructions[0]?.text).toBe("do one");
      expect(instructions[0]?.added).toContain("Work in this folder");
      expect(instructions[0]?.added).toContain("The checks failed");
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
      const agent = holdMessages(await w.adapter.session());
      await ok(client, "reply_to_task", { task, text: "from the opener" });
      await agent.offered(1);
      agent.answer(0, true);
      await w.reach(task, (now) => now.messages.at(-1)?.delivered === true);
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
      const agent = holdMessages(await w.adapter.session());
      const { token: other } = createSessionToken(w.store, { session: "other", projects: ["p"] });
      await ok(client, "reply_to_task", { task, text: "from another session" }, other);
      await agent.offered(1);
      agent.answer(0, true);
      await w.reach(task, (now) => now.messages.at(-1)?.delivered === true);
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

  test("an app-style input cannot set a sender or appended text", async () => {
    const f = await fixture();
    try {
      const task = await open(f, "one");
      f.chats.open({ id: task, agent: "fake", folder: f.root });
      const input: SendMessageInput & {
        sender: { type: "session"; id: string };
        appended: string;
      } = {
        text: "from the caller",
        sender: { type: "session", id: "lead" },
        appended: "server text",
      };
      await f.chats.post(task, input);
      const stored = (await f.chats.messages(task)).at(-1);
      expect(stored?.sender).toEqual({ type: "person" });
      expect(stored?.appended).toBeUndefined();
      const read = await ok(f, "read_task", { task });
      const chat = read.chat as ChatEntry[];
      expect(chat).toContainEqual({ from: "person", text: "from the caller" });
      expect(JSON.stringify(chat)).not.toContain("server text");
    } finally {
      await f.stop();
    }
  });

  test("a malformed stored sender reads as a person message", async () => {
    const f = await fixture();
    try {
      const task = await open(f, "one");
      f.chats.open({ id: task, agent: "fake", folder: f.root });
      f.store.append([
        {
          kind: MESSAGE_FACT,
          payload: {
            id: "bad-sender",
            role: "person",
            text: "bad sender",
            sender: { type: "session", id: "" },
            attachments: [],
          },
          cause: "test",
          object: { type: "chat", id: task },
        },
      ]);
      const read = await ok(f, "read_task", { task });
      expect(read.chat).toContainEqual({ from: "person", text: "bad sender" });
    } finally {
      await f.stop();
    }
  });

  test("a repeating child inherits its sender", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "tasks.sqlite") });
    try {
      const tasks = openTasks({ store, clock: () => 1_000 });
      const task = tasks.open({
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        sender: { type: "session", id: "lead" },
        message: "run the report",
        rules: {
          start: { kind: "repeat", everyMs: 1_000, from: 1_000 },
          checks: ["true"],
        },
      });
      tasks.confirm(task.id);
      const child = tasks.tick(1_000).opened[0];
      expect(child?.messages[0]?.sender).toEqual({ type: "session", id: "lead" });
    } finally {
      store.close();
    }
  });

  test("a conflict note reads as from the server", async () => {
    const { w, client, server } = await runningWorld();
    try {
      const task = String(
        (await ok(client, "open_task", { project: "p", title: "one", text: "do one" })).task,
      );
      await w.adapter.session();
      w.project().tasks.restartPrepare(task);
      w.project().tasks.prepareConflicted(task, "conflict in x");
      const next = await w.adapter.session();
      expect(next.request.prompt).toContain("conflict in x");
      const read = await ok(client, "read_task", { task });
      const chat = read.chat as ChatEntry[];
      expect(chat).toContainEqual({ from: "server", text: "conflict in x" });
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });
});
