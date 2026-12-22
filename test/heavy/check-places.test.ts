// A task whose check commands have places of their own holds none of its agent's
// queue at its check (ADR 0002 D8): run with real commands and stand-in agents.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAdapter, LOAD_POLL_MS, notCodeTestHooks } from "../../src/index.ts";
import { commitFile, makeProject, openWorld } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, manualClock, tempRoot, waitForFile } from "../support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

/** One agent session in all, so a place kept at a check would keep the next task from working. */
const ONE_SESSION = { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } };

const FULL_CHECKS = 'queue "checks" is full';
const FULL_DEFAULT = 'queue "default" is full';
const WAITS = 'waiting for a place in queue "default"';

/**
 * A check that says when each run of a task's work starts, then waits for that
 * run's release, and fails when its release says so. The task is told by the
 * subject of its last commit.
 */
function heldCheck(root: string): string {
  return [
    "name=$(git log -1 --format=%s)",
    `n=$(cat '${root}'/count-$name 2>/dev/null || echo 0)`,
    "n=$((n+1))",
    `echo $n > '${root}'/count-$name`,
    `touch '${root}'/started-$name-$n`,
    `case $name-$n in ${["a-1", "a-2", "b-1"].map((run) => `${run}) ${waitLine(join(root, `release-${run}`))};;`).join(" ")} esac`,
    `grep -q fail '${root}'/release-$name-$n && exit 1`,
    "exit 0",
  ].join("; ");
}

/** A clock that moves at each reading, so tasks keep the order they were opened in. */
function ticking(): () => number {
  let now = Date.now();
  return () => now++;
}

async function world(rerun: number) {
  const root = await tempRoot();
  makeProject(join(root, "p"), {
    checksQueue: "checks",
    queues: { default: { agents: ["fake"], places: 1 }, checks: { agents: [], places: 1 } },
    checks: [heldCheck(root)],
    check: { rerun, flakyTask: 2 },
  });
  const release = (name: string, run = 1, how = "pass"): void => {
    writeFileSync(join(root, `release-${name}-${run}`), `${how}\n`);
  };
  const started = (name: string, run = 1): Promise<void> => waitForFile(join(root, `started-${name}-${run}`));
  const settingsFile = join(root, "p", ".operad", "project.json");
  // Rewrites the project's settings with or without its checks queue, as a person does by hand.
  const setChecksQueue = (queue: "checks" | undefined): void => {
    const settings: Record<string, unknown> = JSON.parse(readFileSync(settingsFile, "utf8"));
    writeFileSync(settingsFile, JSON.stringify({ ...settings, checksQueue: queue }));
  };
  return { root, release, started, setChecksQueue };
}

