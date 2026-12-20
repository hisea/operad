import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, openWaitHandleCount } from "../../src/index.ts";
import { caseBudget, fileExists, joinFailures } from "./case-budget.ts";
import { until } from "./runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

// The message a promise fails with, taken without waiting, so the test can move the clock first.
function failureOf(wait: Promise<unknown>): Promise<string> {
  return wait.then(
    () => "did not fail",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
}

test("a wait that never comes ends when the clock passes the deadline, names its case and step, and leaves nothing open", async () => {
  const root = await tempRoot();
  const store = openStore({ path: join(root, "store.sqlite") });
  let listeners = 0;
  const watch = store.watch.bind(store);
  store.watch = (listener) => {
    listeners += 1;
    const stop = watch(listener);
    return () => {
      listeners -= 1;
      stop();
    };
  };
  try {
    const clock = manualClock();
    const file = join(root, "never");

    const fileCase = caseBudget("a file", { bodyMs: 1000, cleanupMs: 500, clock });
    const fileStep = fileCase.step("the file appears", (signal) => fileExists(file, signal));
    const fileResult = failureOf(fileStep);
    expect(openWaitHandleCount()).toBe(2);
    clock.advance(1000);
    expect(await fileResult).toBe('case "a file" is stuck: the file appears');
    // The abort let go of the watcher and timer; nothing waits for the 100 ms look.
    expect(openWaitHandleCount()).toBe(0);
    fileCase.end();

    const taskCase = caseBudget("a task", { bodyMs: 1000, cleanupMs: 500, clock });
    const taskStep = taskCase.step("the task is full", (signal) =>
      until(store, () => undefined, () => true, signal),
    );
    const taskResult = failureOf(taskStep);
    expect(listeners).toBe(1);
    clock.advance(1000);
    expect(await taskResult).toBe('case "a task" is stuck: the task is full');
    expect(listeners).toBe(0);

    // A body step after the deadline gives up at once with the first error.
    await expect(taskCase.step("later", () => Promise.resolve(1))).rejects.toThrow(
      'case "a task" is stuck: the task is full',
    );

    // The cleanup still runs after the deadline, and has a window of its own.
    expect(await taskCase.cleanup("the runs end", () => Promise.resolve("ended"))).toBe("ended");
    const hung = failureOf(
      taskCase.cleanup("the runs end", () => new Promise<never>(() => undefined)),
    );
    clock.advance(500);
    expect(await hung).toBe('case "a task" cleanup is stuck: the runs end');
    taskCase.end();
    expect(clock.pending).toBe(0);
  } finally {
    store.close();
  }
});

test("a body wait past its deadline and a cleanup past its window end in one error: the body step first, the cleanup step after, the first error as cause", async () => {
  const clock = manualClock();
  const budget = caseBudget("a case", { bodyMs: 1000, cleanupMs: 500, clock });
  let first: unknown;
  let cleanupFailure: unknown;
  const body = budget.step("the run starts", () => new Promise<never>(() => undefined));
  const bodyDone = body.catch((error: unknown) => {
    first = error;
  });
  clock.advance(1000);
  await bodyDone;
  const cleanup = budget
    .cleanup("the runs end", () => new Promise<never>(() => undefined))
    .catch((error: unknown) => {
      cleanupFailure = error;
    });
  clock.advance(500);
  await cleanup;
  budget.end();
  expect(clock.pending).toBe(0);

  const ended = joinFailures(first, cleanupFailure);
  expect(ended).toBeInstanceOf(Error);
  if (!(ended instanceof Error)) throw new Error("no error");
  expect(ended.message).toBe(
    'case "a case" is stuck: the run starts; case "a case" cleanup is stuck: the runs end',
  );
  expect(ended.cause).toBe(first);
  expect(joinFailures(first, undefined)).toBe(first);
  expect(joinFailures(undefined, cleanupFailure)).toBe(cleanupFailure);
  expect(joinFailures(undefined, undefined)).toBeUndefined();
});
