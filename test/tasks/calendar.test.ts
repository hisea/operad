import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  assertStart,
  calendarText,
  latestCalendarTime,
  listScheduled,
  nextStartTime,
  startDueAt,
  localZone,
  nextCalendarTime,
  openStore,
  openTasks,
  type CalendarRule,
  type Task,
  type TaskOwner,
  type Tasks,
  type TaskStart,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const iso = (text: string): number => Date.parse(text);
const NY = "America/New_York";

function rule(days: readonly number[], time: string, zone: string | null = NY): CalendarRule {
  return { days, time, ...(zone === null ? {} : { zone }) };
}
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

describe("a calendar rule gives the next time", () => {
  test("every day at a time in a zone", () => {
    const daily = rule(EVERY_DAY, "09:00");
    // 09:00 in New York on 2026-03-02 is 14:00 UTC (EST).
    expect(nextCalendarTime(daily, iso("2026-03-02T12:00:00Z"))).toBe(iso("2026-03-02T14:00:00Z"));
    // At the time itself the next one is tomorrow's.
    expect(nextCalendarTime(daily, iso("2026-03-02T14:00:00Z"))).toBe(iso("2026-03-03T14:00:00Z"));
    // The zone decides the day: Tokyo is a day ahead of New York at this moment.
    expect(nextCalendarTime(rule(EVERY_DAY, "09:00", "Asia/Tokyo"), iso("2026-03-02T12:00:00Z"))).toBe(
      iso("2026-03-03T00:00:00Z"),
    );
  });

  test("only the days named", () => {
    const weekdays = rule([1, 2, 3, 4, 5], "18:30");
    // Friday 2026-03-06 after 18:30 in New York: the next is Monday.
    expect(nextCalendarTime(weekdays, iso("2026-03-06T23:31:00Z"))).toBe(iso("2026-03-09T22:30:00Z"));
    const monday = rule([1], "08:00");
    expect(nextCalendarTime(monday, iso("2026-03-02T13:00:00Z"))).toBe(iso("2026-03-09T12:00:00Z"));
  });

  test("a rule without a zone uses the computer's", () => {
    const given = rule(EVERY_DAY, "09:00", null);
    const named = rule(EVERY_DAY, "09:00", localZone());
    const after = iso("2026-06-15T00:00:00Z");
    expect(nextCalendarTime(given, after)).toBe(nextCalendarTime(named, after));
  });

  test("a time the clock jumps over happens once, read with the offset before the jump", () => {
    const night = rule(EVERY_DAY, "02:30");
    // 2026-03-08: New York goes from 02:00 to 03:00. 02:30 does not exist; it runs at 03:30 EDT.
    expect(nextCalendarTime(night, iso("2026-03-08T06:00:00Z"))).toBe(iso("2026-03-08T07:30:00Z"));
    // Once: the run after it is the next day's 02:30 EDT, not another one that day.
    expect(nextCalendarTime(night, iso("2026-03-08T07:30:00Z"))).toBe(iso("2026-03-09T06:30:00Z"));
    // The day before is an ordinary 02:30 EST.
    expect(nextCalendarTime(night, iso("2026-03-07T00:00:00Z"))).toBe(iso("2026-03-07T07:30:00Z"));
  });

  test("a time that comes twice happens once, the first time", () => {
    const night = rule(EVERY_DAY, "01:30");
    // 2026-11-01: New York goes from 02:00 back to 01:00. 01:30 comes at 05:30Z (EDT) and at 06:30Z (EST).
    expect(nextCalendarTime(night, iso("2026-11-01T04:00:00Z"))).toBe(iso("2026-11-01T05:30:00Z"));
    // After the first one, the next is the following day's 01:30 EST, not the second 01:30.
    expect(nextCalendarTime(night, iso("2026-11-01T05:30:00Z"))).toBe(iso("2026-11-02T06:30:00Z"));
    // A time that comes only once is not changed: 09:00 that day is 14:00Z.
    expect(nextCalendarTime(rule(EVERY_DAY, "09:00"), iso("2026-11-01T08:00:00Z"))).toBe(
      iso("2026-11-01T14:00:00Z"),
    );
  });

  test("the time after the change keeps the wall time", () => {
    const daily = rule(EVERY_DAY, "09:00");
    // 09:00 EST is 14:00Z the day before the change and 13:00Z (EDT) the day after.
    expect(nextCalendarTime(daily, iso("2026-03-07T15:00:00Z"))).toBe(iso("2026-03-08T13:00:00Z"));
  });

  test("the latest time between two instants, none made up before it", () => {
    const daily = rule(EVERY_DAY, "09:00");
    const slept = latestCalendarTime(daily, iso("2026-03-02T14:00:00Z"), iso("2026-03-06T20:00:00Z"));
    expect(slept).toBe(iso("2026-03-06T14:00:00Z"));
    expect(latestCalendarTime(daily, iso("2026-03-02T14:00:00Z"), iso("2026-03-03T13:00:00Z"))).toBeUndefined();
  });

  test("a rule says what is wrong with it", () => {
    const bad = (value: unknown): string => {
      try {
        assertStart(value);
      } catch (error) {
        return error instanceof Error ? error.message : "";
      }
      return "";
    };
    expect(bad({ kind: "calendar", days: [], time: "09:00" })).toContain("start.days");
    expect(bad({ kind: "calendar", days: [8], time: "09:00" })).toContain("start.days");
    expect(bad({ kind: "calendar", days: [1, 1], time: "09:00" })).toContain("twice");
    expect(bad({ kind: "calendar", days: [1], time: "9am" })).toContain("start.time");
    expect(bad({ kind: "calendar", days: [1], time: "24:00" })).toContain("start.time");
    expect(bad({ kind: "calendar", days: [1], time: "09:00", zone: "Nowhere/City" })).toContain("start.zone");
    expect(bad({ kind: "calendar", days: [1], time: "09:00", zone: NY })).toBe("");
  });

  test("the words of a rule", () => {
    expect(calendarText(rule(EVERY_DAY, "09:00"))).toBe("Every day at 09:00");
    expect(calendarText(rule([1, 2, 3, 4, 5], "18:30"))).toBe("Weekdays at 18:30");
    expect(calendarText(rule([1], "08:00"))).toBe("Every Monday at 08:00");
  });
});

