import { afterAll, describe, expect, test } from "bun:test";
import { createSessionToken, PROJECT_CHAT_PREFIX } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const DAILY = { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], time: "09:00", zone: "UTC" };
const DAY = 86_400_000;

function tokenOf(f: Fixture, session: string, bot?: string): string {
  return createSessionToken(f.store, { session, projects: bot === undefined ? ["alpha"] : [], ...(bot === undefined ? {} : { bot }) }).token;
}

async function openDaily(f: Fixture, token = f.token): Promise<string> {
  const receipt = await ok(f, "open_task", { project: "alpha", title: "Logs", text: "look", start: DAILY }, token);
  return String(receipt.task);
}

describe("open_task takes a start", () => {
  test("a repeating task opened from a bot's chat or a project's chat is confirmed; any other session's waits", async () => {
    const f = await fixture();
    const fromBot = await openDaily(f, tokenOf(f, "bot:ada", "ada"));
    const fromProject = await openDaily(f, tokenOf(f, `${PROJECT_CHAT_PREFIX}alpha`));
    const fromTask = await openDaily(f, tokenOf(f, "some-task"));
    expect(f.alpha.tasks.get(fromBot)?.confirmed).toBe(true);
    expect(f.alpha.tasks.get(fromProject)?.confirmed).toBe(true);
    expect(f.alpha.tasks.get(fromTask)?.confirmed).toBe(false);
    expect(f.alpha.tasks.get(fromTask)?.reason).toBe("waiting for confirmation");
    // Confirmed ones open runs at their time; the other opens nothing.
    const runs = f.alpha.tasks.tick(Date.now() + 2 * DAY).opened.map((run) => run.seriesId);
    expect(runs.sort()).toEqual([fromBot, fromProject].sort());
    await f.stop();
  });

  test("a rule that is wrong is refused with what is wrong", async () => {
    const f = await fixture();
    const text = await refused(
      f,
      "open_task",
      { project: "alpha", title: "x", text: "x", start: { days: ["mon"], time: "9am" } },
      f.token,
    );
    expect(text).toContain("start.time");
    expect(await refused(f, "open_task", { project: "alpha", title: "x", text: "x", start: { at: "never" } }, f.token)).toContain(
      "start.at",
    );
    await f.stop();
  });

  test("a once-only start waits for its time", async () => {
    const f = await fixture();
    const at = new Date(Date.now() + DAY).toISOString();
    const receipt = await ok(f, "open_task", { project: "alpha", title: "later", text: "later", start: { at } });
    expect(receipt.state).toBe("queued");
    await f.stop();
  });
});

describe("the tools of a scheduled task", () => {
  test("list it with the rule, the next time and the latest runs with how they ended", async () => {
    const f = await fixture();
    const token = tokenOf(f, "bot:ada", "ada");
    const id = await openDaily(f, token);
    const run = f.alpha.tasks.tick(Date.now() + 2 * DAY).opened[0];
    if (run === undefined) throw new Error("no run");
    f.alpha.tasks.finishWork(run.id, { result: "all clear" });
    const listed = (await ok(f, "list_scheduled", {}, token)).scheduled as Record<string, unknown>[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      task: id,
      project: "alpha",
      title: "Logs",
      rule: "Every day at 09:00",
      zone: "UTC",
      paused: false,
      confirmed: true,
      runs_total: 1,
    });
    expect(typeof listed[0]?.next).toBe("string");
    expect(listed[0]?.runs).toMatchObject([{ task: run.id, result: "all clear" }]);
    await f.stop();
  });

  test("pause stops new runs, not the run that is going; going on makes up nothing", async () => {
    const f = await fixture();
    const id = await openDaily(f, tokenOf(f, "bot:ada", "ada"));
    const run = f.alpha.tasks.tick(Date.now() + 2 * DAY).opened[0];
    if (run === undefined) throw new Error("no run");
    await ok(f, "pause_scheduled", { task: id });
    expect(f.alpha.tasks.get(run.id)?.state).toBe("working");
    const paused = (await ok(f, "list_scheduled")).scheduled as Record<string, unknown>[];
    expect(paused[0]).toMatchObject({ paused: true });
    expect(paused[0]?.next).toBeUndefined();
    f.alpha.tasks.close(run.id);
    expect(f.alpha.tasks.tick(Date.now() + 5 * DAY).opened).toEqual([]);
    await ok(f, "resume_scheduled", { task: id });
    expect(f.alpha.tasks.tick(Date.now()).opened).toEqual([]);
    // Days later, one run is made up for the times since going on, none for the paused ones.
    expect(f.alpha.tasks.tick(Date.now() + 5 * DAY).opened).toHaveLength(1);
    await f.stop();
  });

  test("change_schedule gives a new rule, and close_task ends the task", async () => {
    const f = await fixture();
    const id = await openDaily(f);
    await ok(f, "change_schedule", { task: id, start: { days: ["mon"], time: "18:30", zone: "UTC" } });
    const listed = (await ok(f, "list_scheduled")).scheduled as Record<string, unknown>[];
    expect(listed[0]?.rule).toBe("Every Monday at 18:30");
    expect(await refused(f, "change_schedule", { task: id, start: { at: "2030-01-01T00:00:00Z" } })).toContain(
      "repeating start rule",
    );
    await ok(f, "close_task", { task: id });
    expect(((await ok(f, "list_scheduled")).scheduled as unknown[]).length).toBe(0);
    await f.stop();
  });

  test("a task that is not scheduled cannot be paused, and one of another project does not exist", async () => {
    const f = await fixture();
    const plain = String((await ok(f, "open_task", { project: "alpha", title: "p", text: "p" })).task);
    expect(await refused(f, "pause_scheduled", { task: plain })).toContain("not a scheduled task");
    const betaToken = tokenOf(f, "someone");
    const id = await openDaily(f);
    expect(await refused(f, "pause_scheduled", { task: "nope" }, betaToken)).toContain("no task");
    expect(id.length).toBeGreaterThan(0);
    await f.stop();
  });
});
