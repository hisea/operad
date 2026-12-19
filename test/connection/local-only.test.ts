import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  openChats,
  openStore,
  openTasks,
  type AgentQuestion,
} from "../../src/index.ts";
import { QUESTION_FACT } from "../../src/chats/index.ts";
import { questionFactPayload, readChatFacts, type ChatFactRead } from "../../src/chats/persistence.ts";
import type { OpenTaskInput, ProjectTaskInput } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { fixture, ok, post } from "./support.ts";
import { httpFixture, raw } from "./http-support.ts";

afterAll(cleanupTempRoots);

async function factsOf(
  store: ReturnType<typeof openStore>,
  chatId: string,
): Promise<ChatFactRead> {
  const facts = [];
  for await (const fact of store.read({ object: { type: "chat", id: chatId } })) {
    facts.push(fact);
  }
  return readChatFacts(facts);
}

describe("the localOnly mark on stored inbox items", () => {
  test("a localOnly task saves and reloads marked, and a task without the flag reloads unmarked", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "tasks.sqlite"), clock: () => 1_000 });
    try {
      const tasks = openTasks({ store, clock: () => 1_000 });
      const base = {
        owner: { type: "project" as const, id: "p" },
        opener: { type: "session" as const, id: "lead" },
        message: "do it",
        rules: {},
      };
      const marked = tasks.open({ ...base, id: "marked" }, { localOnly: true });
      const plain = tasks.open({ ...base, id: "plain" });
      expect(marked.localOnly).toBe(true);
      expect(plain.localOnly).toBeUndefined();
      expect(store.get("task", "plain")?.data.localOnly).toBeUndefined();
      const reloaded = openTasks({ store, clock: () => 1_000 });
      expect(reloaded.get("marked")?.localOnly).toBe(true);
      expect(reloaded.get("plain")?.localOnly).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("a localOnly question saves and reloads marked, and a question without the flag reloads unmarked", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "chats.sqlite"), clock: () => 1_000 });
    try {
      store.append([
        {
          kind: QUESTION_FACT,
          payload: questionFactPayload(
            { id: "q-marked", prompt: "Local?", freeText: true },
            { localOnly: true },
          ),
          cause: "test",
          object: { type: "chat", id: "c1" },
        },
        {
          kind: QUESTION_FACT,
          payload: questionFactPayload({ id: "q-plain", prompt: "Plain?", freeText: true }),
          cause: "test",
          object: { type: "chat", id: "c1" },
        },
      ]);
      const read = await factsOf(store, "c1");
      expect(read.pending.find((question) => question.id === "q-marked")?.localOnly).toBe(true);
      expect(read.pending.find((question) => question.id === "q-plain")?.localOnly).toBeUndefined();
      expect(
        store.list("chat").objects.every((object) => object.data.localOnly === undefined),
      ).toBe(true);
    } finally {
      store.close();
    }
  });
});

describe("localOnly stays off caller-facing inputs", () => {
  test("an open carries localOnly only through the server-only option, never through the task input", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "tasks.sqlite"), clock: () => 1_000 });
    try {
      const tasks = openTasks({ store, clock: () => 1_000 });
      const base = {
        owner: { type: "project" as const, id: "p" },
        opener: { type: "session" as const, id: "lead" },
        message: "do it",
        rules: {},
      };
      const ignored = tasks.open({ ...base, localOnly: true } as unknown as OpenTaskInput);
      expect(ignored.localOnly).toBeUndefined();
      const marked = tasks.open(base, { localOnly: true });
      expect(marked.localOnly).toBe(true);
    } finally {
      store.close();
    }
  });

  test("an MCP or HTTP open carrying localOnly leaves no task marked local", async () => {
    const f = await fixture();
    try {
      const opened = await ok(f, "open_task", { project: "alpha", title: "one", text: "do one" });
      const task = String(opened.task);
      expect(f.alpha.tasks.get(task)?.localOnly).toBeUndefined();
      const refused = await post(f.server.url, f.token, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "open_task",
          arguments: { project: "alpha", title: "two", text: "do two", localOnly: true },
        },
      });
      const answer = (await refused.json()) as { error?: { message: string } };
      expect(answer.error?.message).toContain('unknown argument "localOnly"');
    } finally {
      await f.stop();
    }

    const h = await httpFixture();
    try {
      const refused = await raw(
        h,
        "POST",
        "/v1/projects/alpha/tasks",
        h.token,
        JSON.stringify({ title: "one", text: "do one", localOnly: true }),
      );
      expect(refused.status).toBe(400);
      const answer = (await refused.json()) as { message: string };
      expect(answer.message).toContain('unknown field "localOnly"');
      const opened = await raw(
        h,
        "POST",
        "/v1/projects/alpha/tasks",
        h.token,
        JSON.stringify({ title: "two", text: "do two" }),
      );
      expect(opened.status).toBe(201);
      const body = (await opened.json()) as { id: string };
      expect(h.alpha.tasks.get(body.id)?.localOnly).toBeUndefined();
    } finally {
      await h.stop();
    }
  });

  test("an agent question carrying localOnly true is stored and read as unmarked", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "chats.sqlite"), clock: () => 1_000 });
    const adapter = new AwaitedAdapter("fake");
    const chats = openChats({ store, adapters: [adapter], clock: () => 1_000 });
    try {
      chats.open({ id: "c1", agent: "fake", folder: root });
      const round = chats.sendMessage("c1", { text: "start" });
      await adapter.session();
      const session = adapter.sessions[0];
      if (session === undefined) throw new Error("no session");
      const stream = chats.stream("c1", { after: store.lastSeq() });
      session.ask({
        id: "q1",
        prompt: "Which?",
        freeText: true,
        localOnly: true,
      } as AgentQuestion & { readonly localOnly: true });
      for await (const event of stream) {
        if (event.type === "question") break;
      }
      stream.close();
      const chat = await chats.get("c1");
      expect(chat?.pending[0]?.localOnly).toBeUndefined();
      const read = await factsOf(store, "c1");
      expect(read.pending[0]?.localOnly).toBeUndefined();
      session.end("done");
      await round;
    } finally {
      store.close();
    }
  });

  test("a project task input carrying localOnly is ignored without the server option", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "tasks.sqlite"), clock: () => 1_000 });
    try {
      const tasks = openTasks({ store, clock: () => 1_000 });
      const input = {
        owner: { type: "project" as const, id: "p" },
        opener: { type: "session" as const, id: "lead" },
        message: "do it",
        rules: {},
        localOnly: true,
      } as unknown as ProjectTaskInput;
      const task = tasks.open(input as OpenTaskInput);
      expect(task.localOnly).toBeUndefined();
    } finally {
      store.close();
    }
  });
});
