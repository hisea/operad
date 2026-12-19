import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openChats, openStore, openTasks } from "../../src/index.ts";
import { AwaitedAdapter } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { fixture, listen, ok, open } from "./support.ts";

afterAll(cleanupTempRoots);

describe("starting and delivering", () => {
  test("opening in one project starts nothing in another", async () => {
    const f = await fixture();
    const theirs = f.beta.openTask({
      owner: { type: "project", id: "beta" },
      opener: { type: "session", id: "other" },
      message: "wait",
    });
    await open(f, "one");
    expect(f.beta.tasks.get(theirs.id)?.state).toBe("queued");
    await f.stop();
  });

  test("a project with prepare commands starts at prepare", async () => {
    const f = await fixture({ alpha: { prepare: ["true"] } });
    expect(await ok(f, "open_task", { project: "alpha", title: "one", text: "x" })).toEqual({
      task: expect.any(String),
      state: "working",
      step: "prepare",
    });
    await f.stop();
  });

  test("a report on a pending task does not tell pending again", async () => {
    const f = await fixture();
    const stream = await listen(f);
    const task = await open(f, "one");
    f.alpha.tasks.finishWork(task);
    f.alpha.tasks.checkPassed(task);
    expect((await stream.next())?.meta.reason).toBe("waiting");
    await ok(f, "report_on_task", { task, text: "a note" });
    expect((await stream.next())?.meta.reason).toBe("report");
    f.alpha.tasks.close(task);
    expect((await stream.next())?.meta.reason).toBe("ended");
    stream.close();
    await f.stop();
  });

  test("a delivered reply leaves a task at work, and another sends it back to prepare", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    const tasks = openTasks({ store });
    const task = tasks.open({
      owner: { type: "project", id: "p" },
      opener: { type: "session", id: "lead" },
      message: "x",
      rules: { checks: ["true"] },
    });
    tasks.start(task.id, { prepare: true });
    tasks.prepareConflicted(task.id, "conflict");
    expect(tasks.reply(task.id, "taken", { delivered: true }).step).toBe("work");
    expect(tasks.reply(task.id, "not taken").step).toBe("prepare");
    store.close();
  });

  test("a message nobody takes is not stored and starts no session", async () => {
    const root = await tempRoot();
    const store = openStore({ path: join(root, "store.sqlite") });
    const adapter = new AwaitedAdapter({ name: "quiet", supportsMessages: false });
    const chats = openChats({ store, adapters: [adapter] });
    chats.open({ id: "c", agent: "quiet", folder: root });
    expect(await chats.deliver("c", "idle")).toBe(false);
    expect(adapter.sessions).toHaveLength(0);
    const round = chats.sendMessage("c", { text: "start" });
    const session = await adapter.session();
    expect(await chats.deliver("c", "busy")).toBe(false);
    session.end("done");
    await round;
    expect((await chats.messages("c")).map((message) => message.text)).toEqual(["start", ""]);
    store.close();
  });
});
