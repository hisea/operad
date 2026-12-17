/** The server opens a task's review itself when the project sets review. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  createSessionToken,
  startMcpServer,
  type Task,
  type TaskFinding,
} from "../../src/index.ts";
import type { Fixture } from "../connection/support.ts";
import { ok } from "../connection/support.ts";
import { commitFile, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const MAJOR: TaskFinding = {
  severity: "major",
  file: "src/a.ts",
  line: 12,
  summary: "missing test",
  fix: "add one",
};

const MINOR: TaskFinding = {
  severity: "minor",
  file: "src/b.ts",
  line: 4,
  summary: "later cleanup",
  fix: "split the helper",
};

async function reviewWorld(review: unknown, extra: Record<string, unknown> = {}) {
  const root = await tempRoot();
  const folder = join(root, "p");
  makeProject(folder, {
    checks: ["true"],
    doneBy: "accept",
    openerMayAccept: true,
    queues: {
      default: { agents: ["fake"], places: 5 },
      review: { agents: ["fake"], places: 5 },
    },
    ...(review === undefined ? {} : { review }),
    ...extra,
  });
  let now = 1_000;
  const w = openWorld({
    root,
    clock: () => {
      now += 1;
      return now;
    },
    agents: { agents: { fake: { sessions: 10, wallTimeSecs: 600, stallSecs: 600 } } },
  });
  return { ...w, folder };
}

async function pendingTask(
  w: Awaited<ReturnType<typeof reviewWorld>>,
  title = "one",
): Promise<Task> {
  const task = w.open(title);
  const work = await w.adapter.session();
  commitFile(work.request.cwd, `${title}.txt`);
  work.end("done");
  return w.reach(
    task.id,
    (found) => found.state === "pending" && found.reason === "waiting for acceptance",
  );
}

function reviewsOf(w: Awaited<ReturnType<typeof reviewWorld>>, taskId: string): readonly Task[] {
  return w.runner.tasks.list().filter((task) => task.review?.of === taskId);
}

function findingsText(findings: readonly TaskFinding[]): string {
  return `Checked the task.\n\n\`\`\`findings\n${JSON.stringify(findings)}\n\`\`\``;
}

function clientFor(w: Awaited<ReturnType<typeof reviewWorld>>) {
  const server = startMcpServer({
    store: w.store,
    chats: w.runner.chats,
    projects: w.runner.served,
  });
  const { token } = createSessionToken(w.store, { session: "lead", projects: ["p"] });
  return { server, client: { server, token } as unknown as Fixture };
}

describe("automatic review", () => {
  test("a pending task gets a review opened in the set queue", async () => {
    const w = await reviewWorld({ queue: "review", rounds: 2 });
    try {
      const task = await pendingTask(w);
      const reviewer = await w.adapter.session();
      const review = reviewsOf(w, task.id)[0];
      if (review === undefined) throw new Error("no review opened");
      expect(review.rules.queue).toBe("review");
      expect(review.review?.of).toBe(task.id);
      expect(review.opener).toEqual(task.opener);
      expect(review.brief).toBe(".operad/brief/review.md");
      expect(review.messages[0]?.text).toContain(
        "review this task's latest commit against its brief and messages",
      );
      expect(reviewer.request.cwd).toBe(w.project().worktreePath(task.id));
      reviewer.text(findingsText([]));
      reviewer.end("done");
      await w.reach(review.id, (found) => found.state === "done");
      await w.reach(task.id, (found) => found.reason === "review is clean");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a clean review leaves the task pending with the clean reason and findings stored", async () => {
    const w = await reviewWorld({ queue: "review", rounds: 2 });
    const { server, client } = clientFor(w);
    try {
      const task = await pendingTask(w);
      const reviewer = await w.adapter.session();
      const review = reviewsOf(w, task.id)[0];
      if (review === undefined) throw new Error("no review opened");
      reviewer.text(findingsText([MINOR]));
      reviewer.end("done");
      await w.reach(review.id, (found) => found.state === "done");
      const waited = await w.reach(task.id, (found) => found.reason === "review is clean");
      expect(waited.state).toBe("pending");
      expect(w.runner.tasks.get(review.id)?.findings).toEqual([MINOR]);
      expect(reviewsOf(w, task.id)).toHaveLength(1);

      const readReview = await ok(client, "read_task", { task: review.id });
      expect(readReview.findings).toEqual([MINOR]);
      const readTask = await ok(client, "read_task", { task: task.id });
      expect(readTask.findings).toEqual([MINOR]);
      const inbox = (await ok(client, "list_inbox")).inbox as Record<string, unknown>[];
      const item = inbox.find((entry) => entry["task"] === task.id);
      expect(item).toMatchObject({ reason: "review is clean", findings: [MINOR] });
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a major finding is replied to the task and a second review opens after the rework", async () => {
    const w = await reviewWorld({ queue: "review", rounds: 2 });
    try {
      const task = await pendingTask(w);
      const firstReviewer = await w.adapter.session();
      const first = reviewsOf(w, task.id)[0];
      if (first === undefined) throw new Error("no first review");
      firstReviewer.text(findingsText([MAJOR]));
      firstReviewer.end("done");
      const replied = await w.reach(task.id, (found) =>
        found.messages.some((message) => message.sender?.type === "server"),
      );
      expect(replied.messages.at(-1)?.text).toBe(
        "major src/a.ts:12: missing test Fix: add one",
      );

      const rework = await w.adapter.session();
      commitFile(rework.request.cwd, "fix.txt");
      rework.end("done");
      const secondReviewer = await w.adapter.session();
      const reviews = reviewsOf(w, task.id);
      expect(reviews).toHaveLength(2);
      const second = reviews.find((review) => review.id !== first.id);
      if (second === undefined) throw new Error("no second review");
      expect(second.review?.commit).not.toBe(first.review?.commit);
      expect(second.rules.queue).toBe("review");
      expect(secondReviewer.request.prompt).toContain("review this task's latest commit");
      secondReviewer.text(findingsText([]));
      secondReviewer.end("done");
      await w.reach(task.id, (found) => found.reason === "review is clean");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("after two rounds with majors the task waits in the inbox with the reason", async () => {
    const w = await reviewWorld({ queue: "review", rounds: 2 });
    const { server, client } = clientFor(w);
    try {
      const task = await pendingTask(w);
      const firstReviewer = await w.adapter.session();
      firstReviewer.text(findingsText([MAJOR]));
      firstReviewer.end("done");
      const rework = await w.adapter.session();
      commitFile(rework.request.cwd, "fix.txt");
      rework.end("done");
      const secondReviewer = await w.adapter.session();
      secondReviewer.text(findingsText([MAJOR]));
      secondReviewer.end("done");
      const waited = await w.reach(
        task.id,
        (found) =>
          found.state === "pending" &&
          found.reason?.startsWith("review found major problems") === true,
      );
      expect(waited.state).toBe("pending");
      expect(waited.reason).toBe("review found major problems 2 times");
      expect(reviewsOf(w, task.id)).toHaveLength(2);
      expect(w.adapter.sessions).toHaveLength(4);
      const inbox = (await ok(client, "list_inbox")).inbox as Record<string, unknown>[];
      expect(inbox.find((entry) => entry["task"] === task.id)).toMatchObject({
        state: "pending",
        reason: "review found major problems 2 times",
      });
    } finally {
      await server.stop();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a review with no parsable findings block waits with its reason and sends nothing", async () => {
    const w = await reviewWorld({ queue: "review", rounds: 2 });
    try {
      const task = await pendingTask(w);
      const reviewer = await w.adapter.session();
      const review = reviewsOf(w, task.id)[0];
      if (review === undefined) throw new Error("no review opened");
      reviewer.text("No block here.");
      reviewer.end("done");
      const waited = await w.reach(
        task.id,
        (found) =>
          found.state === "pending" && found.reason !== "waiting for acceptance",
      );
      expect(waited.state).toBe("pending");
      expect(waited.reason).toBe("review gave no findings");
      expect(waited.messages).toHaveLength(1);
      expect(w.runner.tasks.get(review.id)?.findings).toBeUndefined();
      expect(reviewsOf(w, task.id)).toHaveLength(1);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("no review setting means no review is opened", async () => {
    const w = await reviewWorld(undefined);
    try {
      const task = await pendingTask(w);
      await Promise.resolve();
      await Promise.resolve();
      expect(reviewsOf(w, task.id)).toHaveLength(0);
      expect(w.adapter.sessions).toHaveLength(1);
      expect(w.runner.tasks.get(task.id)?.reason).toBe("waiting for acceptance");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("an opener's reply stops the automatic round in progress", async () => {
    const w = await reviewWorld({ queue: "review", rounds: 2 });
    try {
      const task = await pendingTask(w);
      const reviewer = await w.adapter.session();
      const review = reviewsOf(w, task.id)[0];
      if (review === undefined) throw new Error("no review opened");
      await w.runner.reply(task.id, "I will take it from here");
      expect(w.runner.tasks.get(review.id)?.state).toBe("closed");
      const rework = await w.adapter.session();
      expect(rework.request.prompt).toContain("I will take it from here");
      expect(reviewer.stopCalls).toBe(1);
      const after = w.runner.tasks.get(task.id);
      expect(after?.messages.at(-1)?.text).toBe("I will take it from here");
      expect(after?.messages.some((message) => message.sender?.type === "server")).toBe(false);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });
});
