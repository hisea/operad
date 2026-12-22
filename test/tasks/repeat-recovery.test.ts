import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, openTasks, type Store, type Task, type Tasks, type TaskStart } from "../../src/index.ts";
import { readTask, saveTask } from "../../src/tasks/persistence.ts";
import { assertStart, nextRepeatTime } from "../../src/tasks/rules.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;
const MINUTE = 60_000;

/** A store that counts the calls made to it, and refuses a write of one task's row when told to. */
function watched(inner: Store): { readonly store: Store; readonly control: { calls: number; refuse?: string | undefined } } {
  const control: { calls: number; refuse?: string | undefined } = { calls: 0 };
  const store = new Proxy(inner, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown => {
        control.calls += 1;
        const first = args[0];
        if (
          key === "putMany" &&
          Array.isArray(first) &&
          first.some((write: { type: string; id: string }) => write.type === "task" && write.id === control.refuse)
        ) {
          control.refuse = undefined;
          throw new Error("disk full");
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
  return { store, control };
}

interface World {
  readonly now: { value: number };
  tasks: Tasks;
  store: Store;
  control: { calls: number; refuse?: string | undefined };
  /** The server stops and starts again on the same store. */
  restart(): void;
}

async function world(start = 1_000): Promise<World> {
  const path = join(await tempRoot(), "recovery.sqlite");
  const now = { value: start };
  let next = 1;
  const open = () => {
    const made = watched(openStore({ path }));
    const tasks = openTasks({
      store: made.store,
      clock: () => now.value,
      newId: () => `t${next++}`,
      projectSettings: { defaultQueue: "default", queues: { default: { agents: ["fake"], places: 100 } } },
      agents: { agents: { fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 } } },
    });
    return { ...made, tasks };
  };
  const made: World = {
    ...open(),
    now,
    restart() {
      made.store.close();
      Object.assign(made, open());
    },
  };
  return made;
}

function repeat(made: World, id: string, start: TaskStart): void {
  made.tasks.open(
    { id, owner: PROJECT, opener: OPENER, message: "run the report", rules: { queue: "default", start } },
    { confirmed: true },
  );
}

const EVERY_TEN: TaskStart = { kind: "repeat", everyMs: 10_000, from: 10_000 };

function template(made: World, id = "report"): Task {
  const task = made.tasks.get(id);
  if (task === undefined) throw new Error(`no task ${id}`);
  return task;
}

function runs(made: World, id = "report"): readonly Task[] {
  return made.tasks.list().filter((task) => task.seriesId === id);
}

/** Opens one run and then puts the template back as it was: what two separate writes left when the server stopped between them. */
function openUnrecorded(made: World, open: () => void): Task {
  const before = readTask(made.store, "report");
  if (before === undefined) throw new Error("no template");
  const known = new Set(runs(made).map((run) => run.id));
  open();
  const run = runs(made).find((item) => !known.has(item.id));
  if (run === undefined) throw new Error("no run opened");
  saveTask(made.store, before, "test:unrecorded");
  return run;
}

describe("a run and its template are saved in one write", () => {
  test("a write that fails at a due time opens nothing, and the line that says so is true", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 10_000;
    made.control.refuse = "report";
    const tick = made.tasks.fireRepeats();
    expect(tick.opened).toEqual([]);
    expect(tick.lines).toEqual(["could not open repeat at 10000: disk full"]);
    made.restart();
    expect(runs(made)).toEqual([]);
    expect(template(made).lastRunId).toBeUndefined();
    made.store.close();
  });

  test("a write that fails for run now opens nothing", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.control.refuse = "report";
    expect(() => made.tasks.runNow("report")).toThrow("disk full");
    made.restart();
    expect(runs(made)).toEqual([]);
    expect(template(made).lastRunId).toBeUndefined();
    made.store.close();
  });
});

