import { afterAll, describe, expect, test } from "bun:test";
import { createSessionToken, type ModelAnswer, type ModelCatalog } from "../../src/index.ts";
import { localZone } from "../../src/tasks/schedule.ts";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture, type HttpFixture } from "./http-support.ts";
import { post } from "./support.ts";

afterAll(cleanupTempRoots);

const RULE = { days: [1, 2, 3, 4, 5], time: "18:30", zone: "UTC" };

describe("the scheduled tasks over HTTP", () => {
  test("a task's next time carries the schedule's zone when it is not this computer's", async () => {
    const f = await httpFixture();
    const zone = localZone() === "Europe/Paris" ? "Asia/Shanghai" : "Europe/Paris";
    const opened = await f.api.openTask("alpha", {
      title: "Zoned",
      text: "look",
      start: { days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone },
    });
    const detail = await f.api.readTask(opened.id);
    expect(detail.reasonLine).toMatchObject({ code: "next-at", zone });
    expect(typeof detail.reasonLine?.at).toBe("number");
    await f.stop();
  });

  test("a person opens one with a start, and it is listed with its rule and next time", async () => {
    const f = await httpFixture();
    const opened = await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE });
    // The person asked for it, so it needs no confirming.
    expect(f.alpha.tasks.get(opened.id)?.confirmed).toBe(true);
    const listed = (await f.api.listScheduled()).scheduled;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: opened.id, rule: "Weekdays at 18:30", paused: false, confirmed: true, runCount: 0, start: RULE });
    expect(typeof listed[0]?.next).toBe("number");
    await f.stop();
  });

  test("the latest runs carry their result", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE })).id;
    const run = f.alpha.tasks.tick(2 * 86_400_000).opened[0];
    if (run === undefined) throw new Error("no run");
    f.alpha.tasks.finishWork(run.id, { result: "all clear" });
    const listed = (await f.api.listScheduled()).scheduled;
    expect(listed[0]).toMatchObject({ id, runCount: 1, runs: [{ id: run.id, result: "all clear" }] });
    await f.stop();
  });

  test("an old interval rule gives its kind and milliseconds, and no words", async () => {
    const f = await httpFixture();
    f.alpha.tasks.open(
      {
        id: "old",
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "c" },
        message: "often",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "repeat", everyMs: 5_400_000, from: 2_000 } },
      },
      { confirmed: true },
    );
    const listed = (await f.api.listScheduled()).scheduled[0];
    expect(listed?.start).toEqual({ kind: "repeat", everyMs: 5_400_000, from: 2_000 });
    expect(listed?.rule).toBeUndefined();
    expect(listed?.next).toBe(2_000);
    await f.stop();
  });

  test("a calendar rule gives its fields and its words; a bot's own task is listed", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE })).id;
    const listed = (await f.api.listScheduled()).scheduled[0];
    expect(listed?.id).toBe(id);
    expect(listed?.start).toEqual({ kind: "calendar", ...RULE });
    expect(listed?.rule).toBe("Weekdays at 18:30");
    f.alpha.tasks.open(
      {
        id: "own",
        owner: { type: "bot", id: "helper" },
        opener: { type: "session", id: "bot:helper" },
        message: "morning",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "calendar", days: [1], time: "09:00", zone: "UTC" } },
      },
      { confirmed: true },
    );
    const all = (await f.api.listScheduled()).scheduled;
    expect(all.map((item) => item.id).sort()).toEqual([id, "own"].sort());
    expect(all.find((item) => item.id === "own")?.owner).toEqual({ type: "bot", id: "helper" });
    await f.stop();
  });

  test("pause, go on, change the time and close it", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE })).id;
    expect(await f.api.pauseTask(id)).toMatchObject({ paused: true });
    expect((await f.api.listScheduled()).scheduled[0]?.next).toBeUndefined();
    expect(await f.api.resumeTask(id)).toMatchObject({ paused: false });
    expect(await f.api.changeSchedule(id, { start: { days: [1], time: "08:00", zone: "UTC" } })).toMatchObject({
      rule: "Every Monday at 08:00",
    });
    await f.api.closeTask(id);
    expect((await f.api.listScheduled()).scheduled).toEqual([]);
    await f.stop();
  });

  test("run now opens a new task at once, shows under the runs, keeps the next time, and is refused while the last run works", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE })).id;
    const next = (await f.api.listScheduled()).scheduled[0]?.next;
    const after = await f.api.runNowTask(id);
    expect(after).toMatchObject({ id, runCount: 1, next });
    expect(after.runs).toHaveLength(1);
    await expect(f.api.runNowTask(id)).rejects.toThrow("The last run is still working.");
    expect((await f.api.listScheduled()).scheduled[0]?.runCount).toBe(1);
    // A paused one runs now too, and stays paused.
    const other = (await f.api.openTask("alpha", { title: "Other", text: "look", start: RULE })).id;
    await f.api.pauseTask(other);
    expect(await f.api.runNowTask(other)).toMatchObject({ id: other, paused: true, runCount: 1 });
    await f.stop();
  });

  test("run now on a task that is not scheduled is refused", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "p", text: "p" })).id;
    await expect(f.api.runNowTask(id)).rejects.toThrow();
    await f.stop();
  });

  test("a task that is not scheduled is refused", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "p", text: "p" })).id;
    await expect(f.api.pauseTask(id)).rejects.toThrow();
    await f.stop();
  });
});

