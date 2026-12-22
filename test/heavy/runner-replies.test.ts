/**
 * A message to a task whose agent does not take it yet: stored and answered at
 * once, shown at once, and given to the agent exactly once, whatever happens to
 * the round. The one place that tests this rule in full.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Task } from "../../src/index.ts";
import { offeredMessages } from "../../src/tasks/reply.ts";
import { holdMessages } from "../fixtures/held-session.ts";
import { commitFile, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

const pending = (task: Task): boolean => task.state === "pending";
const settled = (task: Task): boolean => task.messages.every((message) => message.offered !== true);

/** A task whose agent is in a long command, with two messages sent meanwhile. */
async function twoSent() {
  const root = await tempRoot();
  makeProject(join(root, "p"), { checks: ["true"] });
  const w = openWorld({ root });
  const task = w.open("one");
  const session = await w.adapter.session();
  const agent = holdMessages(session);
  await w.runner.reply(task.id, "first message");
  await w.runner.reply(task.id, "second message");
  const texts = async (): Promise<readonly string[]> =>
    (await w.runner.chats.messages(task.id)).map((message) => message.text);
  return { ...w, task, session, agent, texts, close: async () => (await w.runner.stop(), w.store.close()) };
}

/** How often each message is in what an agent was given. */
function counts(prompt: string): readonly number[] {
  return ["first message", "second message"].map((text) => prompt.split(text).length - 1);
}

describe("a message the running agent has not taken yet", () => {
  test("is stored when the reply answers, and is the same message in the chat once it is taken", async () => {
    const w = await twoSent();
    try {
      const now = w.runner.tasks.get(w.task.id);
      const shown = now === undefined ? [] : offeredMessages(now);
      expect(shown.map((message) => message.text)).toEqual(["first message", "second message"]);
      await w.agent.offered(2);
      expect(w.agent.texts).toEqual(["first message", "second message"]);
      expect((await w.texts()).slice(1)).toEqual([]);

      w.agent.answer(0, true);
      w.agent.answer(1, true);
      const after = await w.reach(w.task.id, settled);
      expect(offeredMessages(after)).toEqual([]);
      const held = (await w.runner.chats.messages(w.task.id)).slice(1);
      expect(held.map(({ id, text }) => ({ id, text }))).toEqual(shown.map(({ id, text }) => ({ id, text })));

      commitFile(w.session.request.cwd, "a.txt");
      w.session.end("done");
      await w.reach(w.task.id, pending);
      expect(w.adapter.sessions).toHaveLength(1);
    } finally {
      await w.close();
    }
  });

  test("is not given again when it is taken as the round ends", async () => {
    const w = await twoSent();
    try {
      await w.agent.offered(2);
      commitFile(w.session.request.cwd, "a.txt");
      w.agent.answer(0, true);
      w.agent.answer(1, true);
      w.session.end("done");
      await w.reach(w.task.id, pending);
      expect(w.adapter.sessions).toHaveLength(1);
      expect((await w.texts()).slice(1)).toEqual(["first message", "second message", ""]);
    } finally {
      await w.close();
    }
  });

  const ends: readonly (readonly [string, (w: Awaited<ReturnType<typeof twoSent>>) => void])[] = [
    ["ends", (w) => w.session.end("done")],
    ["fails", (w) => w.session.end("failed", { message: "broken" })],
    ["is stopped", (w) => void w.runner.chats.stop(w.task.id)],
    ["goes on, and the agent refuses it", (w) => w.agent.answer(0, false)],
  ];
  test.each(ends)("goes to the next round, once and in order, when the round %s", async (_name, end) => {
    const w = await twoSent();
    try {
      await w.agent.offered(2);
      // Work a finished task would end with: the open messages keep it at work.
      commitFile(w.session.request.cwd, "a.txt");
      end(w);
      const next = await w.adapter.session();
      expect(w.runner.tasks.get(w.task.id)).toMatchObject({ state: "working", step: "work" });
      expect(counts(next.request.prompt)).toEqual([1, 1]);
      expect(next.request.prompt.indexOf("first message")).toBeLessThan(next.request.prompt.indexOf("second message"));
      next.end("done");
      const after = await w.reach(w.task.id, pending);
      expect(offeredMessages(after)).toEqual([]);
      expect(w.adapter.sessions).toHaveLength(2);
      expect(counts((await w.texts()).join("\n"))).toEqual([1, 1]);
    } finally {
      await w.close();
    }
  });

  test.each(["open", "taken"])("is given once after the server is killed with the offer %s", async (how) => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { checks: ["true"] });
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/reply-child.ts"), root, how],
      env: { ...process.env },
      stdout: "inherit",
      stderr: "inherit",
    });
    await waitForFile(join(root, "offered"));
    child.kill("SIGKILL");
    await child.exited;

    const w = openWorld({ root });
    try {
      const session = await w.adapter.session();
      expect(counts(session.request.prompt)).toEqual([1, 1]);
      const task = w.runner.tasks.list()[0];
      if (task === undefined) throw new Error("no task");
      expect(offeredMessages(task)).toEqual([]);
      commitFile(session.request.cwd, "a.txt");
      session.end("done");
      await w.reach(task.id, pending);
      expect(w.adapter.sessions).toHaveLength(1);
      const texts = (await w.runner.chats.messages(task.id)).map((message) => message.text);
      expect(counts(texts.join("\n"))).toEqual([1, 1]);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });
});
