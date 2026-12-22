/** A passing agent failure is tried again in the same session, after growing waits. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { manualClock, type ManualClock } from "../manual-clock.ts";
import {
  commitFile,
  makeProject,
  openWorld,
  type WorldOptions,
} from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);

const NETWORK_ERROR = "ECONNRESET: The socket connection was closed unexpectedly";
const WAITS = [10_000, 60_000, 300_000] as const;

async function world(
  settings: Record<string, unknown>,
  clock: ManualClock = manualClock(),
  options: Omit<WorldOptions, "root" | "clock"> = {},
) {
  const root = await tempRoot();
  makeProject(join(root, "p"), settings);
  return {
    root,
    clock,
    ...openWorld({ root, clock, follow: false, ...options }),
  };
}

function hasTimer(clock: ManualClock, ms: number): boolean {
  return clock.timers.some((timer) => timer.live && timer.ms === ms);
}

type TestWorld = Awaited<ReturnType<typeof world>>;

function waitForRetryOrPending(w: TestWorld, taskId: string): Promise<"timer" | "pending"> {
  return new Promise((resolve) => {
    let done = false;
    let stop = (): void => undefined;
    const finish = (why: "timer" | "pending"): void => {
      if (done) return;
      done = true;
      stop();
      resolve(why);
    };
    const check = (): void => {
      if (w.runner.tasks.get(taskId)?.state === "pending") finish("pending");
    };
    stop = w.store.watch(() => queueMicrotask(check));
    check();
    void w.clock.when(() => w.clock.pending > 0).then(() => finish("timer"));
  });
}

async function settle(): Promise<void> {
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
}

function findingsText(value: unknown): string {
  return `Checked the task.\n\n\`\`\`findings\n${JSON.stringify(value)}\n\`\`\``;
}

describe("a passing agent failure", () => {
  test("tries again in the same session and worktree after waits that grow, and keeps its queue place", async () => {
    const w = await world({ checks: ["test -f feature.txt"], doneBy: "accept" });
    const task = w.open("one");
    try {
      const first = await w.adapter.session();
      const folder = first.request.cwd;
      first.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[0])).toBe(true);
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "work",
      });
      expect(w.runner.tasks.get(task.id)?.reason).toBeUndefined();
      expect(w.runner.tasks.list({ state: "pending" })).toEqual([]);
      expect(w.runner.tasks.queuePlacesUsed("default")).toBe(1);

      w.clock.advance(WAITS[0] - 1);
      expect(w.adapter.sessions).toHaveLength(1);
      w.clock.advance(1);
      const second = await w.adapter.session();
      expect(w.adapter.resumes[0]?.sessionId).toBe(first.id);
      expect(second.request.cwd).toBe(folder);
      expect(second.request.prompt).toContain("network error");
      expect(second.request.prompt).toContain("worktree");
      second.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[1])).toBe(true);
      w.clock.advance(WAITS[1]);
      const third = await w.adapter.session();
      expect(third.request.cwd).toBe(folder);
      third.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[2])).toBe(true);
      w.clock.advance(WAITS[2]);
      const fourth = await w.adapter.session();
      expect(fourth.request.cwd).toBe(folder);
      commitFile(fourth.request.cwd, "feature.txt");
      fourth.end("done");
      expect((await w.reach(task.id, (found) => found.state === "pending")).reason).toBe(
        "waiting for you to accept the task",
      );
      expect(w.adapter.sessions).toHaveLength(4);
      expect(w.adapter.resumes).toHaveLength(3);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("waits pending with today's reason after three tries", async () => {
    const w = await world({ checks: ["test -f feature.txt"], doneBy: "accept" });
    const task = w.open("one");
    try {
      let session = await w.adapter.session();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        session.end("failed", { message: NETWORK_ERROR, retryable: true });
        const outcome = await waitForRetryOrPending(w, task.id);
        if (attempt < 3) {
          expect(outcome).toBe("timer");
          const wait = WAITS[attempt] ?? 0;
          expect(hasTimer(w.clock, wait)).toBe(true);
          expect(w.runner.tasks.get(task.id)?.state).toBe("working");
          w.clock.advance(wait);
          session = await w.adapter.session();
        } else {
          expect(outcome).toBe("pending");
        }
      }
      const waiting = await w.reach(task.id, (found) => found.state === "pending");
      expect(waiting.reason).toBe(`the agent stopped (failed): ${NETWORK_ERROR}`);
      expect(w.adapter.sessions).toHaveLength(4);
      expect(w.clock.pending).toBe(0);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a round that ends well sets the count back to zero", async () => {
    const w = await world({ checks: ["test -f feature.txt"], doneBy: "checks" });
    const task = w.open("one");
    try {
      const first = await w.adapter.session();
      first.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[0])).toBe(true);
      w.clock.advance(WAITS[0]);
      const second = await w.adapter.session();
      commitFile(second.request.cwd, "other.txt");
      second.end("done");
      const third = await w.adapter.session();
      expect(third.request.prompt).toContain("The checks failed");
      third.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[0])).toBe(true);
      expect(hasTimer(w.clock, WAITS[1])).toBe(false);
      w.clock.advance(WAITS[0]);
      const fourth = await w.adapter.session();
      commitFile(fourth.request.cwd, "feature.txt");
      fourth.end("done");
      await w.reach(task.id, (found) => found.state === "done");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a reply during a successful retry round resets the count and its three tries", async () => {
    const w = await world({ checks: ["test -f feature.txt"], doneBy: "checks" });
    const task = w.open("one");
    try {
      const first = await w.adapter.session();
      first.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[0])).toBe(true);
      w.clock.advance(WAITS[0]);

      const second = await w.adapter.session();
      const originalAppend = w.store.append.bind(w.store);
      let replied = false;
      w.store.append = (facts, options) => {
        const result = originalAppend(facts, options);
        const agentReply = facts.some((fact) => {
          const payload = fact.payload;
          return (
            fact.object?.type === "chat" &&
            fact.kind === "chat.message" &&
            typeof payload === "object" &&
            payload !== null &&
            !Array.isArray(payload) &&
            payload["role"] === "agent"
          );
        });
        if (!replied && agentReply) {
          replied = true;
          w.runner.tasks.reply(task.id, "also the docs", { sender: { type: "person" } });
        }
        return result;
      };
      second.end("done");

      const third = await w.adapter.session();
      expect(third.request.prompt).toContain("also the docs");
      third.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[0])).toBe(true);
      expect(hasTimer(w.clock, WAITS[1])).toBe(false);

      w.clock.advance(WAITS[0]);
      const fourth = await w.adapter.session();
      fourth.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[1])).toBe(true);

      w.clock.advance(WAITS[1]);
      const fifth = await w.adapter.session();
      fifth.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[2])).toBe(true);

      w.clock.advance(WAITS[2]);
      const sixth = await w.adapter.session();
      sixth.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("pending");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a reply from the person or the opener starts the round at once", async () => {
    for (const from of ["person", "opener"] as const) {
      const w = await world({ checks: ["test -f feature.txt"], doneBy: "accept" });
      const task = w.open("one");
      try {
        const first = await w.adapter.session();
        first.end("failed", { message: NETWORK_ERROR, retryable: true });
        expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
        if (from === "person") {
          await w.runner.reply(task.id, "also the docs");
        } else {
          w.runner.tasks.reply(task.id, "also the docs", {
            sender: { type: "session", id: "lead" },
          });
        }
        await settle();
        expect(w.clock.pending).toBe(0);
        const second = await w.adapter.session();
        expect(second.request.cwd).toBe(first.request.cwd);
        expect(second.request.prompt).toContain("also the docs");
        expect(second.request.prompt).toContain("network error");
        expect(w.adapter.resumes[0]?.sessionId).toBe(first.id);
        expect(w.runner.tasks.get(task.id)).toMatchObject({
          state: "working",
          step: "work",
        });
      } finally {
        await w.runner.stop();
        w.store.close();
      }
    }
  });

  test("closing the task ends the wait", async () => {
    const w = await world({ checks: ["test -f feature.txt"], doneBy: "accept" });
    const task = w.open("one");
    try {
      const first = await w.adapter.session();
      first.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, task.id)).toBe("timer");
      w.runner.tasks.close(task.id);
      await settle();
      expect(w.clock.pending).toBe(0);
      w.clock.advance(WAITS[2]);
      expect(w.adapter.sessions).toHaveLength(1);
      expect(w.runner.tasks.get(task.id)?.state).toBe("closed");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a review goes on the same way and still ends with its findings block", async () => {
    const w = await world({
      checks: ["true"],
      doneBy: "accept",
      queues: {
        default: { agents: ["fake"], places: 5 },
        review: { agents: ["fake"], places: 5 },
      },
      review: { queue: "review", rounds: 2 },
    });
    const task = w.open("one");
    try {
      const work = await w.adapter.session();
      commitFile(work.request.cwd, "feature.txt");
      work.end("done");
      await w.reach(
        task.id,
        (found) =>
          (found.state === "pending" && found.reason === "waiting for you to accept the task") ||
          (found.state === "working" && found.step === "review"),
      );
      const reviewer = await w.adapter.session();
      const review = w.runner.tasks.list().find((item) => item.review?.of === task.id);
      if (review === undefined) throw new Error("no review opened");
      reviewer.end("failed", { message: NETWORK_ERROR, retryable: true });
      expect(await waitForRetryOrPending(w, review.id)).toBe("timer");
      expect(hasTimer(w.clock, WAITS[0])).toBe(true);
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "review",
      });
      expect(w.runner.tasks.get(review.id)?.state).toBe("working");
      w.clock.advance(WAITS[0]);
      const again = await w.adapter.session();
      expect(w.adapter.resumes[0]?.sessionId).toBe(reviewer.id);
      expect(again.request.cwd).toBe(reviewer.request.cwd);
      expect(again.request.prompt).toContain("network error");
      const minor = {
        severity: "minor" as const,
        file: "src/a.ts",
        line: 1,
        summary: "later",
        fix: "tidy it",
      };
      again.text(findingsText([minor]));
      again.end("done");
      const finished = await w.reach(review.id, (found) => found.state === "done");
      expect(finished.findings).toEqual([minor]);
      expect(finished.result).toContain("```findings");
      expect(
        (await w.reach(task.id, (found) => found.state === "pending" || found.state === "done")).state,
      ).toBe("done");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a restarted server during the wait keeps the count and goes on", async () => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { checks: ["test -f feature.txt"], doneBy: "accept" });
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        join(import.meta.dir, "../fixtures/retry-child.ts"),
        root,
      ],
      env: { ...process.env },
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(join(root, "waiting"));
      child.kill("SIGKILL");
      await child.exited;
      const clock = manualClock();
      clock.advance(WAITS[0]);
      const w = openWorld({ root, clock, follow: false });
      try {
        const task = w.runner.tasks.list()[0];
        if (task === undefined) throw new Error("no task after restart");
        expect(task).toMatchObject({ state: "working", step: "work" });
        await clock.when(() => clock.pending > 0);
        expect(hasTimer(clock, WAITS[1])).toBe(true);
        clock.advance(WAITS[1]);
        const third = await w.adapter.session();
        expect(third.request.prompt).toContain("network error");
        expect(third.request.cwd).toBe(w.project().worktreePath(task.id));
        third.end("failed", { message: NETWORK_ERROR, retryable: true });
        await clock.when(() => clock.pending > 0);
        expect(hasTimer(clock, WAITS[2])).toBe(true);
        clock.advance(WAITS[2]);
        const fourth = await w.adapter.session();
        expect(fourth.request.cwd).toBe(w.project().worktreePath(task.id));
        commitFile(fourth.request.cwd, "feature.txt");
        fourth.end("done");
        expect((await w.reach(task.id, (found) => found.state === "pending")).reason).toBe(
          "waiting for you to accept the task",
        );
      } finally {
        await w.runner.stop();
        w.store.close();
      }
    } finally {
      try {
        child.kill("SIGKILL");
      } catch {
        // The child already ended.
      }
    }
  });
});
