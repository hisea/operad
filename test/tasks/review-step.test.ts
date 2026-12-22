/** The review step (ADR 0002 D6): no inbox, no queue place, actions and restart. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  TASK_OBJECT_TYPE,
  openStore,
  openTasks,
  type AgentsSettings,
  type ProjectSettings,
  type Task,
  type Tasks,
  type TasksOptions,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p" } as const;
const OPENER = { type: "session", id: "lead" } as const;

const QUEUES: ProjectSettings = {
  defaultQueue: "default",
  queues: {
    default: { agents: ["fake"], places: 1 },
    review: { agents: ["fake"], places: 1 },
  },
};

const AGENTS: AgentsSettings = {
  agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } },
};

interface Fixture {
  readonly tasks: Tasks;
  readonly store: ReturnType<typeof openStore>;
  reopen(): Tasks;
}

async function setup(): Promise<Fixture> {
  const path = join(await tempRoot(), "review-step.sqlite");
  const store = openStore({ path, clock: () => 1_000 });
  const options: TasksOptions = {
    store,
    clock: () => 1_000,
    projectSettings: QUEUES,
    agents: AGENTS,
  };
  const tasks = openTasks(options);
  return {
    tasks,
    store,
    reopen: () => openTasks(options),
  };
}

function pendingTask(tasks: Tasks, id: string): Task {
  const task = tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `do ${id}`,
    rules: { queue: "default", checks: ["true"], doneBy: "accept" },
  });
  tasks.start(id);
  tasks.finishWork(id);
  return tasks.checkPassed(id);
}

function automaticReview(
  tasks: Tasks,
  of: string,
  id: string,
  rules: Partial<Parameters<Tasks["open"]>[0]["rules"]> = {},
): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: `review ${of}`,
    review: { of, commit: "aaa" },
    reviewAutomatic: true,
    reviewSeries: 0,
    rules: { queue: "review", checks: [], doneBy: "checks", ...rules },
  });
}

describe("the review step", () => {
  test("a task in review works at step review and holds no place, so another task starts", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      expect(task).toMatchObject({ state: "pending", reason: "waiting for you to accept the task" });
      const review = automaticReview(f.tasks, task.id, "r");
      expect(review.state).toBe("queued");
      const reviewing = f.tasks.reviewStarted(task.id);
      expect(reviewing).toMatchObject({ state: "working", step: "review" });
      expect(reviewing.reason).toBeUndefined();
      expect(f.tasks.queuePlacesUsed("default")).toBe(0);
      expect(f.tasks.queuePlacesUsed("review")).toBe(0);

      f.tasks.open({
        id: "b",
        owner: PROJECT,
        opener: OPENER,
        message: "do b",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      const started = f.tasks.start("b");
      expect(started).toMatchObject({ state: "working", step: "work" });
      expect(f.tasks.get(task.id)).toMatchObject({ state: "working", step: "review" });
      expect(f.tasks.get(review.id)?.state).toBe("queued");
      expect(f.tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      f.store.close();
    }
  });

  test("reviewWait returns the task to pending with its reason and can be repeated", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      f.tasks.reviewStarted(task.id);
      const waited = f.tasks.reviewWait(task.id, "review is clean");
      expect(waited).toMatchObject({ state: "pending", reason: "review is clean" });
      expect(waited.step).toBeUndefined();
      expect(f.tasks.reviewWait(task.id, "review is clean")).toMatchObject({
        state: "pending",
        reason: "review is clean",
      });
    } finally {
      f.store.close();
    }
  });

  test("a person accepts while the task is in review", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      f.tasks.reviewStarted(task.id);
      const accepted = f.tasks.accept(task.id, "person");
      expect(accepted).toMatchObject({
        accepted: true,
        acceptedBy: "person",
        state: "working",
        step: "merge",
      });
    } finally {
      f.store.close();
    }
  });

  test("a reply during review closes the automatic review and queues the task for a place", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      const review = automaticReview(f.tasks, task.id, "r");
      f.tasks.reviewStarted(task.id);
      f.tasks.open({
        id: "b",
        owner: PROJECT,
        opener: OPENER,
        message: "do b",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      f.tasks.start("b");
      const replied = f.tasks.reply(task.id, "change it");
      expect(replied.state).toBe("queued");
      expect(replied.step).toBeUndefined();
      expect(replied.reason).toBe('waiting for a place in queue "default"');
      expect(f.tasks.get(review.id)?.state).toBe("closed");
      expect(f.tasks.queuePlacesUsed("default")).toBe(1);
      f.tasks.close("b");
      const started = f.tasks.tick().started.find((item) => item.id === task.id);
      expect(started).toMatchObject({ state: "working", step: "work" });
    } finally {
      f.store.close();
    }
  });

  test("a task stored pending with an open review moves to review when the server starts", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      automaticReview(f.tasks, task.id, "r");
      expect(f.tasks.get(task.id)).toMatchObject({
        state: "pending",
        reason: "waiting for you to accept the task",
      });
      const restarted = f.reopen();
      expect(restarted.get(task.id)).toMatchObject({
        state: "working",
        step: "review",
      });
      expect(restarted.get(task.id)?.reason).toBeUndefined();
      expect(restarted.queuePlacesUsed("default")).toBe(0);
    } finally {
      f.store.close();
    }
  });

  test("restart settles a review task that was closed or failed and keeps one that is open", async () => {
    const f = await setup();
    try {
      const closedTask = pendingTask(f.tasks, "a");
      const closedReview = automaticReview(f.tasks, closedTask.id, "ra");
      f.tasks.reviewStarted(closedTask.id);
      f.tasks.close(closedReview.id);

      const failedTask = pendingTask(f.tasks, "b");
      const failedReview = automaticReview(f.tasks, failedTask.id, "rb");
      f.tasks.reviewStarted(failedTask.id);
      f.tasks.start(failedReview.id);
      f.tasks.stepFailed(failedReview.id, "boom");

      const openTask = pendingTask(f.tasks, "c");
      const openReview = automaticReview(f.tasks, openTask.id, "rc");
      f.tasks.reviewStarted(openTask.id);

      const restarted = f.reopen();
      expect(restarted.get(closedTask.id)).toMatchObject({
        state: "pending",
        reason: "the review was closed",
      });
      expect(restarted.get(failedTask.id)).toMatchObject({
        state: "pending",
        reason: "review failed: boom",
      });
      expect(restarted.get(openTask.id)).toMatchObject({
        state: "working",
        step: "review",
      });
      expect(restarted.get(openReview.id)?.state).toBe("queued");
    } finally {
      f.store.close();
    }
  });

  test("restart returns a review-step task to pending when its review record is missing", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      f.tasks.reviewStarted(task.id);
      expect(f.tasks.get(task.id)).toMatchObject({ state: "working", step: "review" });
      const restarted = f.reopen();
      expect(restarted.get(task.id)).toMatchObject({
        state: "pending",
        reason: "review could not be opened",
      });
      expect(restarted.get(task.id)?.step).toBeUndefined();
    } finally {
      f.store.close();
    }
  });

  test("restart returns a review-step task to pending when its done review was cancelled", async () => {
    const f = await setup();
    try {
      const task = pendingTask(f.tasks, "a");
      const review = automaticReview(f.tasks, task.id, "r");
      f.tasks.reviewStarted(task.id);
      f.tasks.start(review.id);
      f.tasks.finishWork(review.id, {
        changed: false,
        result: "Checked.\n\n```findings\n[]\n```",
      });
      expect(f.tasks.checkPassed(review.id).state).toBe("done");
      expect(
        f.store.update(
          TASK_OBJECT_TYPE,
          review.id,
          (data) => ({ ...data, reviewCancelled: true }),
          "tests:review-cancelled",
        ),
      ).toBe(true);
      expect(f.tasks.get(review.id)).toMatchObject({
        state: "done",
        reviewCancelled: true,
      });
      const restarted = f.reopen();
      expect(restarted.get(task.id)).toMatchObject({
        state: "pending",
        reason: "waiting for you to accept the task",
      });
      expect(restarted.get(task.id)?.step).toBeUndefined();
    } finally {
      f.store.close();
    }
  });
});
