import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots } from "../support.ts";
import { call, fixture, listen, ok, open, runningChat, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const LONG = `${"r".repeat(19_990)}ENDMARK123`;
const SHORT = "Everything is fine.";

async function finishedTask(f: Fixture, text: string): Promise<string> {
  const task = await open(f, "one");
  const { session, round } = await runningChat(f, task);
  session.text(text);
  session.end("done");
  await round;
  f.alpha.tasks.finishWork(task, { changed: false, result: text });
  f.alpha.tasks.checkPassed(task);
  f.alpha.tasks.accept(task, "person");
  return task;
}

describe("long results", () => {
  test("read_task returns a 20 000-character result and last chat message whole", async () => {
    const f = await fixture();
    const task = await finishedTask(f, LONG);
    const read = await ok(f, "read_task", { task });
    expect(read.result).toBe(LONG);
    const chat = read.chat as { from: string; text: string }[];
    expect(chat.at(-1)?.from).toBe("agent");
    expect(chat.at(-1)?.text).toBe(LONG);
    await f.stop();
  });

  test("the channel event for a long result is cut and names read_task", async () => {
    const f = await fixture();
    const task = await finishedTask(f, LONG);
    const stream = await listen(f);
    const event = await stream.next();
    expect(event?.meta).toEqual({ id: task, project: "alpha", state: "done", reason: "ended" });
    expect(event?.content).toContain("characters were cut");
    expect(event?.content).not.toContain(LONG);
    const lastLine = event?.content.split("\n").at(-1) ?? "";
    expect(lastLine).toContain("whole message");
    expect(lastLine).toContain("read_task");
    expect(lastLine).toContain(task);
    stream.close();
    await f.stop();
  });

  test("read_task returns a long report and instruction whole, and its cut event names read_task", async () => {
    const f = await fixture();
    const opened = await ok(f, "open_task", { project: "alpha", title: "one", text: LONG });
    const task = String(opened.task);
    expect((await ok(f, "read_task", { task })).instructions).toEqual([{ text: LONG }]);
    const stream = await listen(f);
    await ok(f, "report_on_task", { task, text: LONG });
    const event = await stream.next();
    expect(event?.meta).toEqual({ id: task, project: "alpha", state: "working", reason: "report" });
    expect(event?.content).toContain("characters were cut");
    expect(event?.content).not.toContain(LONG);
    const lastLine = event?.content.split("\n").at(-1) ?? "";
    expect(lastLine).toContain("whole report");
    expect(lastLine).toContain("read_task");
    expect(lastLine).toContain(task);
    const read = await ok(f, "read_task", { task });
    expect((read.reports as { text: string }[])[0]?.text).toBe(LONG);
    stream.close();
    await f.stop();
  });

  test("text blocks around a tool call stay paragraphs in the chat reply, read_task and the channel event", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.text("First block.");
    session.emit({ type: "tool-start", id: "t1", name: "bash" });
    session.emit({ type: "tool-end", id: "t1", name: "bash", durationMs: 1 });
    session.text("Second block.");
    session.end("done");
    await round;
    const messages = await f.chats.messages(task);
    const reply = messages.findLast((item) => item.role === "agent");
    expect(reply?.text).toBe("First block.\n\nSecond block.");
    f.alpha.tasks.finishWork(task, { changed: false, result: reply?.text });
    f.alpha.tasks.checkPassed(task);
    f.alpha.tasks.accept(task, "person");
    const read = await ok(f, "read_task", { task });
    expect(read.result).toBe("First block.\n\nSecond block.");
    const stream = await listen(f);
    const event = await stream.next();
    expect(event?.content).toBe(`${task} "one" is done\n\nFirst block.\n\nSecond block.`);
    stream.close();
    await f.stop();
  });

  test("read_task shows a message's items only when asked", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.text("Before");
    session.emit({ type: "thinking", text: "think" });
    session.emit({ type: "tool-start", id: "t1", name: "bash", summary: "ls" });
    session.emit({ type: "tool-end", id: "t1", name: "bash" });
    session.text("After");
    session.end("done");
    await round;
    const plain = await ok(f, "read_task", { task });
    const plainReply = (plain.chat as { from: string; items?: unknown }[]).at(-1);
    expect(plainReply?.from).toBe("agent");
    expect(plainReply?.items).toBeUndefined();
    const withItems = await ok(f, "read_task", { task, items: true });
    const reply = (withItems.chat as { from: string; items?: unknown }[]).at(-1);
    expect(reply?.items).toEqual([
      { kind: "text", text: "Before" },
      { kind: "thinking", text: "think" },
      { kind: "tool", name: "bash", summary: "ls", result: "ok" },
      { kind: "text", text: "After" },
    ]);
    await f.stop();
  });

  test("a short result is unchanged in read_task and the channel event", async () => {
    const f = await fixture();
    const task = await finishedTask(f, SHORT);
    const read = await ok(f, "read_task", { task });
    expect(read.result).toBe(SHORT);
    const chat = read.chat as { from: string; text: string }[];
    expect(chat.at(-1)?.text).toBe(SHORT);
    const stream = await listen(f);
    expect(await stream.next()).toEqual({
      content: `${task} "one" is done\n\n${SHORT}`,
      meta: { id: task, project: "alpha", state: "done", reason: "ended" },
    });
    stream.close();
    await f.stop();
  });

  test("a long chat message is cut in the event with its index and returned whole by before", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    session.text(LONG);
    session.end("done");
    await round;
    for (let index = 0; index < 30; index += 1) {
      await f.chats.post(task, { text: `later ${index}` });
    }
    expect(await f.chats.messages(task)).toHaveLength(32);
    const stream = await listen(f);
    f.alpha.tasks.finishWork(task, { changed: false });
    f.alpha.tasks.checkPassed(task);
    const event = await stream.next();
    expect(event?.meta).toEqual({ id: task, project: "alpha", state: "pending", reason: "waiting" });
    expect(event?.content).toContain("characters were cut");
    expect(event?.content).not.toContain(LONG);
    const lastLine = event?.content.split("\n").at(-1) ?? "";
    expect(lastLine).toContain("whole message");
    expect(lastLine).toContain("at message 1");
    expect(lastLine).toContain("before 2");
    const defaultRead = await ok(f, "read_task", { task });
    expect(defaultRead.chat_total).toBe(32);
    expect(JSON.stringify(defaultRead.chat)).not.toContain(LONG);
    const read = await ok(f, "read_task", { task, before: 2 });
    expect(read.chat_total).toBe(32);
    const chat = read.chat as { from: string; text: string }[];
    expect(chat.at(-1)?.text).toBe(LONG);
    stream.close();
    await f.stop();
  });

  test("read_task gives the last 30 chat messages and the total, and before gives earlier ones", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    for (let index = 0; index < 40; index += 1) {
      await f.chats.post(task, { text: `message ${index}` });
    }
    const read = await ok(f, "read_task", { task });
    expect(read.chat_total).toBe(40);
    const chat = read.chat as { text: string }[];
    expect(chat.map((item) => item.text)).toEqual(
      Array.from({ length: 30 }, (_, index) => `message ${index + 10}`),
    );
    const earlier = await ok(f, "read_task", { task, before: 10 });
    expect(earlier.chat_total).toBe(40);
    expect((earlier.chat as { text: string }[]).map((item) => item.text)).toEqual(
      Array.from({ length: 10 }, (_, index) => `message ${index}`),
    );
    await f.stop();
  });

  test("read_task returns a long question whole", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const { session, round } = await runningChat(f, task);
    const stream = f.chats.stream(task);
    session.ask({ id: "q1", prompt: LONG, freeText: true });
    for await (const event of stream) {
      if (event.type === "question") break;
    }
    stream.close();
    const read = await ok(f, "read_task", { task });
    expect(read.questions).toEqual([{ id: "q1", text: LONG }]);
    session.end("done");
    await round;
    await f.stop();
  });

  test("the cut note of a fallback result says result", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    const stream = await listen(f);
    f.alpha.tasks.finishWork(task, { changed: false, result: LONG });
    f.alpha.tasks.checkPassed(task);
    const event = await stream.next();
    expect(event?.meta).toEqual({ id: task, project: "alpha", state: "pending", reason: "waiting" });
    expect(event?.content).toContain("characters were cut");
    expect(event?.content).not.toContain(LONG);
    const lastLine = event?.content.split("\n").at(-1) ?? "";
    expect(lastLine).toContain("whole result");
    expect(lastLine).not.toContain("whole message");
    expect(lastLine).toContain("read_task");
    expect(lastLine).toContain(task);
    stream.close();
    await f.stop();
  });


  test("a walk over more than two pages joins every message with no gap or overlap", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    const all = Array.from({ length: 75 }, (_, index) => `message ${index}`);
    for (const text of all) await f.chats.post(task, { text });
    const pages: string[][] = [];
    let before: number | undefined;
    for (;;) {
      const read = await ok(f, "read_task", before === undefined ? { task } : { task, before });
      const total = read.chat_total as number;
      const page = (read.chat as { text: string }[]).map((item) => item.text);
      if (page.length === 0) break;
      pages.push(page);
      const end = before ?? total;
      const start = end - page.length;
      if (start === 0) break;
      before = start;
    }
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.reverse().flat()).toEqual(all);
    await f.stop();
  });

  test("a message posted between two calls leaves the earlier page unchanged", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    for (let index = 0; index < 40; index += 1) {
      await f.chats.post(task, { text: `message ${index}` });
    }
    const earlier = await ok(f, "read_task", { task, before: 40 });
    expect(earlier.chat_total).toBe(40);
    await f.chats.post(task, { text: "message 40" });
    const again = await ok(f, "read_task", { task, before: 40 });
    expect(again.chat_total).toBe(41);
    expect(again.chat).toEqual(earlier.chat);
    await f.stop();
  });

  test("read_task refuses before outside a message index from 1 to the total", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    for (let index = 0; index < 4; index += 1) {
      await f.chats.post(task, { text: `message ${index}` });
    }
    const message = "before must be a message index from 1 to 4";
    for (const before of [-1, 1.5, 0, 5]) {
      const answer = await call(f, "read_task", { task, before });
      expect(answer.isError).toBe(true);
      expect(answer.content[0]?.text).toBe(message);
    }
    let nonNumber: string | undefined;
    try {
      await call(f, "read_task", { task, before: "x" });
    } catch (error) {
      nonNumber = error instanceof Error ? error.message : String(error);
    }
    expect(nonNumber).toBe('argument "before" must be a number');
    await f.stop();
  });

  test("read_task refuses before on an empty chat with no messages", async () => {
    const f = await fixture();
    const task = await open(f, "one");
    f.chats.open({ id: task, agent: "fake", folder: f.root });
    for (const before of [0, 1]) {
      const answer = await call(f, "read_task", { task, before });
      expect(answer.isError).toBe(true);
      expect(answer.content[0]?.text).toBe("this chat has no messages");
    }
    await f.stop();
  });
});
