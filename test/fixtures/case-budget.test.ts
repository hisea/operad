import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { openStore, openWaitHandleCount } from "../../src/index.ts";
import { caseBudget, fileExists } from "./case-budget.ts";
import { until } from "./runner-world.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

test("a wait that never comes ends at the deadline, names its case and step, and leaves nothing open", async () => {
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
    const file = join(root, "never");
    const fileCase = caseBudget("a file", 150);
    await expect(
      fileCase.step("the file appears", (signal) => fileExists(file, signal)),
    ).rejects.toThrow('case "a file" is stuck: the file appears');

    const taskCase = caseBudget("a task", 150);
    await expect(
      taskCase.step("the task is full", (signal) =>
        until(store, () => undefined, () => true, signal),
      ),
    ).rejects.toThrow('case "a task" is stuck: the task is full');
    expect(listeners).toBe(0);

    // A step after the deadline gives up at once with the first error.
    await expect(taskCase.step("cleanup", () => Promise.resolve(1))).rejects.toThrow(
      'case "a task" is stuck: the task is full',
    );
    fileCase.end();
    taskCase.end();
    // The file wait's last look ends by itself after the abort.
    await waitUntil(() => openWaitHandleCount() === 0);
    expect(openWaitHandleCount()).toBe(0);
  } finally {
    store.close();
  }
});