/** A tool call from a bot's chat, over the server's HTTP. */
async function botCall(f: HttpFixture, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string; data: Record<string, unknown> }> {
  const token = createSessionToken(f.store, { session: "bot:helper", projects: [], bot: "helper" }).token;
  const response = await post(f.server.url, token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const body = (await response.json()) as {
    result?: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> };
  };
  return { isError: body.result?.isError === true, text: body.result?.content[0]?.text ?? "", data: body.result?.structuredContent ?? {} };
}

describe("a scheduled task a person opened over HTTP", () => {
  test("a bot does not see it, and cannot pause, go on, change or end it", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE })).id;
    expect((await botCall(f, "list_scheduled", {})).data.scheduled).toEqual([]);
    for (const [tool, args] of [
      ["pause_scheduled", { task: id }],
      ["resume_scheduled", { task: id }],
      ["change_schedule", { task: id, start: { days: ["tue"], time: "08:00" } }],
      ["close_task", { task: id }],
    ] as const) {
      const answer = await botCall(f, tool, args);
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain("no task");
    }
    const task = f.alpha.tasks.get(id);
    expect(task?.paused).toBeUndefined();
    expect(task?.state).toBe("queued");
    expect(task?.rules.start).toEqual({ kind: "calendar", days: [1, 2, 3, 4, 5], time: "18:30", zone: "UTC" });
    await f.stop();
  });

  test("a task that starts once is paused, gone on and given a new time, and the list says so", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Later", text: "later", start: { at: 90_000_000 } })).id;
    expect((await f.api.listScheduled()).scheduled[0]).toMatchObject({ id, start: { kind: "at", at: 90_000_000 }, paused: false });
    expect(await f.api.pauseTask(id)).toMatchObject({ paused: true });
    expect((await f.api.listScheduled()).scheduled[0]?.next).toBeUndefined();
    expect(await f.api.resumeTask(id)).toMatchObject({ paused: false, next: 90_000_000 });
    expect(await f.api.changeSchedule(id, { start: { kind: "at", at: 99_000_000 } })).toMatchObject({ next: 99_000_000 });
    await f.stop();
  });

  test("a project's task that starts once, given a time already past, starts at once", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Later", text: "later", start: { at: 90_000_000 } })).id;
    // It starts, so it is no longer among the scheduled tasks.
    await f.api.changeSchedule(id, { start: { kind: "at", at: 500 } });
    expect(f.alpha.tasks.get(id)?.state).toBe("working");
    expect((await f.api.listScheduled()).scheduled.map((task) => task.id)).not.toContain(id);
    await f.stop();
  });

  test("a bot's task that starts once, given a time already past, starts at once", async () => {
    const f = await httpFixture();
    const { id } = f.alpha.tasks.open(
      {
        owner: { type: "bot", id: "helper" },
        opener: { type: "chat", id: "bot-helper" },
        message: "later",
        rules: { start: { kind: "at", at: 90_000_000 } },
      },
      { confirmed: true },
    );
    await f.api.changeSchedule(id, { start: { kind: "at", at: 500 } });
    expect(f.alpha.tasks.get(id)?.state).toBe("working");
    expect((await f.api.listScheduled()).scheduled.map((task) => task.id)).not.toContain(id);
    await f.stop();
  });

  test("a paused task that starts once, let go on after its time, starts at once", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Later", text: "later", start: { at: 90_000_000 } })).id;
    await f.api.pauseTask(id);
    await f.api.changeSchedule(id, { start: { kind: "at", at: 500 } });
    // Paused, it waits although its time has passed.
    expect(f.alpha.tasks.get(id)?.state).toBe("queued");
    await f.api.resumeTask(id);
    expect(f.alpha.tasks.get(id)?.state).toBe("working");
    expect((await f.api.listScheduled()).scheduled.map((task) => task.id)).not.toContain(id);
    await f.stop();
  });
});

