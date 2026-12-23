import { afterAll, describe, expect, test } from "bun:test";
import { createSessionToken } from "../../src/index.ts";
import { cleanupTempRoots } from "../support.ts";
import { fixture, ok, refused, type Fixture } from "./support.ts";

afterAll(cleanupTempRoots);

const DAILY = { days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], time: "09:00", zone: "UTC" };
const DAY = 86_400_000;
const START = Date.parse("2026-03-02T12:00:00Z");

/** A fixture whose tasks go by a clock the test moves. */
async function timed(): Promise<{ f: Fixture; now: { value: number } }> {
  const now = { value: START };
  return { f: await fixture({ clock: () => now.value }), now };
}

function tokenOf(f: Fixture, session: string, bot?: string): string {
  return createSessionToken(f.store, {
    session,
    projects: bot === undefined ? ["alpha"] : [],
    ...(bot === undefined ? {} : { bot }),
  }).token;
}

const botToken = (f: Fixture, bot: string): string => tokenOf(f, `bot:${bot}`, bot);

async function openDaily(f: Fixture, token = f.token): Promise<string> {
  const receipt = await ok(f, "open_task", { project: "alpha", title: "Logs", text: "look", start: DAILY }, token);
  return String(receipt.task);
}

async function openOwn(f: Fixture, bot: string, extra: Record<string, unknown> = {}): Promise<string> {
  const receipt = await ok(f, "open_task", { title: "Morning", text: "look", start: DAILY, ...extra }, botToken(f, bot));
  return String(receipt.task);
}

describe("open_task takes a start", () => {
  test("a repeating task opened from a bot's chat is confirmed; any other session's waits, also one named after a project", async () => {
    const { f, now } = await timed();
    const fromBot = await openDaily(f, botToken(f, "ada"));
    const fromProject = await openDaily(f, tokenOf(f, "project-alpha"));
    const fromTask = await openDaily(f, tokenOf(f, "some-task"));
    expect(f.alpha.tasks.get(fromBot)?.confirmed).toBe(true);
    expect(f.alpha.tasks.get(fromProject)?.confirmed).toBe(false);
    expect(f.alpha.tasks.get(fromTask)?.confirmed).toBe(false);
    expect(f.alpha.tasks.get(fromTask)?.reason).toBe("waiting for confirmation");
    // Confirmed ones open runs at their time; the other opens nothing.
    now.value = START + 2 * DAY;
    const runs = f.alpha.tasks.tick().opened.map((run) => run.seriesId);
    expect(runs).toEqual([fromBot]);
    await f.stop();
  });

  test("a rule that is wrong is refused with what is wrong", async () => {
    const { f } = await timed();
    expect(
      await refused(f, "open_task", { project: "alpha", title: "x", text: "x", start: { days: ["mon"], time: "9am" } }),
    ).toContain("start.time");
    expect(await refused(f, "open_task", { project: "alpha", title: "x", text: "x", start: { at: "never" } })).toContain(
      "start.at",
    );
    await f.stop();
  });

  test("a once-only start waits for its time and is listed with it", async () => {
    const { f } = await timed();
    const at = new Date(START + DAY).toISOString();
    const receipt = await ok(f, "open_task", { project: "alpha", title: "later", text: "later", start: { at } });
    expect(receipt.state).toBe("queued");
    const listed = (await ok(f, "list_scheduled")).scheduled as Record<string, unknown>[];
    expect(listed[0]).toMatchObject({ task: receipt.task, next: at, confirmed: true });
    await f.stop();
  });

  test("without a project, a person's session is told to name one", async () => {
    const { f } = await timed();
    expect(await refused(f, "open_task", { title: "x", text: "x" })).toContain("name the project");
    await f.stop();
  });
});

