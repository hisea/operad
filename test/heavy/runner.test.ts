/** Tasks run end to end over a real git repository, with the fake agent. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DRAIN_GRACE_MS,
  KILL_GRACE_MS,
  TaskAuthorisationError,
  defaultBrief,
  gateWorktreePath,
  isRegistered,
  mergeInProgress,
  openProjects,
  openStore,
  readCheckRecord,
  type Clock,
  type Task,
} from "../../src/index.ts";
import {
  commitFile,
  git,
  hookTaskSaves,
  makeProject,
  openWorld,
  type WorldOptions,
} from "../fixtures/runner-world.ts";
import {
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForContent,
  waitForFile,
  waitForGone,
  waitForPid,
  killGroupsNaming,
} from "../support.ts";
import { holdLine, waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

async function world(
  settings: Record<string, unknown>,
  options: Omit<WorldOptions, "root"> = {},
) {
  const root = await tempRoot();
  for (const id of options.projects ?? ["p"]) makeProject(join(root, id), settings);
  return { root, folder: join(root, "p"), ...openWorld({ root, ...options }) };
}

const done = (task: Task): boolean => task.state === "done";
const pending = (task: Task): boolean => task.state === "pending";

function onMain(folder: string, file: string): string {
  return git(folder, ["show", `main:${file}`]);
}

/** A clock that records the waits a stop takes; timeouts stay under test control. */
function stopClock(): Clock & { readonly elapsed: number; now(): number } {
  const timers = manualClock();
  let elapsed = 0;
  return {
    now: () => timers.now(),
    setTimeout: (handler, ms) => timers.setTimeout(handler, ms),
    clearTimeout: (handle) => timers.clearTimeout(handle),
    sleep: async (ms) => {
      elapsed += ms;
    },
    get elapsed() {
      return elapsed;
    },
  };
}

function expectCleanMain(folder: string, gate: string): void {
  expect(git(folder, ["status", "--porcelain", "--untracked-files=no"])).toBe("");
  expect(git(folder, ["diff", "--cached", "--name-only"])).toBe("");
  expect(mergeInProgress(folder)).toBe(false);
  expect(existsSync(gate)).toBe(false);
  expect(isRegistered(folder, gate)).toBe(false);
}

