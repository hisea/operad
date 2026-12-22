import { afterAll, describe, expect, test } from "bun:test";
import { defaultBrief } from "../../src/index.ts";
import { holdMessages } from "../fixtures/held-session.ts";
import { until } from "../fixtures/runner-world.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, open, refused, runningChat } from "./support.ts";

afterAll(cleanupTempRoots);

describe("what a reply returns", () => {
  test("it answers and is read at once, and the running session takes it later and goes on", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const agent = holdMessages(session);
    expect(await ok(f, "reply_to_task", { task, text: "also the docs" })).toEqual({
      task,
      state: "working",
      step: "work",
      delivery: "running session, or next round if it ends first",
    });
    const read = await ok(f, "read_task", { task });
    expect(read.chat).toEqual([
      { from: "person", text: "start" },
      { from: "opener", text: "also the docs" },
    ]);
    expect(read.chat_total).toBe(2);
    await agent.offered(1);
    agent.answer(0, true);
    await until(f.store, () => f.alpha.tasks.get(task), (now) => now.messages.at(-1)?.delivered === true);
    expect((await ok(f, "read_task", { task })).chat).toEqual(read.chat);
    expect(session.stopCalls).toBe(0);
    expect(f.alpha.tasks.get(task)?.messages.map((message) => message.text)).toEqual([
      `do one\n\n---\n\n${defaultBrief("work")}`,
      "also the docs",
    ]);
    session.end("done");
    await round;
    // The reply answered the delivered message, so no further round starts.
    expect(f.adapter.sessions).toHaveLength(1);
    const messages = await f.chats.messages(task);
    expect(messages.map((message) => message.text)).toEqual(["start", "also the docs", ""]);
    expect(messages.at(-1)?.replyTo).toHaveLength(2);
    await f.stop();
  });

  test("without a running session it waits for the next round", async () => {
    const f = await fixture();
    const working = await open(f, "one");
    const queued = await open(f, "two");
    expect(await ok(f, "reply_to_task", { task: working, text: "more" })).toEqual({
      task: working,
      state: "working",
      step: "work",
      delivery: "next round",
    });
    expect(await ok(f, "reply_to_task", { task: queued, text: "more" })).toEqual({
      task: queued,
      state: "queued",
      reason: 'queue "default" is full',
      delivery: "next round",
    });
    await f.stop();
  });

  test("a reply to a done task names the new task that follows it", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    f.alpha.tasks.accept(task, "person");
    f.alpha.tasks.completeMerge(task);
    const receipt = await ok(f, "reply_to_task", { task, text: "one more thing" });
    expect(receipt).toEqual({
      task: expect.any(String),
      state: "working",
      step: "work",
      delivery: "next round",
      follows: task,
    });
    expect(receipt.task).not.toBe(task);
    await f.stop();
  });

  test("a closed task refuses a reply", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    await ok(f, "close_task", { task });
    expect(await refused(f, "reply_to_task", { task, text: "x" })).toContain("closed");
    await f.stop();
  });
});
