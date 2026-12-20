import { afterAll, describe, expect, test } from "bun:test";
import { cleanupTempRoots } from "../support.ts";
import { httpFixture } from "./http-support.ts";

afterAll(cleanupTempRoots);

const RULE = { days: [1, 2, 3, 4, 5], time: "18:30", zone: "UTC" };

describe("the scheduled tasks over HTTP", () => {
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

  test("a task that is not scheduled is refused", async () => {
    const f = await httpFixture();
    const id = (await f.api.openTask("alpha", { title: "p", text: "p" })).id;
    await expect(f.api.pauseTask(id)).rejects.toThrow();
    await f.stop();
  });
});