describe("the runs of a scheduled task, a page at a time", () => {
  test("newest first, with the cursor of the next page, and when each ended", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: { days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" } })).id;
    const day = 86_400_000;
    const opened: string[] = [];
    const nth = (index: number): string => opened[index] ?? "";
    for (let at = 1; at <= 5; at += 1) {
      const run = f.alpha.tasks.tick(at * day + 10 * 3_600_000).opened[0];
      if (run === undefined) throw new Error("no run");
      opened.push(run.id);
      f.alpha.tasks.close(run.id);
    }
    const first = await f.api.listScheduledRuns(id, { limit: "2" });
    expect(first.runs.map((run) => run.id)).toEqual([nth(4), nth(3)]);
    expect(first.runs[0]).toMatchObject({ state: "closed" });
    expect(typeof first.runs[0]?.endedAt).toBe("number");
    expect(first.next).toBeDefined();
    const second = await f.api.listScheduledRuns(id, { limit: "2", after: first.next ?? "" });
    expect(second.runs.map((run) => run.id)).toEqual([nth(2), nth(1)]);
    const last = await f.api.listScheduledRuns(id, { limit: "2", after: second.next ?? "" });
    expect(last.runs.map((run) => run.id)).toEqual([nth(0)]);
    expect(last.next).toBeUndefined();
    expect((await f.api.listScheduledRuns(id)).runs).toHaveLength(5);
    await f.stop();
  });

  test("a cursor of no run, a limit that is not a number, and a task that is not scheduled are refused", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: RULE })).id;
    await expect(f.api.listScheduledRuns(id, { after: "nothing" })).rejects.toThrow();
    await expect(f.api.listScheduledRuns(id, { limit: "many" })).rejects.toThrow();
    const plain = (await f.api.openTask("alpha", { title: "p", text: "p" })).id;
    await expect(f.api.listScheduledRuns(plain)).rejects.toThrow();
    await f.stop();
  });
});

describe("the runs that went wrong", () => {
  test("every run closed after failed checks counts, however old, and the latest five say which went wrong", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: { days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" } })).id;
    const day = 86_400_000;
    const runs: string[] = [];
    for (let at = 1; at <= 7; at += 1) {
      const run = f.alpha.tasks.tick(at * day + 10 * 3_600_000).opened[0];
      if (run === undefined) throw new Error("no run");
      runs.push(run.id);
      f.alpha.tasks.finishWork(run.id);
      f.alpha.tasks.checkFailed(run.id, "tests failed");
      f.alpha.tasks.close(run.id);
    }
    const listed = (await f.api.listScheduled()).scheduled[0];
    // Seven runs failed their checks and were closed; only the latest five are listed, and the count has all seven.
    expect(listed?.runs).toHaveLength(5);
    expect(listed?.runs.every((run) => run.failed === true)).toBe(true);
    expect(listed?.failedCount).toBe(7);
    const page = await f.api.listScheduledRuns(id);
    expect(page.runs.filter((run) => run.failed === true)).toHaveLength(7);
    await f.stop();
  });

  test("a run a person closed by hand did not go wrong", async () => {
    const f = await httpFixture();
    await f.api.openTask("alpha", { title: "Logs", text: "look", start: { days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" } });
    const run = f.alpha.tasks.tick(86_400_000 + 10 * 3_600_000).opened[0];
    if (run === undefined) throw new Error("no run");
    f.alpha.tasks.close(run.id);
    const listed = (await f.api.listScheduled()).scheduled[0];
    expect(listed?.runs[0]?.state).toBe("closed");
    expect(listed?.runs[0]?.failed).toBeUndefined();
    expect(listed?.failedCount).toBe(0);
    await f.stop();
  });

  test("a scheduled task says the model its runs use, and the name its agent gives it, the queue's when it names none", async () => {
    const models: ModelCatalog = {
      read: (agent): ModelAnswer =>
        agent === "fake" ? { kind: "listed", models: [{ value: "small", displayName: "Small" }] } : { kind: "waiting" },
    };
    const f = await httpFixture({ models });
    const named = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: { days: [1], time: "09:00", zone: "UTC" } })).id;
    const listed = (await f.api.listScheduled()).scheduled.find((item) => item.id === named);
    expect(listed?.model).toBe("small");
    expect(listed?.modelDisplayName).toBe("Small");
    await f.stop();
  });

  test("a run that waits with its checks failed is a run that went wrong", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "Logs", text: "look", start: { days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" } })).id;
    const run = f.alpha.tasks.tick(86_400_000 + 10 * 3_600_000).opened[0];
    if (run === undefined) throw new Error("no run");
    for (let round = 0; round < 2; round += 1) {
      f.alpha.tasks.finishWork(run.id);
      f.alpha.tasks.checkFailed(run.id, "tests failed");
    }
    const state = f.alpha.tasks.get(run.id);
    const listed = (await f.api.listScheduled()).scheduled[0];
    expect(listed?.id).toBe(id);
    expect(state?.state).toBe("pending");
    expect(listed?.runs[0]?.failed).toBe(true);
    expect(listed?.failedCount).toBe(1);
    await f.stop();
  });
});
