import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  listScheduled,
  openStore,
  openTasks,
  runChecksFailed,
  runFailed,
  type TaskCheckRunner,
  type Tasks,
  type TaskOwner,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT: TaskOwner = { type: "project", id: "alpha" };
const OPENER = { type: "chat", id: "chat" } as const;
const iso = (text: string): number => Date.parse(text);

async function setup(checks: TaskCheckRunner) {
  const store = openStore({ path: join(await tempRoot(), "failed.sqlite") });
  const now = { value: iso("2026-03-02T08:00:00Z") };
  let next = 1;
  const tasks: Tasks = openTasks({
    store,
    clock: () => now.value,
    newId: () => `t${next++}`,
    checks,
    projectSettings: { defaultQueue: "default", queues: { default: { agents: ["fake"], places: 100 } } },
    agents: { agents: { fake: { sessions: 100, wallTimeSecs: 100, stallSecs: 10 } } },
  });
  tasks.open(
    {
      id: "daily",
      owner: PROJECT,
      opener: OPENER,
      message: "look",
      title: "Daily",
      rules: {
        queue: "default",
        checks: ["bun test"],
        doneBy: "accept",
        start: { kind: "calendar", days: [1, 2, 3, 4, 5, 6, 7], time: "09:00", zone: "UTC" },
      },
    },
    { confirmed: true },
  );
  const run = (): string => {
    now.value += 86_400_000;
    const opened = tasks.tick(now.value).opened[0];
    if (opened === undefined) throw new Error("no run opened");
    return opened.id;
  };
  return { tasks, store, run };
}

describe("a run that went wrong", () => {
  test("a run whose checks failed and waits for the person is failed, by checks", async () => {
    const { tasks, store, run } = await setup({
      run: () => ({ passed: false, reason: "the checks failed", waitForPerson: true }),
    });
    try {
      const id = run();
      tasks.finishWork(id);
      const waiting = await tasks.runChecks(id);
      // This is the wait for the person: pending, with `failedRevision` the head and no `lastFailure`.
      expect(waiting.state).toBe("pending");
      expect(waiting.lastFailure).toBeUndefined();
      expect(waiting.failedRevision).toBe(waiting.head);
      expect(runFailed(waiting)).toBe(true);
      const view = listScheduled(tasks.list())[0];
      expect(view?.failedCount).toBe(1);
      expect(view?.runs[0]).toMatchObject({ failed: true, checksFailed: true });
    } finally {
      store.close();
    }
  });

  test("a run a person closed by hand is closed, not failed; one closed after a failure is failed", async () => {
    const { tasks, store, run } = await setup({
      run: () => ({ passed: false, reason: "the checks failed", waitForPerson: true }),
    });
    try {
      const byHand = run();
      tasks.close(byHand);
      expect(runFailed(tasks.get(byHand) ?? fail())).toBe(false);
      const afterFailure = run();
      tasks.finishWork(afterFailure);
      await tasks.runChecks(afterFailure);
      tasks.close(afterFailure);
      const closed = tasks.get(afterFailure) ?? fail();
      expect(closed.state).toBe("closed");
      expect(runFailed(closed)).toBe(true);
      const view = listScheduled(tasks.list())[0];
      expect(view?.failedCount).toBe(1);
      expect(view?.runs.find((item) => item.id === byHand)?.failed).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("a run that stopped on a failure of its own, such as a prepare, is failed but not by checks", async () => {
    const { tasks, store, run } = await setup({ run: () => ({ passed: true }) });
    try {
      const id = run();
      // A prepare failure leaves `lastFailure` and no failed revision.
      const record = { ...(tasks.get(id) ?? fail()), state: "pending" as const, lastFailure: "no worktree", failedRevision: undefined };
      expect(runFailed(record)).toBe(true);
      expect(runChecksFailed(record)).toBe(false);
      expect(runFailed({ ...record, lastFailure: undefined })).toBe(false);
      expect(runFailed({ ...record, state: "working" })).toBe(false);
    } finally {
      store.close();
    }
  });

  test("the scheduled view names the model its runs use, when one is named", async () => {
    const { tasks, store } = await setup({ run: () => ({ passed: true }) });
    try {
      expect(listScheduled(tasks.list())[0]?.model).toBeUndefined();
      expect(listScheduled(tasks.list(), () => "sonnet")[0]?.model).toBe("sonnet");
    } finally {
      store.close();
    }
  });
});

function fail(): never {
  throw new Error("no such task");
}
