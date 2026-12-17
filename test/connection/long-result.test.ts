import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots } from "../support.ts";
import { fixture, listen, ok, open, runningChat, type Fixture } from "./support.ts";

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
});
