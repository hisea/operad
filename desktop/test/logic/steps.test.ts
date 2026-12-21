import { expect, test } from "bun:test";
import type { TaskSummary } from "../../src/api/operad-api";
import { ago, barPulses, checkDuration, checksFailed, formatDuration, filterTasks, groupByState, shortModel, stepBars, TASKS_FILTERS, tasksTableColumns, visibleCheck } from "../../src/logic/steps";

const task = (id: string, state: TaskSummary["state"], extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  owner: { type: "project", id: "p" },
  state,
  queue: "default",
  chat: `c-${id}`,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

test("the four bars follow the state, the step, and check.passed (never reason words)", () => {
  expect(stepBars(task("a", "working", { step: "check" }))).toEqual(["done", "done", "now", "todo"]);
  expect(stepBars(task("a", "working", { step: "review" }))).toEqual(["done", "done", "done", "now"]);
  expect(stepBars(task("a", "working"))).toEqual(["now", "todo", "todo", "todo"]);
  expect(stepBars(task("a", "pending", { reason: "Waiting for acceptance" }))).toEqual(["done", "done", "done", "todo"]);
  // Reason text alone never marks check as failed; only check.passed === false does.
  expect(checksFailed(task("a", "pending", { reason: "Checks failed: a test" }))).toBe(false);
  expect(stepBars(task("a", "pending", { reason: "Checks failed: a test" }))).toEqual(["done", "done", "done", "todo"]);
  expect(checksFailed(task("a", "pending", { reason: "Waiting" }), { passed: false, current: true })).toBe(true);
  expect(stepBars(task("a", "pending", { reason: "Waiting" }), { passed: false, current: true })).toEqual(["done", "done", "bad", "todo"]);
  expect(stepBars(task("a", "pending", { reason: "Checks failed" }), { passed: true, current: true })).toEqual(["done", "done", "done", "todo"]);
  expect(stepBars(task("a", "done"))).toEqual(["done", "done", "done", "done"]);
  expect(stepBars(task("a", "queued"))).toEqual(["todo", "todo", "todo", "todo"]);
});

test("a task with no chain has a bar for each step the server says it has", () => {
  const bot = (state: TaskSummary["state"], extra: Partial<TaskSummary> = {}) => task("b", state, { steps: ["work"], ...extra });
  expect(stepBars(bot("queued"))).toEqual(["todo"]);
  expect(stepBars(bot("working", { step: "work" }))).toEqual(["now"]);
  // A check with no commands is a step with no bar: the last one stays current.
  expect(stepBars(bot("working", { step: "check" }))).toEqual(["now"]);
  expect(stepBars(bot("pending"))).toEqual(["done"]);
  expect(stepBars(bot("done"))).toEqual(["done"]);
  expect(stepBars(task("u", "working", { step: "check", steps: ["work", "merge"] }))).toEqual(["done", "now"]);
  expect(stepBars(task("u", "pending", { steps: ["work", "merge"] }))).toEqual(["done", "todo"]);
  expect(stepBars(task("c", "pending", { steps: ["work", "check"] }), { passed: false, current: true })).toEqual(["done", "bad"]);
  expect(stepBars(task("p", "working", { step: "prepare", steps: ["prepare", "work", "merge"] }))).toEqual(["now", "todo", "todo"]);
});

test("a review has one bar, following its state", () => {
  expect(stepBars(task("r", "working", { reviewOf: "t1", step: "work" }))).toEqual(["now"]);
  expect(stepBars(task("r", "pending", { reviewOf: "t1" }))).toEqual(["now"]);
  expect(stepBars(task("r", "pending", { reviewOf: "t1" }), { passed: false, current: true })).toEqual(["bad"]);
  expect(stepBars(task("r", "done", { reviewOf: "t1" }))).toEqual(["done"]);
  expect(stepBars(task("r", "queued", { reviewOf: "t1" }))).toEqual(["todo"]);
  expect(stepBars(task("r", "closed", { reviewOf: "t1" }))).toEqual(["todo"]);
});

test("the current bar pulses only while the task is working and not waiting for a person's answer", () => {
  const steps = ["prepare", "work", "check", "merge", "review"] as const;
  for (const step of steps) {
    expect(barPulses(task("a", "working", { step }))).toBe(true);
    expect(barPulses(task("a", "working", { step }), { asking: true })).toBe(false);
    expect(barPulses(task("a", "pending", { step }))).toBe(false);
    expect(barPulses(task("a", "pending", { step }), { asking: true })).toBe(false);
    expect(barPulses(task("a", "queued", { step }))).toBe(false);
    expect(barPulses(task("a", "done", { step }))).toBe(false);
    expect(barPulses(task("a", "closed", { step }))).toBe(false);
  }
  expect(barPulses(task("a", "working"))).toBe(true);
  expect(barPulses(task("a", "pending"), { asking: true })).toBe(false);
});

test("visibleCheck hides an earlier failed check while the task is working again", () => {
  const failed = { passed: false, current: true, reason: "test failed", logTail: "FAIL line 1" };
  const passed = { passed: true, current: true };
  expect(visibleCheck(task("a", "working", { step: "work" }), failed)).toBeUndefined();
  expect(visibleCheck(task("a", "working", { step: "check" }), failed)).toBeUndefined();
  expect(visibleCheck(task("a", "working", { step: "merge" }), passed)).toEqual(passed);
  expect(visibleCheck(task("a", "pending"), failed)).toEqual(failed);
  expect(visibleCheck(task("a", "pending"), passed)).toEqual(passed);
  expect(visibleCheck(task("a", "pending"), undefined)).toBeUndefined();
});

test("shortModel returns the part after the last slash", () => {
  expect(shortModel(undefined)).toBe("");
  expect(shortModel("")).toBe("");
  expect(shortModel("opus")).toBe("opus");
  expect(shortModel("anthropic/claude-opus-4")).toBe("claude-opus-4");
  expect(shortModel("openrouter/deepseek/deepseek-v4.1-flash")).toBe("deepseek-v4.1-flash");
});

test("tasksTableColumns drops model first, then id, to keep title >= 240px", () => {
  expect(tasksTableColumns(1120)).toEqual({ showModel: true, showId: true });
  expect(tasksTableColumns(740)).toEqual({ showModel: true, showId: true });
  expect(tasksTableColumns(739)).toEqual({ showModel: false, showId: true });
  expect(tasksTableColumns(584)).toEqual({ showModel: false, showId: true });
  expect(tasksTableColumns(583)).toEqual({ showModel: false, showId: false });
});

test("times are short", () => {
  const minute = 60_000;
  expect(ago(30 * minute, 28 * minute)).toBe("2m");
  expect(ago(0, 10)).toBe("0m");
  expect(ago(90 * minute, 0)).toBe("1h");
  expect(ago(50 * 60 * minute, 0)).toBe("2d");
});

test("the table groups by state: pending, working, queued, done, closed; newest first", () => {
  const groups = groupByState([
    task("q", "queued"),
    task("d", "done"),
    task("p1", "pending", { updatedAt: 1 }),
    task("p2", "pending", { updatedAt: 5 }),
    task("w", "working"),
  ]);
  expect(groups.map((group) => [group.state, group.tasks.map((one) => one.id)])).toEqual([
    ["pending", ["p2", "p1"]],
    ["working", ["w"]],
    ["queued", ["q"]],
    ["done", ["d"]],
  ]);
});

test("Tasks filters put Active first and exclude Done and Closed from Active", () => {
  expect(TASKS_FILTERS).toEqual(["active", "done", "closed"]);
  const all = [
    task("p", "pending"),
    task("w", "working"),
    task("q", "queued"),
    task("d", "done"),
    task("c", "closed"),
  ];
  expect(filterTasks(all, "active").map((one) => one.id)).toEqual(["p", "w", "q"]);
  expect(filterTasks(all, "done").map((one) => one.id)).toEqual(["d"]);
  expect(filterTasks(all, "closed").map((one) => one.id)).toEqual(["c"]);
  expect(filterTasks([task("d", "done"), task("c", "closed")], "active")).toEqual([]);
});

test("formatDuration is short: seconds, minutes and seconds, hours and minutes", () => {
  expect(formatDuration(0)).toBe("0s");
  expect(formatDuration(48_000)).toBe("48s");
  expect(formatDuration(228_000)).toBe("3m 48s");
  expect(formatDuration(3_720_000)).toBe("1h 2m");
});

test("checkDuration is the latest finished check link's length, and nothing when the detail cannot say", () => {
  const link = (number: number, kind: string, startedAt: number, endedAt?: number) => ({
    number,
    kind,
    state: "passed",
    startedAt,
    ...(endedAt === undefined ? {} : { endedAt }),
  });
  const links = [link(1, "code", 0, 10_000), link(2, "check", 20_000, 80_000), link(3, "code", 90_000, 100_000), link(4, "check", 110_000, 338_000), link(5, "check", 400_000)];
  // The latest check that ended is link 4 (3m 48s); link 5 is still running.
  expect(checkDuration({ links })).toBe("3m 48s");
  // A task opened before links existed: nothing is guessed.
  expect(checkDuration({})).toBeUndefined();
  expect(checkDuration(undefined)).toBeUndefined();
  expect(checkDuration({ links: [link(1, "code", 0, 10_000)] })).toBeUndefined();
  expect(checkDuration({ links: [link(1, "check", 50, 10)] })).toBeUndefined();
  // The check link's kind is the chain's command link.
  const chain = [{ kind: "tests", doer: "exec", changes: false, reviews: false }];
  expect(checkDuration({ chain, links: [link(1, "tests", 0, 5_000), link(2, "check", 0, 9_000)] })).toBe("5s");
});