describe("a bot's own task", () => {
  test("is the bot's, in its folder with no checks to merge on, confirmed because the bot's chat asked", async () => {
    const { f, now } = await timed();
    const id = await openOwn(f, "ada");
    const task = f.home.get(id);
    expect(task?.owner).toEqual({ type: "bot", id: "ada" });
    expect(task?.rules.checks).toEqual([]);
    expect(task?.opener).toEqual({ type: "session", id: "bot:ada" });
    expect(task?.confirmed).toBe(true);
    now.value = START + 2 * DAY;
    const run = f.home.tick().opened[0];
    expect(run?.owner).toEqual({ type: "bot", id: "ada" });
    expect(run?.rules.checks).toEqual([]);
    await f.stop();
  });

  test("takes only title, text, start and model", async () => {
    const { f } = await timed();
    for (const extra of [{ checks: ["true"] }, { queue: "q" }, { after: ["t1"] }, { done: "checks" }]) {
      expect(await refused(f, "open_task", { title: "x", text: "x", ...extra }, botToken(f, "ada"))).toContain(
        "takes only title, text, start and model",
      );
    }
    await f.stop();
  });

  test("is listed, paused, gone on, changed and ended by its bot, and by no other bot", async () => {
    const { f } = await timed();
    const id = await openOwn(f, "ada");
    const ada = botToken(f, "ada");
    const bob = botToken(f, "bob");
    const listed = (await ok(f, "list_scheduled", {}, ada)).scheduled as Record<string, unknown>[];
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ task: id, bot: "ada", rule: "Every day at 09:00", paused: false });
    expect(((await ok(f, "list_scheduled", {}, bob)).scheduled as unknown[]).length).toBe(0);
    for (const tool of ["pause_scheduled", "resume_scheduled", "run_scheduled_now", "close_task"]) {
      expect(await refused(f, tool, { task: id }, bob)).toContain("no task");
    }
    expect(await refused(f, "change_schedule", { task: id, start: { days: ["mon"], time: "08:00" } }, bob)).toContain(
      "no task",
    );
    expect(f.home.get(id)?.paused).toBeUndefined();

    await ok(f, "pause_scheduled", { task: id }, ada);
    expect(f.home.get(id)?.paused).toBe(true);
    await ok(f, "resume_scheduled", { task: id }, ada);
    expect(f.home.get(id)?.paused).toBeUndefined();
    await ok(f, "change_schedule", { task: id, start: { days: ["mon"], time: "08:00", zone: "UTC" } }, ada);
    expect(((await ok(f, "list_scheduled", {}, ada)).scheduled as Record<string, unknown>[])[0]?.rule).toBe(
      "Every Monday at 08:00",
    );
    expect((await ok(f, "close_task", { task: id }, ada)).state).toBe("closed");
    expect(((await ok(f, "list_scheduled", {}, ada)).scheduled as unknown[]).length).toBe(0);
    await f.stop();
  });

  test("a bot manages the scheduled tasks it opened in a project, and no other session's", async () => {
    const { f } = await timed();
    const mine = await openDaily(f, botToken(f, "ada"));
    const bobs = await openDaily(f, botToken(f, "bob"));
    const leads = await openDaily(f);
    const ada = botToken(f, "ada");
    const listed = (await ok(f, "list_scheduled", {}, ada)).scheduled as Record<string, unknown>[];
    expect(listed.map((item) => item.task)).toEqual([mine]);
    await ok(f, "pause_scheduled", { task: mine }, ada);
    expect(await refused(f, "pause_scheduled", { task: bobs }, ada)).toContain("no task");
    expect(await refused(f, "pause_scheduled", { task: leads }, ada)).toContain("no task");
    // Ending one is the same: a bot closes the scheduled tasks it opened, not another bot's or a person's.
    expect(await refused(f, "close_task", { task: bobs }, ada)).toContain("no task");
    expect(await refused(f, "close_task", { task: leads }, ada)).toContain("no task");
    expect(f.alpha.tasks.get(bobs)?.state).toBe("queued");
    expect(f.alpha.tasks.get(leads)?.state).toBe("queued");
    expect((await ok(f, "close_task", { task: mine }, ada)).state).toBe("closed");
    expect(f.alpha.tasks.get(mine)?.paused).toBe(true);
    expect(f.alpha.tasks.get(bobs)?.paused).toBeUndefined();
    await f.stop();
  });
});