describe("a started task", () => {
  test("works in its worktree, passes its check, is accepted and reaches main", async () => {
    const w = await world({ checks: ["test -f feature.txt"] });
    const task = w.open("one");
    const session = await w.adapter.session();
    expect(session.request.cwd).toBe(w.project().worktreePath(task.id));
    expect(session.request.prompt).toContain("do one");
    expect(session.request.access.background).toBe(true);
    expect(session.request.access.readOnly).toBeUndefined();
    expect(session.request.access.denyPaths).toContain("~/.ssh");
    commitFile(session.request.cwd, "feature.txt");
    session.text("I wrote it.");
    session.end("done");
    expect((await w.reach(task.id, pending)).reason).toBe("waiting for you to accept the task");

    w.runner.done(task.id, { by: "person" });
    await w.reach(task.id, done);
    expect(onMain(w.folder, "feature.txt")).toBe("work");
    await w.runner.stop();
    const chat = await w.runner.chats.get(task.id);
    expect(chat?.messages.map((message) => message.role)).toEqual(["person", "agent", "note"]);
    expect(chat?.messages[1]?.text).toBe("I wrote it.");
    expect(chat?.messages[2]?.text).toBe("Merged into main.");
  });

  test("gets a failed check back in the same session and passes on the second round", async () => {
    const w = await world({ checks: ["test -f feature.txt"], doneBy: "checks" });
    const task = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "other.txt");
    first.end("done");
    const second = await w.adapter.session();
    expect(w.adapter.resumes[0]?.sessionId).toBe(first.id);
    expect(second.request.prompt).toContain("The checks failed");
    expect(second.request.prompt).not.toContain("do one");
    commitFile(second.request.cwd, "feature.txt");
    second.end("done");
    await w.reach(task.id, done);
    expect(onMain(w.folder, "feature.txt")).toBe("work");
    expect(w.adapter.sessions).toHaveLength(2);
    await w.runner.stop();
  });

  test("waits for a person after the repeat limit, who alone can go past the check", async () => {
    const w = await world({ checks: ["test -f never.txt"], openerMayAccept: true });
    const task = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "feature.txt");
    first.end("done");
    (await w.adapter.session()).end("done");
    expect((await w.reach(task.id, pending)).reason).toStartWith("check failed 2 times");

    expect(() => w.runner.done(task.id, { by: "opener" })).toThrow(TaskAuthorisationError);
    w.runner.done(task.id, { by: "person", pastFailedChecks: true });
    await w.reach(task.id, done);
    expect(onMain(w.folder, "feature.txt")).toBe("work");
    await w.runner.stop();
    const chat = await w.runner.chats.get(task.id);
    expect(chat?.messages.at(-1)?.text).toBe("Merged into main without passing its checks.");
  });

  test("two accepted tasks merge one after the other with no running task or other event", async () => {
    const w = await world({ checks: ["true"], doneBy: "accept" });
    try {
      const one = w.open("one");
      const first = await w.adapter.session();
      commitFile(first.request.cwd, "one.txt");
      first.end("done");
      await w.reach(one.id, pending);
      const two = w.open("two");
      const second = await w.adapter.session();
      commitFile(second.request.cwd, "two.txt");
      second.end("done");
      await w.reach(two.id, pending);

      w.runner.done(one.id, { by: "person" });
      w.runner.done(two.id, { by: "person" });
      const doneTasks = await Promise.all([
        w.reach(one.id, done),
        w.reach(two.id, done),
      ]);
      expect(doneTasks.map((task) => task.state)).toEqual(["done", "done"]);
      expect(onMain(w.folder, "one.txt")).toBe("work");
      expect(onMain(w.folder, "two.txt")).toBe("work");
    } finally {
      await w.runner.stop();
    }
  });

  test("a task done by acceptance that changed nothing is done with its last message and runs no check", async () => {
    const marker = join(await tempRoot(), "check-ran");
    const w = await world({ checks: [`touch ${marker} && false`], doneBy: "accept" });
    try {
      const task = w.open("one");
      const session = await w.adapter.session();
      session.text("nothing needed changing");
      session.end("done");
      const ended = await w.reach(task.id, done);
      expect(ended.result).toBe("nothing needed changing");
      expect(ended.changed).toBe(false);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await w.runner.stop();
    }
  });

  test("in a project with no checks merges once accepted", async () => {
    const w = await world({ doneBy: "checks" });
    const task = w.open("one");
    const session = await w.adapter.session();
    commitFile(session.request.cwd, "doc.md");
    session.end("done");
    expect((await w.reach(task.id, pending)).reason).toBe("waiting for you to accept the task");
    w.runner.done(task.id, { by: "person" });
    await w.reach(task.id, done);
    expect(onMain(w.folder, "doc.md")).toBe("work");
    await w.runner.stop();
  });

  test("starts from the remote's latest main in a project with no prepare step", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const remote = join(root, "origin.git");
    makeProject(folder, { remote: "origin", checks: ["true"] });
    git(root, ["clone", "-q", "--bare", folder, remote]);
    git(folder, ["remote", "add", "origin", remote]);
    git(folder, ["fetch", "-q", "origin"]);
    const other = join(root, "other");
    git(root, ["clone", "-q", remote, other]);
    git(other, ["config", "user.name", "test"]);
    git(other, ["config", "user.email", "test@example.com"]);
    commitFile(other, "newer.txt");
    git(other, ["push", "-q", "origin", "main"]);
    const w = openWorld({ root });
    w.open("one");
    const session = await w.adapter.session();
    expect(existsSync(join(session.request.cwd, "newer.txt"))).toBe(true);
    await w.runner.stop();
  });

  test("ends without an agent when preparing finds nothing to do", async () => {
    const w = await world({ checks: ["true"], prepare: ["echo NOTHING_TO_DO"] });
    const task = w.open("one");
    await w.reach(task.id, done);
    expect(w.adapter.sessions).toHaveLength(0);
    await w.runner.stop();
    const chat = await w.runner.chats.get(task.id);
    expect(chat?.messages.map((message) => message.role)).toEqual(["note"]);
  });

  test("gives a reply to the running session, which goes on", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const session = await w.adapter.session();
    await w.runner.reply(task.id, "also the docs");
    await w.reach(task.id, (now) => now.messages.at(-1)?.delivered === true);
    expect(session.messages).toEqual(["also the docs"]);
    expect(session.stopCalls).toBe(0);
    commitFile(session.request.cwd, "feature.txt");
    session.end("done");
    await w.reach(task.id, pending);
    expect(w.adapter.sessions).toHaveLength(1);
    await w.runner.stop();
  });

  test("starts the next round with a reply the session does not take", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const first = await w.adapter.session();
    w.runner.tasks.reply(task.id, "do it the other way");
    const second = await w.adapter.session();
    expect(first.stopCalls).toBe(1);
    expect(second.request.prompt).toContain("do it the other way");
    commitFile(second.request.cwd, "other.txt");
    second.end("done");
    await w.reach(task.id, pending);
    await w.runner.stop();
  });

  test("stops a later round too for a reply the session does not take", async () => {
    const w = await world({ checks: ["test -f feature.txt"] });
    const task = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "other.txt");
    first.end("done");
    const second = await w.adapter.session();
    w.runner.tasks.reply(task.id, "name it feature.txt");
    const third = await w.adapter.session();
    expect(second.stopCalls).toBe(1);
    expect(third.request.prompt).toContain("name it feature.txt");
    await w.runner.stop();
  });

  test("goes back to work with a merge conflict as the message", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "same.txt", "task\n");
    first.end("done");
    await w.reach(task.id, pending);
    commitFile(w.folder, "same.txt", "main\n");
    w.runner.done(task.id, { by: "person" });
    const second = await w.adapter.session();
    expect(second.request.prompt).toContain("conflicts with the latest main");
    expect(w.runner.tasks.get(task.id)).toMatchObject({ state: "working", step: "work" });
    await w.runner.stop();
  });

  test("waits for a person when its agent fails", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    (await w.adapter.session()).end("failed", { message: "not signed in" });
    expect((await w.reach(task.id, pending)).reason).toContain("not signed in");
    await w.runner.reply(task.id, "signed in now");
    const again = await w.adapter.session();
    expect(again.request.prompt).toContain("signed in now");
    await w.runner.stop();
  });

  test("cut off with work not committed goes on after main moved, is told once, and loses nothing", async () => {
    const w = await world({ prepare: ["true"], checks: ["true"] });
    commitFile(w.folder, "shared.txt", "1\n2\n3\n4\n5\n");
    const task = w.open("one");
    const session = await w.adapter.session();
    const tree = session.request.cwd;
    writeFileSync(join(tree, "shared.txt"), "1\n2\n3\n4\nfive\n");
    writeFileSync(join(tree, "new.txt"), "new\n");
    session.end("wall");
    await w.reach(task.id, pending);
    commitFile(w.folder, "shared.txt", "one\n2\n3\n4\n5\n");
    await w.runner.reply(task.id, "Go on.");
    const again = await w.adapter.session();
    expect(again.request.prompt).toContain("Go on.");
    expect(again.request.prompt.match(/Your unfinished changes were committed as [0-9a-f]{12}\./g)).toHaveLength(1);
    again.end("done");
    await w.reach(task.id, pending);
    w.runner.done(task.id, { by: "person" });
    await w.reach(task.id, done);
    expect(onMain(w.folder, "shared.txt")).toBe("one\n2\n3\n4\nfive");
    expect(onMain(w.folder, "new.txt")).toBe("new");
    await w.runner.stop();
  });

  test("whose preparation fails gives its agent's place to the next task", async () => {
    const w = await world(
      { prepare: ["test ! -f ../../block"], checks: ["true"], queues: { default: { agents: ["fake"], places: 2 } } },
      { agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } } },
    );
    writeFileSync(join(w.folder, "block"), "");
    const first = w.open("one");
    await w.reach(first.id, pending);
    rmSync(join(w.folder, "block"));
    const second = w.open("two");
    const session = await w.adapter.session();
    expect(session.request.cwd).toBe(w.project().worktreePath(second.id));
    await w.runner.stop();
  });

  test("does not accept the old work when the round of a reply fails", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "feature.txt");
    first.end("done");
    await w.reach(task.id, pending);
    await w.runner.reply(task.id, "rewrite it");
    (await w.adapter.session()).end("failed");
    await w.reach(task.id, pending);
    expect(() => w.runner.done(task.id, { by: "person" })).toThrow("reply");
    await w.runner.stop();
  });

  test("a merge whose record fails after main moved is logged as merged, record failed", async () => {
    const w = await world({ checks: ["true"], doneBy: "checks" });
    const task = w.open("one");
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      const originalPutMany = w.store.putMany.bind(w.store);
      w.store.putMany = (writes, cause) => {
        if (writes.some((write) => write.type === "task") && cause === "tasks:merged") throw new Error("disk full");
        return originalPutMany(writes, cause);
      };
      session.end("done");
      const failed = await w.reach(
        task.id,
        (current) =>
          current.state === "queued" &&
          current.messages.some((message) => message.text.includes("merge failed")),
      );
      const newHead = git(w.folder, ["rev-parse", "main"]);
      const line = w.logged.find(
        (entry) => entry.includes(`task ${task.id}`) && entry.includes("merged, record failed"),
      );
      expect(line).toBeDefined();
      expect(line).toContain(newHead);
      expect(line).toContain("disk full");
      expect(line?.toLowerCase()).not.toContain("conflict");
      expect(failed.messages.at(-1)?.text.toLowerCase()).not.toContain("conflict");
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("starts a waiting task when the agent place frees after the last task change", async () => {
    const w = await world(
      { checks: ["test -f never.txt"], queues: { default: { places: 2, agents: ["fake"] } } },
      { agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } } },
    );
    const one = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "other.txt");
    first.end("done");
    // The second round holds the only place, taken by the chat itself.
    const second = await w.adapter.session();
    w.open("two");
    w.runner.tasks.close(one.id);
    expect((await w.adapter.session()).request.prompt).toContain("do two");
    expect(second.stopCalls).toBe(1);
    await w.runner.stop();
  });

  test("a person's message in a project's chat is answered while a task holds the only place, and the place goes to the task that waits", async () => {
    const w = await world(
      { checks: ["true"], queues: { default: { places: 2, agents: ["fake"] } } },
      { agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } } },
    );
    const one = w.open("one");
    const first = await w.adapter.session();
    const two = w.open("two");
    w.runner.chats.open({ id: "project-p", agent: "fake", folder: w.folder });
    const answered = w.runner.chats.sendMessage("project-p", { text: "how is it going?" });
    const chat = await w.adapter.session();
    expect(chat.request.prompt).toContain("how is it going?");
    // The task waits for the task alone, during the chat's reply and after it.
    const reason = `waiting for an agent in queue "default": waiting for fake: 1 of 1 session in use (running: ${one.id})`;
    expect(w.runner.tasks.get(two.id)).toMatchObject({ state: "queued", reason });
    chat.end("done");
    await answered;
    w.runner.tasks.startQueued(undefined, { owner: { type: "project", id: "p" } });
    expect(w.runner.tasks.get(two.id)).toMatchObject({ state: "queued", reason });
    // A person's message to a task goes on under the task's place.
    await w.runner.reply(one.id, "and hurry");
    await w.reach(one.id, (now) => now.messages.at(-1)?.delivered === true);
    expect(first.messages).toEqual(["and hurry"]);
    expect(w.adapter.sessions).toHaveLength(2);
    first.end("done");
    expect((await w.adapter.session()).request.prompt).toContain("do two");
    await w.runner.stop();
  });

  test("a person's message in a task's chat does not give its round a place of its own", async () => {
    const w = await world(
      { checks: ["test -f never.txt"], queues: { default: { places: 2, agents: ["fake"] } } },
      { agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } } },
    );
    const one = w.open("one");
    const first = await w.adapter.session();
    commitFile(first.request.cwd, "other.txt");
    // The running agent does not take the message: its round ends, and the next one answers it.
    first.sendMessage = () => Promise.resolve(false);
    await w.runner.reply(one.id, "try again");
    const next = await w.adapter.session();
    expect(next.request.prompt).toContain("try again");
    const two = w.open("two");
    w.runner.tasks.startQueued(undefined, { owner: { type: "project", id: "p" } });
    expect(w.runner.tasks.get(two.id)?.reason ?? "it started").toContain(`1 of 1 session in use (running: ${one.id})`);
    await w.runner.stop();
  });

  test("a round that waited for a place: the time of its step begins when its agent starts", async () => {
    let now = 1_000_000;
    const w = await world(
      { checks: ["test -f never.txt"], queues: { default: { places: 2, agents: ["fake"] } } },
      { agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } }, clock: () => now },
    );
    const begun = (id: string): number | undefined => {
      const link = w.runner.tasks.get(id)?.links?.findLast((item) => item.state === "open");
      return link?.reenteredAt?.at(-1) ?? link?.startedAt;
    };
    const one = w.open("one");
    const first = await w.adapter.session();
    const two = w.open("two");
    commitFile(first.request.cwd, "other.txt");
    const waits = Promise.withResolvers<void>();
    const unwatch = w.runner.chats.watchPlace(one.id, (place) => {
      if (place.waits) waits.resolve();
    });
    // The check of the first task frees the place for the second, and its failure sends the first back to work.
    first.end("done");
    const other = await w.adapter.session();
    expect(other.request.prompt).toContain("do two");
    await waits.promise;
    expect(begun(one.id)).toBe(1_000_000);
    now += 300_000;
    w.runner.tasks.close(two.id);
    await w.adapter.session();
    expect(w.runner.chats.waitsForPlace(one.id)).toBe(false);
    expect(begun(one.id)).toBe(1_300_000);
    unwatch();
    await w.runner.stop();
  });

  test("closing it stops the running session", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const session = await w.adapter.session();
    w.runner.tasks.close(task.id);
    await w.runner.stop();
    expect(session.stopCalls).toBe(1);
  });

  test("shares one agent limit with the tasks of every project", async () => {
    const w = await world(
      { checks: ["true"] },
      {
        projects: ["p", "q"],
        agents: { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } },
      },
    );
    w.open("one");
    const two = w.open("two", {}, "q");
    const first = await w.adapter.session();
    const waiting = await w.reach(two.id, (task) => task.reason?.includes("fake") === true);
    expect(waiting.state).toBe("queued");
    // Starting through a project, as the MCP tools do, meets the same limit.
    w.project("q").tasks.startQueued(undefined, { owner: { type: "project", id: "q" } });
    expect(w.runner.tasks.get(two.id)?.state).toBe("queued");
    expect(w.adapter.sessions).toHaveLength(1);
    first.end("done");
    const second = await w.adapter.session();
    expect(second.request.prompt).toContain("do two");
    await w.runner.stop();
  });
});