describe("a check in a place of its own", () => {
  test("frees the task's place while it waits and runs, and a message takes it out of the check", async () => {
    const { root, release, started } = await world(0);
    // The first adapter the server has is not the one the queue names.
    const w = openWorld({ root, agents: ONE_SESSION, clock: ticking(), firstAdapters: [new FakeAdapter("other")] });
    const used = (): number => w.runner.tasks.queuePlacesUsed("default");
    try {
      const a = w.open("a", { doneBy: "accept" });
      const sessionA = await w.adapter.session();
      const b = w.open("b", { doneBy: "accept" });
      const c = w.open("c", { doneBy: "accept" });
      expect(w.runner.tasks.get(b.id)?.state).toBe("queued");

      commitFile(sessionA.request.cwd, "a");
      sessionA.end("done");
      // b starts on the scheduler's own run: nothing calls tick.
      const sessionB = await w.adapter.session();
      await started("a");
      expect(w.runner.tasks.get(a.id)).toMatchObject({ state: "working", step: "check", checkUnplaced: true });
      expect(w.runner.tasks.get(a.id)?.agent).toBeUndefined();
      // Its chat stays with the agent that did the work.
      expect((await w.runner.chats.get(a.id))?.agent).toBe("fake");
      expect(used()).toBe(1);

      commitFile(sessionB.request.cwd, "b");
      sessionB.end("done");
      const sessionC = await w.adapter.session();
      await w.reach(b.id, (task) => task.reason === FULL_CHECKS);
      expect(w.runner.tasks.get(c.id)?.state).toBe("working");
      expect(used()).toBe(1);

      // A message while the check waits: the task waits for a place, as after a review.
      expect(w.runner.tasks.reply(b.id, "one more thing")).toMatchObject({ state: "queued", reason: WAITS });
      expect(used()).toBe(1);
      w.runner.tasks.close(c.id);
      const again = await w.adapter.session();
      expect(again.request.cwd).toBe(w.project().worktreePath(b.id));
      expect(used()).toBe(1);
    } finally {
      release("a");
      await w.runner.stop();
      w.store.close();
    }
  });

  test("holds no place in the rerun, and a failure waits and goes before a new task", async () => {
    const { root, release, started } = await world(1);
    const w = openWorld({ root, agents: ONE_SESSION, clock: ticking() });
    const used = (): number => w.runner.tasks.queuePlacesUsed("default");
    try {
      const a = w.open("a", { doneBy: "accept" });
      const sessionA = await w.adapter.session();
      const b = w.open("b", { doneBy: "accept" });
      const c = w.open("c", { doneBy: "accept" });
      commitFile(sessionA.request.cwd, "a");
      sessionA.end("done");
      const sessionB = await w.adapter.session();

      await started("a", 1);
      release("a", 1, "fail");
      await started("a", 2);
      expect(used()).toBe(1);
      release("a", 2, "fail");
      // b works in the only place, so a says the queue is full.
      await w.reach(a.id, (task) => task.state === "queued" && task.reason === FULL_DEFAULT);
      expect(used()).toBe(1);
      expect(w.runner.tasks.get(c.id)?.state).toBe("queued");

      w.runner.tasks.close(b.id);
      const back = await w.adapter.session();
      expect(back.request.cwd).toBe(w.project().worktreePath(a.id));
      expect(w.runner.tasks.get(c.id)?.state).toBe("queued");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("keeps the counts over a restart, with one check running and one waiting", async () => {
    const { root, release, started } = await world(0);
    const first = openWorld({ root, agents: ONE_SESSION, clock: ticking() });
    const ids: string[] = [];
    try {
      const a = first.open("a", { doneBy: "accept" });
      const sessionA = await first.adapter.session();
      const b = first.open("b", { doneBy: "accept" });
      const c = first.open("c", { doneBy: "accept" });
      ids.push(a.id, b.id, c.id);
      commitFile(sessionA.request.cwd, "a");
      sessionA.end("done");
      const sessionB = await first.adapter.session();
      await started("a");
      commitFile(sessionB.request.cwd, "b");
      sessionB.end("done");
      await first.adapter.session();
      await first.reach(b.id, (task) => task.reason === FULL_CHECKS);
    } finally {
      await first.runner.stop();
      first.store.close();
    }

    const second = openWorld({ root, agents: ONE_SESSION, clock: ticking() });
    const [a = "", b = "", c = ""] = ids;
    try {
      const sessionC = await second.adapter.session();
      expect(sessionC.request.cwd).toBe(second.project().worktreePath(c));
      expect(second.runner.tasks.queuePlacesUsed("default")).toBe(1);
      for (const id of [a, b]) {
        expect(second.runner.tasks.get(id)).toMatchObject({ state: "working", step: "check", checkUnplaced: true });
      }
      release("a", 1);
      release("a", 2);
      release("b", 1);
      await second.reach(a, (task) => task.state === "pending");
      await second.reach(b, (task) => task.state === "pending");
      expect(second.runner.tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      await second.runner.stop();
      second.store.close();
    }
  });

  test("follows a settings change while it waits, and keeps what it started with while it runs", async () => {
    const { root, release, started, setChecksQueue } = await world(0);
    const w = openWorld({ root, agents: ONE_SESSION, clock: ticking() });
    const used = (): number => w.runner.tasks.queuePlacesUsed("default");
    try {
      const a = w.open("a", { doneBy: "accept" });
      const sessionA = await w.adapter.session();
      const b = w.open("b", { doneBy: "accept" });
      w.open("c", { doneBy: "accept" });
      commitFile(sessionA.request.cwd, "a");
      sessionA.end("done");
      const sessionB = await w.adapter.session();
      await started("a");
      commitFile(sessionB.request.cwd, "b");
      sessionB.end("done");
      await w.adapter.session();
      await w.reach(b.id, (task) => task.reason === FULL_CHECKS);

      setChecksQueue(undefined);
      await w.reach(b.id, (task) => task.state === "queued" && task.reason === FULL_DEFAULT);
      expect(w.runner.tasks.get(a.id)).toMatchObject({ state: "working", step: "check", checkUnplaced: true });
      expect(used()).toBe(1);
      expect(existsSync(join(root, "started-b-1"))).toBe(false);

      setChecksQueue("checks");
      await w.reach(b.id, (task) => task.state === "working" && task.checkUnplaced === true);
      expect(used()).toBe(1);
      release("a");
      await w.reach(a.id, (task) => task.state === "pending");
      await started("b");
      expect(used()).toBe(1);
    } finally {
      release("a");
      release("b");
      await w.runner.stop();
      w.store.close();
    }
  });

  test("decides again after a restart when the settings changed meanwhile", async () => {
    const { root, release, started, setChecksQueue } = await world(0);
    const first = openWorld({ root, agents: ONE_SESSION, clock: ticking() });
    let id = "";
    try {
      const a = first.open("a", { doneBy: "accept" });
      id = a.id;
      const sessionA = await first.adapter.session();
      first.open("c", { doneBy: "accept" });
      commitFile(sessionA.request.cwd, "a");
      sessionA.end("done");
      await first.adapter.session();
      await started("a");
    } finally {
      await first.runner.stop();
      first.store.close();
    }

    setChecksQueue(undefined);
    const second = openWorld({ root, agents: ONE_SESSION, clock: ticking() });
    try {
      await second.reach(id, (task) => task.state === "queued" && task.reason === FULL_DEFAULT);
      expect(second.runner.tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      release("a");
      await second.runner.stop();
      second.store.close();
    }
  });

  test("takes no place of the task's queue for the second run on a quiet machine", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const counter = join(root, "invocations");
    const again = join(root, "again");
    const release = join(root, "release");
    makeProject(folder, {
      checksQueue: "checks",
      queues: { default: { agents: ["fake"], places: 1 }, checks: { agents: [], places: 1 } },
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
      checks: [{ run: "sh check.sh", failed: { match: "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$", rerun: "sh check.sh {pattern}", max: 10 } }],
    });
    // Every run fails on a test timeout; from the run after the wait on, it holds until released.
    commitFile(
      folder,
      "check.sh",
      [
        `echo run >> '${counter}'`,
        `if [ "$(grep -c . '${counter}')" -ge 3 ]; then touch '${again}'; ${waitLine(release)}; fi`,
        "echo 'test/widget.test.ts:'",
        "echo '(fail) widget > slow [30001ms]'",
        "exit 1",
      ].join("\n"),
    );
    let load = 20;
    notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
    const clock = manualClock();
    const w = openWorld({ root, clock, agents: ONE_SESSION });
    try {
      const a = w.open("a", { doneBy: "accept" });
      const sessionA = await w.adapter.session();
      commitFile(sessionA.request.cwd, "a.txt");
      const b = w.open("b");
      sessionA.end("done");
      await w.adapter.session();
      await clock.when(() => w.store.get("task-check-wait", a.id) !== undefined && clock.pending > 0);

      load = 3;
      clock.advance(LOAD_POLL_MS);
      // b works in the only place of the queue, and the second run starts beside it.
      await waitForFile(again);
      expect(w.runner.tasks.get(b.id)?.state).toBe("working");
      expect(w.runner.tasks.get(a.id)?.reason).not.toBe(FULL_DEFAULT);
      expect(w.runner.tasks.queuePlacesUsed("default")).toBe(1);
    } finally {
      notCodeTestHooks.load = undefined;
      writeFileSync(release, "");
      await w.runner.stop();
      w.store.close();
    }
  });
});