describe("a scheduled task a person opened", () => {
  test("a bot does not see it, and cannot pause, go on, change or end it, opened by another session or from the project's page", async () => {
    const { f } = await timed();
    const fromChat = await openDaily(f, tokenOf(f, "lead"));
    // What the project's page records for a task a person opens there.
    f.alpha.tasks.open(
      {
        id: "from-page",
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "project-alpha" },
        message: "look",
        title: "Page",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "calendar", days: [1], time: "09:00", zone: "UTC" } },
      },
      { confirmed: true },
    );
    const bot = botToken(f, "ada");
    expect(((await ok(f, "list_scheduled", {}, bot)).scheduled as unknown[]).length).toBe(0);
    for (const id of [fromChat, "from-page"]) {
      for (const tool of ["pause_scheduled", "resume_scheduled", "run_scheduled_now", "close_task"]) {
        expect(await refused(f, tool, { task: id }, bot)).toContain("no task");
      }
      expect(await refused(f, "change_schedule", { task: id, start: { days: ["tue"], time: "08:00" } }, bot)).toContain("no task");
      const task = f.alpha.tasks.get(id);
      expect(task?.paused).toBeUndefined();
      expect(task?.state).toBe("queued");
      expect(task?.rules.start).not.toMatchObject({ days: [2] });
    }
    // A session that leads the project still sees and manages them.
    const own = tokenOf(f, "lead");
    expect(((await ok(f, "list_scheduled", {}, own)).scheduled as unknown[]).length).toBe(2);
    await f.stop();
  });

  test("run now opens a run at once from a bot's chat and a leading session, keeps the next time, and is refused while the last run works", async () => {
    const { f } = await timed();
    const own = await openOwn(f, "ada");
    const ada = botToken(f, "ada");
    const before = f.home.get(own)?.repeatAfter;
    await ok(f, "run_scheduled_now", { task: own }, ada);
    const runs = f.home.list().filter((task) => task.seriesId === own);
    expect(runs).toHaveLength(1);
    expect(f.home.get(own)?.repeatAfter).toBe(before);
    expect(await refused(f, "run_scheduled_now", { task: own }, ada)).toContain("The last run is still working.");
    const chat = tokenOf(f, "lead");
    // A person's tasks, as the project's page opens them: confirmed.
    const opened = (id: string): string =>
      f.alpha.tasks.open(
        {
          id,
          owner: { type: "project", id: "alpha" },
          opener: { type: "chat", id: "project-alpha" },
          message: "look",
          title: id,
          rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "calendar", days: [1], time: "09:00", zone: "UTC" } },
        },
        { confirmed: true },
      ).id;
    const mine = opened("mine");
    await ok(f, "run_scheduled_now", { task: mine }, chat);
    expect(f.alpha.tasks.list().filter((task) => task.seriesId === mine)).toHaveLength(1);
    // A paused one runs now, and stays paused.
    const later = opened("later");
    await ok(f, "pause_scheduled", { task: later }, chat);
    await ok(f, "run_scheduled_now", { task: later }, chat);
    expect(f.alpha.tasks.get(later)?.paused).toBe(true);
    expect(f.alpha.tasks.list().filter((task) => task.seriesId === later)).toHaveLength(1);
    await f.stop();
  });

  test("a task that starts once is paused, gone on and given a new time by the one who opened it, and by no bot", async () => {
    const { f, now } = await timed();
    const at = new Date(START + DAY).toISOString();
    const id = String((await ok(f, "open_task", { project: "alpha", title: "later", text: "later", start: { at } })).task);
    const bot = botToken(f, "ada");
    expect(await refused(f, "pause_scheduled", { task: id }, bot)).toContain("no task");
    expect(await refused(f, "change_schedule", { task: id, start: { at } }, bot)).toContain("no task");
    await ok(f, "pause_scheduled", { task: id });
    expect(f.alpha.tasks.get(id)?.paused).toBe(true);
    now.value = START + 2 * DAY;
    f.alpha.tasks.tick();
    expect(f.alpha.tasks.get(id)?.state).toBe("queued");
    // Going on after its time has passed starts it at once.
    expect((await ok(f, "resume_scheduled", { task: id })).state).toBe("working");
    await f.stop();
  });

  test("a new time replaces the old one for a task that starts once", async () => {
    const { f, now } = await timed();
    const first = new Date(START + DAY).toISOString();
    const second = new Date(START + 3 * DAY).toISOString();
    const id = String((await ok(f, "open_task", { project: "alpha", title: "later", text: "later", start: { at: first } })).task);
    await ok(f, "change_schedule", { task: id, start: { at: second } });
    const listed = (await ok(f, "list_scheduled")).scheduled as Record<string, unknown>[];
    expect(listed[0]).toMatchObject({ task: id, next: second });
    now.value = START + 2 * DAY;
    f.alpha.tasks.tick();
    expect(f.alpha.tasks.get(id)?.state).toBe("queued");
    await f.stop();
  });
});