describe("a store that holds a run its template did not record", () => {
  test("no third run opens after a restart, and the next due time still opens one", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 10_000;
    const first = made.tasks.fireRepeats().opened[0];
    if (first === undefined) throw new Error("no first run");
    made.tasks.close(first.id);
    made.now.value = 20_000;
    const lost = openUnrecorded(made, () => made.tasks.fireRepeats());
    expect(template(made).lastRunId).toBe(first.id);

    made.restart();
    made.now.value = 20_500;
    const tick = made.tasks.fireRepeats();
    expect(tick.opened).toEqual([]);
    expect(tick.skipped).toEqual([]);
    expect(template(made)).toMatchObject({ lastRunId: lost.id, repeatAfter: 20_000, reason: "next at 30000" });
    expect(() => made.tasks.runNow("report")).toThrow("The last run is still working.");

    made.tasks.close(lost.id);
    made.now.value = 30_000;
    expect(made.tasks.fireRepeats().opened).toHaveLength(1);
    expect(runs(made)).toHaveLength(3);
    made.store.close();
  });

  test("the time a lost run was opened for is not opened again once that run has ended", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 10_000;
    const lost = openUnrecorded(made, () => made.tasks.fireRepeats());
    made.tasks.close(lost.id);
    made.restart();
    expect(made.tasks.fireRepeats().opened).toEqual([]);
    expect(template(made).repeatAfter).toBe(10_000);
    made.now.value = 20_000;
    expect(made.tasks.fireRepeats().opened).toHaveLength(1);
    made.store.close();
  });

  test("a time that came due after the lost run is skipped while it works, counted without the lost run's own", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 10_000;
    openUnrecorded(made, () => made.tasks.fireRepeats());
    made.restart();
    made.now.value = 30_000;
    const tick = made.tasks.fireRepeats();
    expect(tick.opened).toEqual([]);
    expect(tick.skipped[0]?.line).toBe("skipped 2 times, next at 40000");
    made.store.close();
  });

  test("a lost run of run now does not take the next due time", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 4_000;
    const lost = openUnrecorded(made, () => made.tasks.runNow("report"));
    made.tasks.close(lost.id);
    made.restart();
    made.now.value = 10_000;
    expect(made.tasks.fireRepeats().opened).toHaveLength(1);
    made.store.close();
  });

  test("run now keeps what the lost run had covered", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 10_000;
    const lost = openUnrecorded(made, () => made.tasks.fireRepeats());
    made.tasks.close(lost.id);
    made.restart();
    const again = made.tasks.runNow("report");
    made.tasks.close(again.id);
    expect(template(made).repeatAfter).toBe(10_000);
    expect(made.tasks.fireRepeats().opened).toEqual([]);
    made.store.close();
  });
});

describe("run now over a lost run", () => {
  test("says the next time as it stands after the record is repaired", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    made.now.value = 10_000;
    const lost = openUnrecorded(made, () => made.tasks.fireRepeats());
    made.tasks.close(lost.id);
    made.restart();
    expect(template(made).reason).toBe("next at 10000");
    made.tasks.runNow("report");
    expect(template(made)).toMatchObject({ repeatAfter: 10_000, reason: "next at 20000" });
    made.store.close();
  });
});

describe("the computer's clock was set back", () => {
  /** Ticks at a time, ends what opened and answers how many did. */
  const tickAt = (made: World, at: number): number => {
    made.now.value = at;
    const opened = made.tasks.fireRepeats().opened;
    for (const run of opened) made.tasks.close(run.id);
    return opened.length;
  };

  test("times that had no run of their own open one, and one that had does not open again", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    expect(tickAt(made, 10_000)).toBe(1);
    // A wrong clock: one run for 50000.
    expect(tickAt(made, 50_000)).toBe(1);
    expect(tickAt(made, 5_000)).toBe(0);
    expect(template(made).reason).toBe("next at 10000");
    expect([10_000, 20_000, 30_000, 40_000, 50_000, 60_000].map((at) => tickAt(made, at))).toEqual([0, 1, 1, 1, 0, 1]);
    made.store.close();
  });

  test("a calendar rule goes on in the same way, and a task made under the wrong clock starts", async () => {
    const day = 86_400_000;
    const noon = Date.parse("2026-03-02T12:00:00Z");
    const nine = noon - 3 * 3_600_000;
    const made = await world(noon + 10 * day);
    repeat(made, "report", { kind: "calendar", days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" });
    expect(tickAt(made, noon)).toBe(0);
    expect(tickAt(made, nine + day)).toBe(1);
    expect(tickAt(made, noon + 20 * day)).toBe(1);
    expect(tickAt(made, noon + day)).toBe(0);
    expect(tickAt(made, nine + 2 * day)).toBe(1);
    expect(tickAt(made, nine + 20 * day)).toBe(0);
    made.store.close();
  });

  test("an interval that counts from a task made under the wrong clock goes on at the right one", async () => {
    const made = await world(100 * MINUTE);
    repeat(made, "report", { kind: "repeat", everyMs: MINUTE });
    expect(tickAt(made, 10 * MINUTE)).toBe(0);
    expect(tickAt(made, 11 * MINUTE)).toBe(1);
    made.store.close();
  });

  for (const [name, back, expected] of [
    ["before every due time", 5_000, [1, 1, 0, 1]],
    ["among the due times it covered", 15_000, [0, 1, 0, 1]],
  ] as const) {
    test(`a run its template did not record, the clock set back ${name}: its own time is not opened again`, async () => {
      const made = await world();
      repeat(made, "report", EVERY_TEN);
      made.now.value = 30_000;
      const lost = openUnrecorded(made, () => made.tasks.fireRepeats());
      // As an older server stored it, without the time it was opened for.
      saveTask(made.store, { ...lost, repeatTime: undefined }, "test:old");
      made.tasks.close(lost.id);
      const updated = made.tasks.get(lost.id)?.updatedAt;
      made.restart();
      expect(tickAt(made, back)).toBe(0);
      expect(template(made).lastRunId).toBe(lost.id);
      expect(made.tasks.get(lost.id)?.updatedAt).toBe(updated);
      expect([Math.max(10_000, back), 20_000, 30_000, 40_000].map((at) => tickAt(made, at))).toEqual([...expected]);
      made.store.close();
    });
  }

  test("a run stored before runs kept their due time does not open again, on time or late", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    expect(tickAt(made, 10_000)).toBe(1);
    expect(tickAt(made, 34_000)).toBe(1);
    for (const run of runs(made)) saveTask(made.store, { ...run, repeatTime: undefined }, "test:old");
    made.restart();
    expect(tickAt(made, 5_000)).toBe(0);
    expect([10_000, 20_000, 30_000, 40_000].map((at) => tickAt(made, at))).toEqual([0, 1, 0, 1]);
    made.store.close();
  });

  test("a run now does not take the due time before it", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    expect(tickAt(made, 10_000)).toBe(1);
    // The time 20000 is passed over while the run works.
    made.now.value = 12_000;
    const working = made.tasks.runNow("report");
    expect(tickAt(made, 20_000)).toBe(0);
    made.tasks.close(working.id);
    made.now.value = 24_000;
    made.tasks.close(made.tasks.runNow("report").id);
    made.restart();
    expect(tickAt(made, 5_000)).toBe(0);
    expect([10_000, 20_000].map((at) => tickAt(made, at))).toEqual([0, 1]);
    made.store.close();
  });

  test("no second run opens, by its time or by run now, while one works", async () => {
    const made = await world();
    repeat(made, "report", EVERY_TEN);
    expect(tickAt(made, 50_000)).toBe(1);
    made.now.value = 5_000;
    made.tasks.fireRepeats();
    const working = made.tasks.runNow("report");
    expect(() => made.tasks.runNow("report")).toThrow("The last run is still working.");
    expect(tickAt(made, 10_000)).toBe(0);
    expect(runs(made).filter((run) => run.state !== "closed").map((run) => run.id)).toEqual([working.id]);
    made.store.close();
  });
});