describe("a review", () => {
  test("reads the reviewed task's worktree read-only, and a stale one blocks accepting", async () => {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const session = await w.adapter.session();
    commitFile(session.request.cwd, "feature.txt");
    session.end("done");
    await w.reach(task.id, pending);

    const head = git(session.request.cwd, ["rev-parse", "HEAD"]);
    const review = w.project().openTask({
      owner: { type: "project", id: "p" },
      opener: { type: "session", id: "lead" },
      message: "look for races",
      review: { of: task.id, commit: "opened-before" },
      rules: {},
    });
    const reader = await w.adapter.session();
    expect(reader.request.cwd).toBe(session.request.cwd);
    expect(reader.request.access.background).toBe(true);
    expect(reader.request.access.readOnly).toBeUndefined();
    reader.text("No races.");
    reader.end("done");
    const read = await w.reach(review.id, done);
    expect(read.result).toBe("No races.");
    expect(read.review?.commit).toBe(head);
    expect(existsSync(w.project().worktreePath(review.id))).toBe(false);

    commitFile(session.request.cwd, "later.txt");
    expect(() => w.runner.done(task.id, { by: "person" })).toThrow("latest review");
    await w.runner.stop();
  });
});

describe("the commit a review read", () => {
  async function reviewing() {
    const w = await world({ checks: ["true"] });
    const task = w.open("one");
    const session = await w.adapter.session();
    commitFile(session.request.cwd, "feature.txt");
    session.end("done");
    await w.reach(task.id, pending);
    const read = git(session.request.cwd, ["rev-parse", "HEAD"]);
    const review = w.project().openTask({
      owner: { type: "project", id: "p" },
      opener: { type: "session", id: "lead" },
      message: "look",
      review: { of: task.id, commit: read },
      rules: {},
    });
    const reader = await w.adapter.session();
    return { ...w, task, review, reader, read, cwd: session.request.cwd };
  }

  test("is the one it started on, not one made while it ran", async () => {
    const w = await reviewing();
    commitFile(w.cwd, "unseen.txt");
    w.reader.end("done");
    expect((await w.reach(w.review.id, done)).review?.commit).toBe(w.read);
    expect(() => w.runner.done(w.task.id, { by: "person" })).toThrow("latest review");
    await w.runner.stop();
  });

  test("stays so when the review goes on after a restart", async () => {
    const w = await reviewing();
    await w.runner.stop();
    commitFile(w.cwd, "unseen.txt");
    const again = openWorld({ root: w.root });
    (await again.adapter.session()).end("done");
    expect((await again.reach(w.review.id, done)).review?.commit).toBe(w.read);
    await again.runner.stop();
  });
});