const PROJECT: TaskOwner = { type: "project", id: "p1" };
const BOT: TaskOwner = { type: "bot", id: "helper" };
const OPENER = { type: "chat", id: "c1" } as const;

interface Fixture {
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  readonly now: { value: number };
  readonly path: string;
  readonly reopen: () => Tasks;
}

async function setup(startAt: string): Promise<Fixture> {
  const path = join(await tempRoot(), "calendar.sqlite");
  const store = openStore({ path });
  const now = { value: iso(startAt) };
  let next = 1;
  const options = {
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    projectSettings: {
      defaultQueue: "default",
      queues: { default: { agents: ["fake"], places: 100 } },
    },
    agents: { agents: { fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 } } },
  };
  return { tasks: openTasks(options), store, now, path, reopen: () => openTasks(options) };
}

function openScheduled(
  tasks: Tasks,
  start: TaskStart,
  owner: TaskOwner = PROJECT,
  confirmed = true,
): Task {
  return tasks.open(
    {
      id: "report",
      owner,
      opener: OPENER,
      message: "look at the logs",
      title: "Logs",
      rules: { queue: "default", checks: [], doneBy: "accept", start },
    },
    confirmed ? { confirmed: true } : {},
  );
}

const DAILY: TaskStart = { kind: "calendar", days: EVERY_DAY, time: "09:00", zone: NY };