describe("the tools of a scheduled task", () => {
  test("list it with the rule, the next time and the latest runs with how they ended and their result", async () => {
    const { f, now } = await timed();
    const token = botToken(f, "ada");
    const id = await openDaily(f, token);
    now.value = START + 2 * DAY;
    const run = f.alpha.tasks.tick().opened[0];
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
      next: "2026-03-05T09:00:00.000Z",
      runs_total: 1,
    });
    expect(listed[0]?.runs).toMatchObject([{ task: run.id, result: "all clear" }]);
    await f.stop();
  });

  test("pause stops new runs, not the run that is going; going on makes up nothing", async () => {
    const { f, now } = await timed();
    const id = await openDaily(f, botToken(f, "ada"));
    now.value = START + 2 * DAY;
    const run = f.alpha.tasks.tick().opened[0];
    if (run === undefined) throw new Error("no run");
    await ok(f, "pause_scheduled", { task: id });
    expect(f.alpha.tasks.get(run.id)?.state).toBe("working");
    const paused = (await ok(f, "list_scheduled")).scheduled as Record<string, unknown>[];
    expect(paused[0]).toMatchObject({ paused: true });
    expect(paused[0]?.next).toBeUndefined();
    f.alpha.tasks.close(run.id);
    now.value = START + 5 * DAY;
    expect(f.alpha.tasks.tick().opened).toEqual([]);
    await ok(f, "resume_scheduled", { task: id });
    expect(f.alpha.tasks.tick().opened).toEqual([]);
    now.value = START + 6 * DAY;
    expect(f.alpha.tasks.tick().opened).toHaveLength(1);
    await f.stop();
  });

  test("change_schedule gives a new rule, and close_task ends the task", async () => {
    const { f } = await timed();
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

  test("an old interval rule is said in plain English", async () => {
    const { f } = await timed();
    f.alpha.tasks.open(
      {
        id: "old",
        owner: { type: "project", id: "alpha" },
        opener: { type: "session", id: "lead" },
        message: "often",
        rules: { queue: "default", checks: [], doneBy: "accept", start: { kind: "repeat", everyMs: 5_400_000 } },
      },
      { confirmed: true },
    );
    const listed = (await ok(f, "list_scheduled")).scheduled as Record<string, unknown>[];
    expect(listed[0]).toMatchObject({ task: "old", rule: "Every 90 minutes" });
    await f.stop();
  });

  test("a task that is not scheduled cannot be paused, and one that does not exist is refused", async () => {
    const { f } = await timed();
    const plain = String((await ok(f, "open_task", { project: "alpha", title: "p", text: "p" })).task);
    expect(await refused(f, "pause_scheduled", { task: plain })).toContain("not a scheduled task");
    expect(await refused(f, "pause_scheduled", { task: "nope" })).toContain("no task");
    await f.stop();
  });
});