describe("after the server is stopped", () => {
  test("a prepare cut off by the stop stays at prepare and runs again after a restart", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "prepare-started");
    const pidFile = join(root, "prepare.pid");
    const ran = join(root, "prepare-ran");
    const script = `echo $$ > '${pidFile}'; if [ ! -f '${started}' ]; then touch '${started}'; ${holdLine(root)}; fi; echo ran >> '${ran}'`;
    makeProject(folder, { prepare: [script], checks: ["true"], doneBy: "accept" });
    const w = openWorld({ root });
    const task = w.open("one");
    try {
      await waitForFile(started);
      const pid = await waitForPid(pidFile);
      await w.runner.stop();
      await waitForGone(pid);
      const stopped = w.runner.tasks.get(task.id);
      expect(stopped).toMatchObject({ state: "working", step: "prepare" });
      expect(stopped?.lastFailure).toBeUndefined();
      expect(stopped?.reason).toBeUndefined();
      expect(stopped?.messages).toHaveLength(1);
      w.store.close();

      const again = openWorld({ root });
      try {
        const session = await again.adapter.session();
        expect(session.request.cwd).toBe(again.project().worktreePath(task.id));
        expect(again.runner.tasks.get(task.id)?.step).toBe("work");
        expect(readFileSync(ran, "utf8")).toBe("ran\n");
      } finally {
        await again.runner.stop();
        again.store.close();
      }
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a check cut off by the stop stays at check and runs again after a restart", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "check-started");
    const pidFile = join(root, "check.pid");
    const ran = join(root, "check-ran");
    const script = `echo $$ > '${pidFile}'; if [ ! -f '${started}' ]; then touch '${started}'; ${holdLine(root)}; fi; echo ran >> '${ran}'`;
    makeProject(folder, { checks: [script], doneBy: "accept" });
    const w = openWorld({ root });
    const task = w.open("one");
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await waitForFile(started);
      const pid = await waitForPid(pidFile);
      await w.runner.stop();
      await waitForGone(pid);
      const stopped = w.runner.tasks.get(task.id);
      expect(stopped).toMatchObject({ state: "working", step: "check", checked: -1, fails: 0 });
      expect(stopped?.lastFailure).toBeUndefined();
      expect(stopped?.messages.some((message) => message.text.includes("checks failed"))).toBe(false);
      expect(readCheckRecord(w.store, folder, task.id)).toBeUndefined();
      w.store.close();

      const again = openWorld({ root });
      try {
        const checked = await again.reach(task.id, (current) => current.state === "pending");
        expect(checked.reason).toBe("waiting for you to accept the task");
        expect(checked.checked).toBe(checked.head);
        expect(readFileSync(ran, "utf8")).toBe("ran\n");
      } finally {
        await again.runner.stop();
        again.store.close();
      }
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a merge cut off by the stop is redone once after a restart", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "merge-started");
    const pidFile = join(root, "merge.pid");
    const ran = join(root, "merge-ran");
    const script = `echo $$ > '${pidFile}'; if [ ! -f '${started}' ]; then touch '${started}'; ${holdLine(root)}; fi; echo ran >> '${ran}'`;
    makeProject(folder, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 1 },
      doneBy: "checks",
    });
    const w = openWorld({ root });
    const task = w.open("one");
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      const before = git(folder, ["rev-list", "--count", "main"]);
      session.end("done");
      await waitForFile(started);
      const pid = await waitForPid(pidFile);
      await w.runner.stop();
      await waitForGone(pid);
      const stopped = w.runner.tasks.get(task.id);
      expect(stopped).toMatchObject({ state: "working", step: "merge", merged: -1 });
      expect(stopped?.messages.some((message) => message.text.includes("check of the merged branch failed"))).toBe(false);
      expect(existsSync(join(folder, "feature.txt"))).toBe(false);
      w.store.close();

      const again = openWorld({ root });
      try {
        const doneTask = await again.reach(task.id, (current) => current.state === "done");
        expect(doneTask.merged).toBe(doneTask.head);
        expect(onMain(folder, "feature.txt")).toBe("work");
        expect(readFileSync(ran, "utf8")).toBe("ran\n");
        expect(git(folder, ["rev-list", "--count", "main"])).toBe(String(Number(before) + 2));
        expect(
          doneTask.messages.some((message) =>
            message.text.includes("check of the merged branch failed"),
          ),
        ).toBe(false);
      } finally {
        await again.runner.stop();
        again.store.close();
      }
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a merge whose main was already written finishes on restart without applying it again", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "merge-started");
    const script = `touch '${started}'; ${holdLine(root)}`;
    makeProject(folder, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 1 },
      doneBy: "accept",
    });
    const w = openWorld({ root });
    const task = w.open("one");
    const gate = gateWorktreePath(folder, w.project().settings(), "merge-queue");
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      const commit = git(session.request.cwd, ["rev-parse", "HEAD"]);
      session.end("done");
      await w.reach(task.id, pending);
      w.runner.tasks.accept(task.id, "person");
      await waitForFile(started);
      await w.runner.stop();
      expect(w.runner.tasks.get(task.id)).toMatchObject({ state: "working", step: "merge" });
      expectCleanMain(folder, gate);
      git(folder, ["merge", "--no-ff", "-m", "merge feature", commit]);
      const mergedCount = git(folder, ["rev-list", "--count", "main"]);
      expectCleanMain(folder, gate);
      w.store.close();

      const again = openWorld({ root });
      try {
        const doneTask = await again.reach(task.id, (current) => current.state === "done");
        expect(doneTask.merged).toBe(doneTask.head);
        expect(onMain(folder, "feature.txt")).toBe("work");
        expect(git(folder, ["rev-list", "--count", "main"])).toBe(mergedCount);
        expectCleanMain(folder, gate);
      } finally {
        await again.runner.stop();
        again.store.close();
      }
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a failed merge leaves the main checkout clean and no gate behind", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, {
      checks: ["true"],
      mergedCheck: { commands: ["false"], batch: 1 },
      doneBy: "accept",
    });
    const w = openWorld({ root });
    const task = w.open("one");
    const gate = gateWorktreePath(folder, w.project().settings(), "merge-queue");
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await w.reach(task.id, pending);
      w.runner.done(task.id, { by: "person" });
      await w.reach(task.id, (current) =>
        current.messages.some((message) =>
          message.text.includes("check of the merged branch failed"),
        ),
      );
      expect(existsSync(join(folder, "feature.txt"))).toBe(false);
      expectCleanMain(folder, gate);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a stop during a batch merged check stops its command and keeps the tasks in merge", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "batch-started");
    const pidFile = join(root, "batch.pid");
    const childFile = join(root, "batch-child.pid");
    const script = [
      "trap '' TERM",
      `echo $$ > '${pidFile}'`,
      `(trap '' TERM; ${holdLine(root)}) &`,
      `echo $! > '${childFile}'`,
      `touch '${started}'`,
      "wait",
    ].join("\n");
    makeProject(folder, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 2 },
      queues: { default: { places: 2, agents: ["fake"] } },
      doneBy: "checks",
    });
    const home = join(root, "home");
    const setupStore = openStore({ path: join(root, "store.sqlite") });
    hookTaskSaves(setupStore);
    const projects = openProjects({ store: setupStore, projectPath: folder, home });
    let firstId = "";
    let secondId = "";
    for (const id of ["a", "b"]) {
      const task = projects.openTask({
        id,
        owner: { type: "project", id: "p" },
        opener: { type: "session", id: "lead" },
        message: `do ${id}`,
        rules: {},
      });
      projects.tasks.start(task.id);
      const ensured = projects.ensureWorktree(task.id);
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitFile(ensured.path, `${id}.txt`);
      projects.tasks.finishWork(task.id);
      await projects.runChecks(task.id);
      if (id === "a") firstId = task.id;
      else secondId = task.id;
    }
    const secondMerge = projects.tasks.runMerge(secondId);
    projects.tasks.stopActive();
    await secondMerge;
    setupStore.close();
    const w = openWorld({ root });
    let pid: number | undefined;
    let childPid: number | undefined;
    try {
      await waitForFile(started);
      pid = await waitForPid(pidFile);
      childPid = await waitForPid(childFile);
      const before = git(folder, ["rev-parse", "main"]);
      await w.runner.stop();
      await waitForGone(pid, 250);
      await waitForGone(childPid, 250);
      expect(w.runner.tasks.get(firstId)).toMatchObject({
        state: "working",
        step: "merge",
        merged: -1,
      });
      expect(w.runner.tasks.get(secondId)).toMatchObject({
        state: "working",
        step: "merge",
        merged: -1,
      });
      expect(git(folder, ["rev-parse", "main"])).toBe(before);
    } finally {
      await killGroupsNaming(root);
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a stop just before a check command starts runs no check and records nothing", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const marker = join(root, "check-ran");
    makeProject(folder, { checks: [`touch '${marker}'`], doneBy: "accept" });
    const w = openWorld({ root });
    const task = w.open("one");
    let stopping: Promise<void> | undefined;
    const reached = Promise.withResolvers<void>();
    const unwatch = w.store.watch((fact) => {
      if (fact.object?.type !== "task" || fact.object.id !== task.id) return;
      if (stopping !== undefined) return;
      const current = w.runner.tasks.get(task.id);
      if (current?.state === "working" && current.step === "check") {
        stopping = w.runner.stop();
        reached.resolve();
      }
    });
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await reached.promise;
      await stopping;
      expect(existsSync(marker)).toBe(false);
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "check",
        checked: -1,
      });
      expect(readCheckRecord(w.store, folder, task.id)).toBeUndefined();
    } finally {
      unwatch();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a stop just before a merge command starts runs no merge and leaves no gate", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const marker = join(root, "merge-ran");
    makeProject(folder, {
      checks: ["true"],
      mergedCheck: { commands: [`touch '${marker}'`], batch: 1 },
      doneBy: "checks",
    });
    const w = openWorld({ root });
    const task = w.open("one");
    const gate = gateWorktreePath(folder, w.project().settings(), "merge-queue");
    let stopping: Promise<void> | undefined;
    const reached = Promise.withResolvers<void>();
    const unwatch = w.store.watch((fact) => {
      if (fact.object?.type !== "task" || fact.object.id !== task.id) return;
      if (stopping !== undefined) return;
      const current = w.runner.tasks.get(task.id);
      if (current?.state === "working" && current.step === "merge") {
        stopping = w.runner.stop();
        reached.resolve();
      }
    });
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      const before = git(folder, ["rev-parse", "main"]);
      session.end("done");
      await reached.promise;
      await stopping;
      expect(existsSync(marker)).toBe(false);
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "merge",
        merged: -1,
      });
      expect(git(folder, ["rev-parse", "main"])).toBe(before);
      expectCleanMain(folder, gate);
    } finally {
      unwatch();
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a check command that ignores TERM has its group gone within the grace when stopped", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "check-started");
    const pidFile = join(root, "check.pid");
    const childFile = join(root, "check-child.pid");
    const script = [
      "trap '' TERM",
      `echo $$ > '${pidFile}'`,
      `(trap '' TERM; ${holdLine(root)}) &`,
      `echo $! > '${childFile}'`,
      `touch '${started}'`,
      "wait",
    ].join("\n");
    makeProject(folder, { checks: [script], doneBy: "accept" });
    const clock = stopClock();
    const w = openWorld({ root, clock });
    const task = w.open("one");
    let pid: number | undefined;
    let childPid: number | undefined;
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await waitForFile(started);
      pid = await waitForPid(pidFile);
      childPid = await waitForPid(childFile);
      const startedAt = clock.elapsed;
      await w.runner.stop();
      expect(clock.elapsed - startedAt).toBeLessThanOrEqual(KILL_GRACE_MS + DRAIN_GRACE_MS);
      await waitForGone(pid);
      await waitForGone(childPid);
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "check",
        checked: -1,
      });
      expect(readCheckRecord(w.store, folder, task.id)).toBeUndefined();
    } finally {
      await killGroupsNaming(root);
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a merge command that ignores TERM has its group gone when the stop returns", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    const started = join(root, "merge-started");
    const pidFile = join(root, "merge.pid");
    const childFile = join(root, "merge-child.pid");
    const script = [
      "trap '' TERM",
      `echo $$ > '${pidFile}'`,
      `(trap '' TERM; ${holdLine(root)}) &`,
      `echo $! > '${childFile}'`,
      `touch '${started}'`,
      "wait",
    ].join("\n");
    makeProject(folder, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 1 },
      doneBy: "checks",
    });
    const clock = stopClock();
    const w = openWorld({ root, clock });
    const task = w.open("one");
    const gate = gateWorktreePath(folder, w.project().settings(), "merge-queue");
    let pid: number | undefined;
    let childPid: number | undefined;
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await waitForFile(started);
      pid = await waitForPid(pidFile);
      childPid = await waitForPid(childFile);
      const startedAt = clock.elapsed;
      await w.runner.stop();
      expect(clock.elapsed - startedAt).toBeLessThanOrEqual(KILL_GRACE_MS + DRAIN_GRACE_MS);
      await waitForGone(pid);
      await waitForGone(childPid);
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "merge",
        merged: -1,
      });
      expectCleanMain(folder, gate);
    } finally {
      await killGroupsNaming(root);
      await w.runner.stop();
      w.store.close();
    }
  });

  test("more than three stops in a row during work do not count toward the repeat limit", async () => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { checks: ["true"], doneBy: "accept" });
    let w = openWorld({ root, follow: false });
    const task = w.open("one");
    try {
      for (let stop = 0; stop < 4; stop += 1) {
        const session = await w.adapter.session();
        if (stop === 0) expect(session.request.prompt).toContain("do one");
        else expect(session.request.prompt).toContain("Continue the task.");
        await w.runner.stop();
        w.store.close();
        w = openWorld({ root, follow: false });
      }
      const session = await w.adapter.session();
      expect(session.request.prompt).toContain("Continue the task.");
      expect(session.request.prompt).not.toContain("do one");
      expect(w.runner.tasks.get(task.id)).toMatchObject({ state: "working", step: "work" });
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("stopping a runner waits only for that runner's merge attempts", async () => {
    const rootA = await tempRoot();
    const rootB = await tempRoot();
    const started = join(rootB, "merge-started");
    const release = join(rootB, "merge-release");
    makeProject(join(rootA, "p"), { checks: ["true"], doneBy: "checks" });
    makeProject(join(rootB, "p"), {
      checks: ["true"],
      mergedCheck: {
        commands: [`touch '${started}'; ${waitLine(release)}`],
        batch: 1,
      },
      doneBy: "checks",
    });
    const a = openWorld({ root: rootA, follow: false });
    const b = openWorld({ root: rootB, follow: false });
    try {
      const task = b.open("b");
      const session = await b.adapter.session();
      commitFile(session.request.cwd, "b.txt");
      session.end("done");
      await waitForFile(started);
      let stopped = false;
      const stopping = a.runner.stop().then(() => {
        stopped = true;
      });
      for (let index = 0; index < 50; index += 1) await Promise.resolve();
      expect(stopped).toBe(true);
      await stopping;
      writeFileSync(release, "go\n");
      await b.reach(task.id, done);
    } finally {
      writeFileSync(release, "go\n");
      await Promise.allSettled([a.runner.stop(), b.runner.stop()]);
      a.store.close();
      b.store.close();
    }
  });

  test("a stop marker is cleared when a task reaches a terminal state", async () => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { checks: ["true"], doneBy: "accept" });
    const first = openWorld({ root, follow: false });
    const task = first.open("one");
    await first.adapter.session();
    await first.runner.stop();
    expect(first.store.get("task-run-stop", task.id)).toBeDefined();
    first.runner.tasks.close(task.id);
    first.store.close();
    const again = openWorld({ root, follow: false });
    try {
      expect(again.runner.tasks.get(task.id)?.state).toBe("closed");
      expect(again.store.get("task-run-stop", task.id)).toBeUndefined();
    } finally {
      await again.runner.stop();
      again.store.close();
    }
  });

  test("the closed guard in drive does not record a failure after a stop", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, { prepare: ["true"], checks: ["true"], doneBy: "checks" });
    const w = openWorld({ root });
    const started = Promise.withResolvers<void>();
    const failing = Promise.withResolvers<void>();
    const project = w.project();
    project.runPrepare = async () => {
      started.resolve();
      await failing.promise;
      throw new Error("late prepare failure");
    };
    const task = w.open("one");
    try {
      await started.promise;
      const stopping = w.runner.stop();
      failing.resolve();
      await stopping;
      expect(w.runner.tasks.get(task.id)).toMatchObject({ state: "working", step: "prepare" });
      expect(w.logged.some((line) => line.includes("task ") && line.includes("failed"))).toBe(false);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("the closed guard in merge does not record a failure after a stop", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, { checks: ["true"], doneBy: "checks" });
    const w = openWorld({ root });
    const project = w.project();
    let stopping: Promise<void> | undefined;
    const reached = Promise.withResolvers<void>();
    project.merger.merge = () => {
      queueMicrotask(() => {
        stopping = w.runner.stop();
        reached.resolve();
      });
      throw new Error("late merge failure");
    };
    const task = w.open("one");
    try {
      const session = await w.adapter.session();
      commitFile(session.request.cwd, "feature.txt");
      session.end("done");
      await reached.promise;
      await stopping;
      expect(w.runner.tasks.get(task.id)).toMatchObject({
        state: "working",
        step: "merge",
        merged: -1,
      });
      expect(w.logged.some((line) => line.includes("merge failed"))).toBe(false);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });
});