describe("a scheduled task opens a run at each time of its rule", () => {
  test("a person's chat confirms it; any other opener leaves it waiting for confirmation", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      const waiting = openScheduled(tasks, DAILY, PROJECT, false);
      expect(waiting.confirmed).toBe(false);
      expect(waiting.reason).toBe("waiting for confirmation");
      tasks.close("report");
      const sure = tasks.open(
        {
          id: "sure",
          owner: PROJECT,
          opener: OPENER,
          message: "go",
          rules: { queue: "default", checks: [], doneBy: "accept", start: DAILY },
        },
        { confirmed: true },
      );
      expect(sure.confirmed).toBe(true);
      now.value = iso("2026-03-02T14:00:00Z");
      expect(tasks.tick().opened).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("opens one run at its time, not before", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T13:59:00Z");
      expect(tasks.tick().opened).toEqual([]);
      now.value = iso("2026-03-02T14:00:00Z");
      const fired = tasks.tick();
      expect(fired.opened).toHaveLength(1);
      expect(fired.opened[0]?.seriesId).toBe("report");
      expect(fired.opened[0]?.rules.start).toBeUndefined();
      expect(tasks.tick().opened).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("times missed while the computer slept are made up with one run", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      // Asleep from the morning of the 2nd to the afternoon of the 6th: four times passed.
      now.value = iso("2026-03-06T20:00:00Z");
      const fired = tasks.tick();
      expect(fired.opened).toHaveLength(1);
      expect(fired.skipped).toEqual([]);
      expect(tasks.list().filter((task) => task.seriesId === "report")).toHaveLength(1);
      expect(tasks.get("report")?.repeatAfter).toBe(iso("2026-03-06T14:00:00Z"));
      now.value = iso("2026-03-06T21:00:00Z");
      expect(tasks.tick().opened).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a run that has not ended makes the next time be skipped, in one line", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T14:00:00Z");
      tasks.tick();
      now.value = iso("2026-03-03T14:00:00Z");
      const skipped = tasks.tick();
      expect(skipped.opened).toEqual([]);
      expect(skipped.skipped).toHaveLength(1);
      expect(skipped.lines).toHaveLength(1);
      expect(skipped.lines[0]?.includes("\n")).toBe(false);
      expect(tasks.get("report")?.lastSkip).toBe(skipped.lines[0]);
    } finally {
      store.close();
    }
  });

  test("the daylight saving days: a time that does not exist runs once, one that comes twice runs once", async () => {
    const runsOf = async (start: string, time: string, until: string): Promise<string[]> => {
      const { tasks, store, now } = await setup(start);
      try {
        openScheduled(tasks, { kind: "calendar", days: EVERY_DAY, time, zone: NY });
        const seen: string[] = [];
        // Step the clock in half hours; end each run as it opens so none is skipped.
        for (let at = iso(start); at <= iso(until); at += 30 * 60_000) {
          now.value = at;
          for (const run of tasks.tick().opened) {
            seen.push(new Date(at).toISOString());
            tasks.close(run.id);
          }
        }
        return seen;
      } finally {
        store.close();
      }
    };
    expect(await runsOf("2026-03-07T12:00:00Z", "02:30", "2026-03-10T12:00:00Z")).toEqual([
      "2026-03-08T07:30:00.000Z",
      "2026-03-09T06:30:00.000Z",
      "2026-03-10T06:30:00.000Z",
    ]);
    expect(await runsOf("2026-10-31T12:00:00Z", "01:30", "2026-11-03T12:00:00Z")).toEqual([
      "2026-11-01T05:30:00.000Z",
      "2026-11-02T06:30:00.000Z",
      "2026-11-03T06:30:00.000Z",
    ]);
  });

  test("pausing opens nothing and stops no run that is going; going on does not make up missed times", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T14:00:00Z");
      const run = tasks.tick().opened[0];
      if (run === undefined) throw new Error("no run");
      const paused = tasks.pause("report");
      expect(paused.paused).toBe(true);
      expect(paused.reason).toBe("paused");
      expect(tasks.get(run.id)?.state).toBe("working");
      tasks.close(run.id);
      now.value = iso("2026-03-05T20:00:00Z");
      expect(tasks.tick().opened).toEqual([]);
      const resumed = tasks.resume("report");
      expect(resumed.paused).toBeUndefined();
      expect(tasks.tick().opened).toEqual([]);
      now.value = iso("2026-03-06T14:00:00Z");
      expect(tasks.tick().opened).toHaveLength(1);
      expect(tasks.list().filter((task) => task.seriesId === "report")).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  test("the time can be changed, and a task that ends keeps every run", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T14:00:00Z");
      const first = tasks.tick().opened[0];
      if (first === undefined) throw new Error("no run");
      tasks.close(first.id);
      // 2026-03-02 is a Monday; 18:30 EST is 23:30Z.
      now.value = iso("2026-03-02T15:00:00Z");
      const changed = tasks.reschedule("report", { kind: "calendar", days: [1], time: "18:30", zone: NY });
      expect(changed.reason).toBe(`next at ${iso("2026-03-02T23:30:00Z")}`);
      now.value = iso("2026-03-02T23:29:00Z");
      expect(tasks.tick().opened).toEqual([]);
      now.value = iso("2026-03-02T23:30:00Z");
      const second = tasks.tick().opened[0];
      if (second === undefined) throw new Error("no second run");
      tasks.close(second.id);
      expect(tasks.close("report").state).toBe("closed");
      now.value = iso("2026-03-20T00:00:00Z");
      expect(tasks.tick().opened).toEqual([]);
      const kept = tasks.list().filter((task) => task.seriesId === "report");
      expect(kept.map((task) => task.id).sort()).toEqual([first.id, second.id].sort());
      expect(kept.every((task) => task.state === "closed")).toBe(true);
    } finally {
      store.close();
    }
  });

  test("a new time earlier than now does not open a run for a time that had passed", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      // 15:00Z is after 09:00 EST (14:00Z) today: the new time already passed.
      now.value = iso("2026-03-02T15:00:00Z");
      const changed = tasks.reschedule("report", { kind: "calendar", days: EVERY_DAY, time: "08:00", zone: NY });
      expect(changed.reason).toBe(`next at ${iso("2026-03-03T13:00:00Z")}`);
      expect(tasks.tick().opened).toEqual([]);
      now.value = iso("2026-03-03T13:00:00Z");
      expect(tasks.tick().opened).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("a new time later today, or in another zone, counts from now too", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T15:00:00Z");
      // 18:00 in New York is 23:00Z the same day.
      tasks.reschedule("report", { kind: "calendar", days: EVERY_DAY, time: "18:00", zone: NY });
      expect(listScheduled(tasks.list())[0]?.next).toBe(iso("2026-03-02T23:00:00Z"));
      now.value = iso("2026-03-02T22:59:00Z");
      expect(tasks.tick().opened).toEqual([]);
      now.value = iso("2026-03-02T23:00:00Z");
      expect(tasks.tick().opened).toHaveLength(1);
    } finally {
      store.close();
    }
    const other = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(other.tasks, DAILY);
      other.now.value = iso("2026-03-02T15:00:00Z");
      // 09:00 in Tokyo is 00:00Z the next day: later than now.
      other.tasks.reschedule("report", { kind: "calendar", days: EVERY_DAY, time: "09:00", zone: "Asia/Tokyo" });
      expect(listScheduled(other.tasks.list())[0]?.next).toBe(iso("2026-03-03T00:00:00Z"));
      // 23:00 in Tokyo was 14:00Z today, already past: the next is tomorrow's, nothing runs for today's.
      other.tasks.reschedule("report", { kind: "calendar", days: EVERY_DAY, time: "23:00", zone: "Asia/Tokyo" });
      expect(listScheduled(other.tasks.list())[0]?.next).toBe(iso("2026-03-03T14:00:00Z"));
      expect(other.tasks.tick().opened).toEqual([]);
    } finally {
      other.store.close();
    }
  });

  test("the listed next time is the time the scheduler fires, for each kind of rule", async () => {
    const starts = (from: number): readonly TaskStart[] => [
      DAILY,
      { kind: "at", at: from + 3 * 3_600_000 },
      { kind: "repeat", everyMs: 5_400_000, from: from + 3_600_000 },
    ];
    for (const index of [0, 1, 2]) {
      const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
      try {
        const start = starts(now.value)[index];
        if (start === undefined) throw new Error("no rule");
        openScheduled(tasks, start);
        const fires = (): number => tasks.list().filter((task) => task.id !== "report").length;
        const rounds = start.kind === "at" ? 1 : 3;
        for (let round = 0; round < rounds; round += 1) {
          const next = listScheduled(tasks.list())[0]?.next;
          if (next === undefined) throw new Error("no next time");
          now.value = next - 1;
          tasks.tick();
          const before = start.kind === "at" ? tasks.get("report")?.state : fires();
          expect(before).toBe(start.kind === "at" ? "queued" : round);
          now.value = next;
          const fired = tasks.tick();
          if (start.kind === "at") {
            expect(tasks.get("report")?.state).toBe("working");
          } else {
            expect(fired.opened).toHaveLength(1);
            for (const run of fired.opened) tasks.close(run.id);
          }
        }
      } finally {
        store.close();
      }
    }
  });

  test("the time a start is due goes through the same function for every kind of rule", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      const calendar = openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T14:00:00Z");
      tasks.tick();
      const after = tasks.get(calendar.id);
      if (after === undefined) throw new Error("no task");
      // After a run the next time is tomorrow's, not the first one again.
      expect(startDueAt(after)).toBe(iso("2026-03-03T14:00:00Z"));
      expect(startDueAt(after)).toBe(nextStartTime(after));
      const once = { ...after, repeatAfter: undefined, rules: { ...after.rules, start: { kind: "at", at: 7 } as const } };
      expect(startDueAt(once)).toBe(7);
      const every = { ...after, repeatAfter: 5_000, rules: { ...after.rules, start: { kind: "repeat", everyMs: 1_000, from: 0 } as const } };
      expect(startDueAt(every)).toBe(6_000);
    } finally {
      store.close();
    }
  });

  test("the latest runs carry the result they ended with", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T14:00:00Z");
      const run = tasks.tick().opened[0];
      if (run === undefined) throw new Error("no run");
      tasks.finishWork(run.id, { result: "all clear" });
      const view = listScheduled(tasks.list())[0];
      expect(view?.runs[0]).toMatchObject({ id: run.id, result: "all clear" });
    } finally {
      store.close();
    }
  });

  test("a task that is not scheduled cannot be paused or given a time", async () => {
    const { tasks, store } = await setup("2026-03-02T12:00:00Z");
    try {
      tasks.open({
        id: "plain",
        owner: PROJECT,
        opener: OPENER,
        message: "once",
        rules: { queue: "default", checks: [], doneBy: "accept" },
      });
      expect(() => tasks.pause("plain")).toThrow("not a scheduled task");
      expect(() => tasks.reschedule("plain", DAILY)).toThrow("not a scheduled task");
      openScheduled(tasks, DAILY);
      expect(() => tasks.reschedule("report", { kind: "at", at: 5 })).toThrow("repeating start rule");
    } finally {
      store.close();
    }
  });

  test("the list shows the rule, the next time and the latest runs with how they ended", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      now.value = iso("2026-03-02T14:00:00Z");
      const run = tasks.tick().opened[0];
      if (run === undefined) throw new Error("no run");
      tasks.close(run.id);
      const view = listScheduled(tasks.list())[0];
      expect(view?.id).toBe("report");
      expect(view?.rule).toBe("Every day at 09:00");
      expect(view?.paused).toBe(false);
      expect(view?.next).toBe(iso("2026-03-03T14:00:00Z"));
      expect(view?.runCount).toBe(1);
      expect(view?.runs[0]).toMatchObject({ id: run.id, state: "closed" });
      tasks.pause("report");
      const paused = listScheduled(tasks.list())[0];
      expect(paused?.paused).toBe(true);
      expect(paused?.next).toBeUndefined();
      tasks.close("report");
      expect(listScheduled(tasks.list())).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("a bot's scheduled task opens runs for the bot, with no checks to merge on", async () => {
    const { tasks, store, now } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY, BOT);
      now.value = iso("2026-03-02T14:00:00Z");
      const run = tasks.tick().opened[0];
      expect(run?.owner).toEqual(BOT);
      expect(run?.rules.checks).toEqual([]);
    } finally {
      store.close();
    }
  });

  test("stored tasks, an interval rule and a calendar rule, load again and run", async () => {
    const { tasks, store, now, reopen } = await setup("2026-03-02T12:00:00Z");
    try {
      openScheduled(tasks, DAILY);
      tasks.open(
        {
          id: "every",
          owner: PROJECT,
          opener: OPENER,
          message: "often",
          rules: {
            queue: "default",
            checks: [],
            doneBy: "accept",
            start: { kind: "repeat", everyMs: 1_000, from: now.value },
          },
        },
        { confirmed: true },
      );
      const again = reopen();
      expect(again.get("report")?.rules.start).toEqual(DAILY);
      expect(again.get("every")?.rules.start).toEqual({ kind: "repeat", everyMs: 1_000, from: now.value });
      now.value = iso("2026-03-02T14:00:00Z");
      const fired = again.tick().opened.map((task) => task.seriesId).sort();
      expect(fired).toEqual(["every", "report"]);
    } finally {
      store.close();
    }
  });
});