describe("interval rules", () => {
  test("only a positive safe integer makes a rule", () => {
    for (const everyMs of [0, -1, 0.0001, 1.5, 2 ** 53, Number.POSITIVE_INFINITY, Number.NaN]) {
      expect(() => assertStart({ kind: "repeat", everyMs })).toThrow("start.everyMs must be a positive whole number");
    }
    expect(() => assertStart({ kind: "repeat", everyMs: 1 })).not.toThrow();
  });

  test("the next time is after the one given, whatever the interval", () => {
    const at = 1_800_000_000_000;
    for (const everyMs of [0.0001, 0, -5]) {
      const task = { createdAt: 0, rules: { after: [], queue: "q", checks: [], doneBy: "accept" as const, openerAuthorised: false, start: { kind: "repeat" as const, everyMs, from: 0 } } };
      expect(nextRepeatTime(task, at)).toBeGreaterThan(at);
    }
  });

  test("a stored rule that cannot be followed says so and holds nothing else up", async () => {
    const at = 1_800_000_000_000;
    const made = await world(at);
    repeat(made, "bad", { kind: "repeat", everyMs: 1_000 });
    repeat(made, "report", { kind: "repeat", everyMs: 1_000 });
    const stored = template(made, "bad");
    saveTask(made.store, { ...stored, rules: { ...stored.rules, start: { kind: "repeat", everyMs: 0.0001 } } }, "test:old");
    made.restart();

    const tick = made.tasks.tick();
    expect(tick.opened.map((run) => run.seriesId)).toEqual(["report"]);
    expect(runs(made, "bad")).toEqual([]);
    expect(template(made, "bad").reason).toBe("could not open repeat: start.everyMs must be a positive whole number");
    expect(made.tasks.canStart("bad").ok).toBe(false);
    made.store.close();
  });

  test("a year of missed minutes makes one run in as many steps as one missed minute", async () => {
    const steps = async (missed: number): Promise<number> => {
      const made = await world(MINUTE);
      repeat(made, "report", { kind: "repeat", everyMs: MINUTE, from: MINUTE });
      const first = made.tasks.fireRepeats().opened[0];
      if (first === undefined) throw new Error("no first run");
      made.tasks.close(first.id);
      made.now.value = MINUTE * (1 + missed);
      made.control.calls = 0;
      const tick = made.tasks.fireRepeats();
      const calls = made.control.calls;
      expect(tick.opened).toHaveLength(1);
      expect(tick.skipped).toEqual([]);
      expect(template(made).repeatAfter).toBe(made.now.value);
      made.store.close();
      return calls;
    };
    expect(await steps(365 * 24 * 60)).toBe(await steps(1));
  });
});