describe("after the server is killed", () => {
  /** A server on this project killed where `runner-child.ts` says it stands, with what its marker held. */
  async function killedAt(settings: Record<string, unknown> | ((root: string) => Record<string, unknown>), ...args: string[]) {
    const root = await tempRoot();
    makeProject(join(root, "p"), typeof settings === "function" ? settings(root) : settings);
    const child = Bun.spawn({
      cmd: [process.execPath, join(import.meta.dir, "../fixtures/runner-child.ts"), root, ...args],
      env: { ...process.env },
      stdout: "inherit",
      stderr: "inherit",
    });
    const marked = await waitForContent(join(root, "working"));
    child.kill("SIGKILL");
    await child.exited;
    return { root, folder: join(root, "p"), marked };
  }

  async function killed(rounds: number, extra?: string) {
    const { root, marked: cwd } = await killedAt({}, `${rounds}`, ...(extra === undefined ? [] : [extra]));
    const w = openWorld({ root });
    const task = w.runner.tasks.list()[0];
    if (task === undefined) throw new Error("no task");
    return { ...w, folder: join(root, "p"), cwd, task };
  }

  async function finish(w: Awaited<ReturnType<typeof killed>>): Promise<void> {
    const session = await w.adapter.session();
    commitFile(session.request.cwd, "feature.txt");
    session.end("done");
    await w.reach(w.task.id, pending);
    w.runner.done(w.task.id, { by: "person" });
    await w.reach(w.task.id, done);
    expect(onMain(w.folder, "feature.txt")).toBe("work");
    await w.runner.stop();
  }

  test("a first round starts again with what was recorded", async () => {
    const w = await killed(1);
    await finish(w);
    expect(w.adapter.starts).toHaveLength(1);
    expect(w.adapter.starts[0]?.prompt).toContain("do one");
    expect(w.adapter.starts[0]?.cwd).toBe(w.cwd);
  });

  test("a session that cannot be resumed is started again from the record", async () => {
    const w = await killed(2);
    (await w.adapter.session()).end("failed", { sessionId: null });
    await finish(w);
    expect(w.adapter.starts[0]?.prompt).toContain("do one");
    expect(w.adapter.starts[0]?.prompt).toContain("The checks failed");
  });

  test("a later round resumes its session", async () => {
    const w = await killed(2);
    await finish(w);
    expect(w.adapter.starts).toHaveLength(0);
    expect(w.adapter.resumes[0]?.sessionId).toBe("fake-1");
    expect(w.adapter.resumes[0]?.prompt).toContain("The checks failed");
  });

  test("a re-run in a new session posts several messages as one joined message", async () => {
    const w = await killed(2, "also two");
    (await w.adapter.session()).end("failed", { sessionId: null });
    const next = await w.adapter.session();
    const messages = await w.runner.chats.messages(w.task.id);
    const rerun = messages.findLast((message) => message.newSession === true);
    expect(rerun?.text).toBe(`do one\n\n---\n\n${defaultBrief("work")}\n\n---\n\nalso two`);
    expect(rerun?.sender).toEqual({ type: "person" });
    expect(rerun?.appended).toContain("The checks failed");
    expect(rerun?.appended).toContain("Work in this folder");
    next.end("done");
    await w.runner.stop();
  });

  // One session at a time, so a place held by a task that does not work stops the next one.
  const ONE_SESSION = { agents: { fake: { sessions: 1, wallTimeSecs: 600, stallSecs: 600 } } };

  for (const [point, mode, cause, nth] of [
    ["before a cut-off task starts again", "before", "tasks:start", "2"],
    ["between the commit of its unfinished work and the line that says so", "before", "tasks:unfinished-committed", "1"],
    ["after that line, before main is merged in", "after", "tasks:unfinished-committed", "1"],
    ["after that line, before its preparation ends", "before", "tasks:prepared", "2"],
  ] as const) {
    test(`${point}: its work is committed once, told once and merged`, async () => {
      const { root, folder } = await killedAt({ prepare: ["true"], checks: ["true"] }, mode, cause, nth);
      const w = openWorld({ root, agents: ONE_SESSION });
      const [task] = w.runner.tasks.list();
      if (task === undefined) throw new Error("no task");
      const session = await w.adapter.session();
      expect(session.request.prompt.match(/Your unfinished changes were committed as/g)).toHaveLength(1);
      session.end("done");
      await w.reach(task.id, pending);
      expect(w.runner.tasks.agentPlace(task.id)).toBeUndefined();
      const subjects = git(folder, ["log", "--format=%s", `work/${task.id}`]).split("\n");
      expect(subjects.filter((line) => line.startsWith("Unfinished work of"))).toHaveLength(1);
      w.runner.done(task.id, { by: "person" });
      await w.reach(task.id, done);
      expect(onMain(folder, "left.txt")).toBe("left");
      await w.runner.stop();
    });
  }

  for (const mode of ["before", "after"] as const) {
    test(`${mode} a failed preparation is stored: the task waits for a person and holds no place`, async () => {
      const prepare = { prepare: ["test -f ../../ready"], checks: ["true"] };
      const { root, folder } = await killedAt(prepare, mode, "tasks:prepare-failed", "1");
      const w = openWorld({ root, agents: ONE_SESSION });
      const [task] = w.runner.tasks.list();
      if (task === undefined) throw new Error("no task");
      const failed = await w.reach(task.id, pending);
      expect(failed.reason).toContain("prepare failed");
      expect(failed.agent).toBeUndefined();
      expect(w.runner.tasks.queuePlacesUsed("default")).toBe(0);
      writeFileSync(join(folder, "ready"), "");
      const next = w.open("two");
      const session = await w.adapter.session();
      expect(session.request.cwd).toBe(w.project().worktreePath(next.id));
      await w.runner.stop();
    });
  }

  test("while one task merges and another waits for it: the line stays true and both merge", async () => {
    const { root, folder, marked } = await killedAt(
      (at) => ({ checks: ["true"], doneBy: "checks", mergedCheck: { commands: [waitLine(join(at, "release"))], batch: 1 } }),
      "merges",
    );
    const [first = "", second = ""] = marked.split(" ");
    const w = openWorld({ root, agents: ONE_SESSION });
    expect(w.runner.tasks.get(first)).toMatchObject({ state: "working", step: "merge" });
    expect(w.runner.tasks.get(second)).toMatchObject({ state: "queued", reason: "waiting to merge" });
    writeFileSync(join(root, "release"), "");
    await w.reach(first, done);
    await w.reach(second, done);
    expect([onMain(folder, "one.txt"), onMain(folder, "two.txt")]).toEqual(["work", "work"]);
    await w.runner.stop();
  });

  test("and starts without the task's project: it waits in its queue, holds no place, and goes on once it is served", async () => {
    const { root } = await killedAt({}, "1");
    const without = openWorld({ root, projects: [] });
    const [task] = without.runner.tasks.list();
    expect(task).toMatchObject({ state: "queued", reason: 'project "p" is not served' });
    expect(task?.agent).toBeUndefined();
    expect(without.runner.tasks.agentPlace(task?.id ?? "")).toBeUndefined();
    await without.runner.stop();
    without.store.close();
    const w = openWorld({ root });
    const session = await w.adapter.session();
    expect(session.request.prompt).toContain("do one");
    expect(w.runner.tasks.list()[0]).toMatchObject({ state: "working", step: "work", agent: "fake" });
    await w.runner.stop();
  });
});
