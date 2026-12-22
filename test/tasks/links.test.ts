/** A task's chain is fixed when it is opened, and only the generated default runs. */

import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  KINDS_BEYOND_DEFAULT,
  TaskRuleError,
  generatedDefaultChain,
  linkProblem,
  openStore,
  openTasks,
  type ProjectSettings,
  type Task,
  type Tasks,
} from "../../src/index.ts";
import { runDoctor } from "../../src/cli/doctor.ts";
import { TASK_OBJECT_TYPE, readTasks, saveTask } from "../../src/tasks/persistence.ts";
import { checkedTaskWritesCount, git, hookTaskSaves, makeProject, openWorld } from "../fixtures/runner-world.ts";
import {
  cleanupTempRoots,
  tempRoot,
  waitForFile,
  groupOf,
  waitForGone,
  waitForGroupGone,
  waitForPid,
  waitUntil,
} from "../support.ts";
import { fixture, ok, refused } from "../connection/support.ts";
import { httpFixture } from "../connection/http-support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

const PROJECT = { type: "project", id: "p1" } as const;
const BOT = { type: "bot", id: "b1" } as const;
const OPENER = { type: "chat", id: "c1" } as const;

const SETTINGS: ProjectSettings = {
  defaultQueue: "q",
  queues: {
    q: { agents: ["fake"], places: 2 },
    checks: { agents: [], places: 1 },
    review: { agents: ["fake"], places: 1 },
  },
  checks: ["bun test"],
  checksQueue: "checks",
  review: { queue: "review", rounds: 2 },
};

async function setup(settings: ProjectSettings = SETTINGS): Promise<{
  tasks: Tasks;
  store: ReturnType<typeof openStore>;
  home: string;
  setNow(value: number): void;
  reopen(): Tasks;
}> {
  const home = await tempRoot();
  const store = openStore({ path: join(home, "store.sqlite") });
  let next = 1;
  let now = 1_000;
  const make = (): Tasks =>
    openTasks({
      store,
      clock: () => now,
      newId: () => `t${next++}`,
      projectSettings: settings,
      queuePlaces: { q: 2, checks: 1, review: 1 },
      agents: { agents: { fake: { sessions: 4, wallTimeSecs: 60, stallSecs: 10 } } },
      checks: { run: () => ({ passed: true }) },
      merge: { merge: () => ({ ok: true }) },
    });
  const tasks = make();
  return {
    tasks,
    store,
    home,
    setNow(value: number) {
      now = value;
    },
    reopen() {
      return make();
    },
  };
}

function open(tasks: Tasks, extra: { kind?: string; review?: boolean; bot?: boolean } = {}): Task {
  return tasks.open({
    owner: extra.bot === true ? BOT : PROJECT,
    opener: OPENER,
    message: "do the work",
    ...(extra.kind === undefined ? {} : { kind: extra.kind }),
    ...(extra.review === true ? { review: { of: "other", commit: "abc" } } : {}),
    rules: extra.bot === true ? { queue: "q", checks: [] } : {},
  });
}

function openWork(tasks: Tasks, id?: string): Task {
  return tasks.open({
    ...(id === undefined ? {} : { id }),
    owner: PROJECT,
    opener: OPENER,
    message: "do the work",
    rules: { queue: "q", checks: ["bun test"], doneBy: "accept" },
  });
}

function openReview(tasks: Tasks, of: string, id: string, commit = "abc"): Task {
  return tasks.open({
    id,
    owner: PROJECT,
    opener: OPENER,
    message: "review it",
    review: { of, commit },
    reviewAutomatic: true,
    rules: { queue: "review", checks: [], doneBy: "checks" },
  });
}

function must(task: Task | undefined): Task {
  if (task === undefined) throw new Error("the task is missing");
  return task;
}

describe("a task's chain is fixed at opening", () => {
  test("a project task stores the generated default, and later settings do not change it", async () => {
    const { tasks } = await setup();
    const task = open(tasks);
    const expected = generatedDefaultChain(SETTINGS, "q").links;
    expect(task.chain).toEqual(expected);
    tasks.setProjectSettings("p1", {
      ...SETTINGS,
      checks: ["other"],
      review: undefined,
    });
    expect(tasks.get(task.id)?.chain).toEqual(expected);
    expect(tasks.get(task.id)?.chain).not.toEqual(generatedDefaultChain({ ...SETTINGS, checks: ["other"] }, "q").links);
  });

  test("kind code is accepted, and any other kind is refused", async () => {
    const { tasks } = await setup();
    expect(open(tasks, { kind: "code" }).chain?.map((link) => link.kind)).toEqual(["code", "check", "review"]);
    expect(() => open(tasks, { kind: "check" })).toThrow(KINDS_BEYOND_DEFAULT);
    expect(() => open(tasks, { kind: "plan" })).toThrow(TaskRuleError);
    expect(() => open(tasks, { kind: "plan" })).toThrow(/not a kind/);
  });

  test("a project whose kinds are not the generated default cannot open a task", async () => {
    const { tasks } = await setup({
      ...SETTINGS,
      defaultKind: "code",
      kinds: {
        code: { doer: "agent", queue: "q", brief: "work.md", changes: true, reviews: false, then: "check" },
        check: { doer: "exec", queue: "checks", run: ["another"] },
      },
    });
    expect(() => open(tasks)).toThrow(KINDS_BEYOND_DEFAULT);
    expect(tasks.list()).toEqual([]);
  });

  test("a bot task and a review task store no chain", async () => {
    const { tasks } = await setup();
    expect(open(tasks, { bot: true }).chain).toBeUndefined();
    expect(open(tasks, { review: true }).chain).toBeUndefined();
  });

  test("a stored chain keeps a check command's failed-test rerun", async () => {
    const checks = [
      {
        run: "bun test",
        failed: { match: "FAIL (.+)", rerun: "bun test {name}", max: 3 },
      },
    ];
    const settings = { ...SETTINGS, checks };
    const { tasks } = await setup(settings);
    const task = open(tasks);
    expect(task.chain).toEqual(generatedDefaultChain(settings, "q").links);
    expect(tasks.get(task.id)?.chain).toEqual(task.chain);
    expect(tasks.get(task.id)?.chain?.[1]?.commands).toEqual(checks);
  });

  test("open_task takes kind over MCP and HTTP, and refuses the others", async () => {
    const f = await fixture();
    const opened = await ok(f, "open_task", {
      project: "alpha",
      title: "code",
      text: "do code",
      kind: "code",
    });
    expect(f.alpha.tasks.get(String(opened.task))?.chain?.map((link) => link.kind)).toEqual([
      "code",
      "check",
    ]);
    expect(
      await refused(f, "open_task", {
        project: "alpha",
        title: "check",
        text: "do check",
        kind: "check",
      }),
    ).toContain(KINDS_BEYOND_DEFAULT);
    await f.stop();

    const h = await httpFixture();
    const httpOpened = await h.api.openTask("alpha", {
      title: "code",
      text: "do code",
      kind: "code",
    });
    expect(h.alpha.tasks.get(httpOpened.id)?.chain?.map((link) => link.kind)).toEqual([
      "code",
      "check",
    ]);
    await expect(
      h.api.openTask("alpha", { title: "check", text: "do check", kind: "check" }),
    ).rejects.toThrow(KINDS_BEYOND_DEFAULT);
    await h.stop();
  });

  test("a stored task with no chain loads and finishes by today's steps", async () => {
    const { tasks, store } = await setup();
    const opened = open(tasks);
    const stored = store.get(TASK_OBJECT_TYPE, opened.id);
    if (stored === undefined) throw new Error("the task was not stored");
    const { chain: _chain, ...data } = stored.data;
    store.put(TASK_OBJECT_TYPE, opened.id, data, "test:old-record");
    const loaded = tasks.get(opened.id);
    expect(loaded?.chain).toBeUndefined();
    expect(loaded?.step).toBeUndefined();
    tasks.start(opened.id);
    tasks.finishWork(opened.id, { result: "done" });
    tasks.checkPassed(opened.id);
    const accepted = tasks.accept(opened.id, "person");
    expect(accepted.state === "working" ? tasks.completeMerge(opened.id).state : accepted.state).toBe("done");
    expect(tasks.get(opened.id)?.chain).toBeUndefined();
  });
});

function links(task: Task) {
  return task.links ?? [];
}

async function countTaskFacts(store: ReturnType<typeof openStore>, after: number): Promise<number> {
  let count = 0;
  for await (const fact of store.read({ after })) {
    if (fact.object?.type === TASK_OBJECT_TYPE) count += 1;
  }
  return count;
}

function stripChainAndLinks(
  store: ReturnType<typeof openStore>,
  id: string,
): void {
  const stored = store.get(TASK_OBJECT_TYPE, id);
  if (stored === undefined) throw new Error(`task ${id} was not stored`);
  const { chain: _chain, links: _links, ...data } = stored.data;
  store.put(TASK_OBJECT_TYPE, id, data, "test:old-working-record");
}

async function tasksDoctorLine(home: string) {
  const lines = await runDoctor({
    home,
    port: 8766,
    service: { platform: "linux", label: "l", program: ["bun", "x"], home, port: 8766, path: "" },
    host: {
      platform: "linux",
      uid: 1,
      userHome: "/nowhere",
      run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
      write: () => undefined,
      remove: () => undefined,
      exists: () => false,
    },
    path: "",
    portFree: () => Promise.resolve(true),
  });
  return lines.find((line) => line.check === "tasks");
}

describe("links record what each step ran", () => {
  test("numbering through a pass, a failed check and its return to the same code link", async () => {
    const { tasks, setNow } = await setup();
    const opened = openWork(tasks);
    expect(opened.links).toBeUndefined();
    setNow(1_100);
    let task = tasks.start(opened.id);
    expect(links(task)).toEqual([
      {
        id: `${opened.id}-1`,
        number: 1,
        kind: "code",
        state: "open",
        startedAt: 1_100,
      },
    ]);
    setNow(1_200);
    task = tasks.finishWork(opened.id, { commit: "c1" });
    expect(links(task)[0]).toMatchObject({
      id: `${opened.id}-1`,
      kind: "code",
      state: "passed",
      startedAt: 1_100,
      endedAt: 1_200,
      commit: "c1",
    });
    expect(links(task)[1]).toMatchObject({
      id: `${opened.id}-2`,
      number: 2,
      kind: "check",
      state: "open",
      startedAt: 1_200,
    });
    setNow(1_300);
    task = tasks.checkFailed(opened.id, "tests failed");
    // Its check held no place, so it waits for one before its code link goes on.
    expect(task.state).toBe("queued");
    expect(links(task)[0]).toMatchObject({ state: "passed" });
    expect(linkProblem(task)).toBeUndefined();
    task = tasks.start(opened.id);
    expect(links(task)).toHaveLength(2);
    expect(links(task)[0]).toMatchObject({
      id: `${opened.id}-1`,
      number: 1,
      kind: "code",
      state: "open",
      reenteredAt: [1_300],
    });
    expect(links(task)[1]).toMatchObject({
      id: `${opened.id}-2`,
      kind: "check",
      state: "returned",
      returnedBy: "failure",
      returnedTo: 1,
      endedAt: 1_300,
    });
    // A round that waited for a place: the time of the present run is moved on, never past now, and no other.
    setNow(1_350);
    tasks.roundWaited(opened.id, 20);
    expect(links(tasks.get(opened.id) ?? task)[0]).toMatchObject({ startedAt: 1_100, reenteredAt: [1_320] });
    tasks.roundWaited(opened.id, 500);
    expect(links(tasks.get(opened.id) ?? task)[0]).toMatchObject({ startedAt: 1_100, reenteredAt: [1_350] });
    expect(links(tasks.get(opened.id) ?? task)[1]).toMatchObject({ startedAt: 1_200, endedAt: 1_300 });
    setNow(1_400);
    task = tasks.finishWork(opened.id, { commit: "c2" });
    expect(links(task)[0]).toMatchObject({ state: "passed", commit: "c2", endedAt: 1_400 });
    // Its work ended: nothing is left to move.
    tasks.roundWaited(opened.id, 10);
    expect(tasks.get(opened.id)).toEqual(task);
    expect(links(task)[2]).toMatchObject({
      id: `${opened.id}-3`,
      number: 3,
      kind: "check",
      state: "open",
      startedAt: 1_400,
    });
    setNow(1_500);
    task = tasks.checkPassed(opened.id);
    expect(task).toMatchObject({ state: "pending", reason: "waiting for you to accept the task" });
    expect(links(task)[2]).toMatchObject({ state: "passed", endedAt: 1_500 });
    expect(links(task).filter((link) => link.state === "open")).toHaveLength(0);
    expect(linkProblem(task)).toBeUndefined();
  });

  test("a review's major finding returns to the same code link, then new check and review links follow", async () => {
    const { tasks, setNow } = await setup();
    const opened = openWork(tasks);
    tasks.start(opened.id);
    tasks.finishWork(opened.id, { commit: "c1" });
    tasks.checkPassed(opened.id);
    openReview(tasks, opened.id, "r1", "c1");
    setNow(2_100);
    let task = tasks.reviewStarted(opened.id);
    expect(task.step).toBe("review");
    expect(links(task)[2]).toMatchObject({
      id: `${opened.id}-3`,
      number: 3,
      kind: "review",
      state: "open",
      reviewTaskId: "r1",
      commit: "c1",
      startedAt: 2_100,
    });
    setNow(2_200);
    task = tasks.reply(opened.id, "These are findings from the review of task", {
      sender: { type: "server" },
    });
    expect(task.state).toBe("queued");
    expect(links(task)[2]).toMatchObject({
      state: "returned",
      returnedBy: "failure",
      returnedTo: 1,
      endedAt: 2_200,
    });
    setNow(2_300);
    task = tasks.start(opened.id);
    expect(links(task)).toHaveLength(3);
    expect(links(task)[0]).toMatchObject({
      id: `${opened.id}-1`,
      state: "open",
      reenteredAt: [2_300],
    });
    setNow(2_400);
    task = tasks.finishWork(opened.id, { commit: "c2" });
    expect(links(task)[3]).toMatchObject({
      id: `${opened.id}-4`,
      number: 4,
      kind: "check",
      state: "open",
    });
    setNow(2_500);
    task = tasks.checkPassed(opened.id);
    openReview(tasks, opened.id, "r2", "c2");
    setNow(2_600);
    task = tasks.reviewStarted(opened.id, "r2");
    expect(links(task)[4]).toMatchObject({
      id: `${opened.id}-5`,
      number: 5,
      kind: "review",
      state: "open",
      reviewTaskId: "r2",
      commit: "c2",
    });
    setNow(2_700);
    task = tasks.reply(opened.id, "change it");
    expect(task.state).toBe("queued");
    expect(links(task)[4]).toMatchObject({
      state: "returned",
      returnedBy: "person",
      returnedTo: 1,
      endedAt: 2_700,
    });
    expect(linkProblem(task)).toBeUndefined();
  });

  test("a person's reply during a check returns to the same code link", async () => {
    const { tasks, setNow } = await setup();
    const opened = openWork(tasks);
    tasks.start(opened.id);
    tasks.finishWork(opened.id, { commit: "c1" });
    setNow(3_100);
    expect(tasks.reply(opened.id, "change it")).toMatchObject({ state: "queued" });
    const task = tasks.start(opened.id);
    expect(task).toMatchObject({ state: "working", step: "work" });
    expect(links(task)[0]).toMatchObject({
      id: `${opened.id}-1`,
      state: "open",
      reenteredAt: [3_100],
    });
    expect(links(task)[1]).toMatchObject({
      id: `${opened.id}-2`,
      kind: "check",
      state: "returned",
      returnedBy: "person",
      returnedTo: 1,
    });
    expect(linkProblem(task)).toBeUndefined();
  });

  test("closing a task stops its open link by the person", async () => {
    const { tasks, setNow } = await setup();
    const opened = openWork(tasks);
    tasks.start(opened.id);
    tasks.finishWork(opened.id, { commit: "c1" });
    setNow(4_100);
    const closed = tasks.close(opened.id);
    expect(closed.state).toBe("closed");
    expect(links(closed)[0]).toMatchObject({ kind: "code", state: "passed" });
    expect(links(closed)[1]).toMatchObject({
      kind: "check",
      state: "stoppedByPerson",
      commit: "c1",
      endedAt: 4_100,
    });
    expect(links(closed).filter((link) => link.state === "open")).toHaveLength(0);
    expect(linkProblem(closed)).toBeUndefined();
  });

  test("a restart in each step stops the open link and opens the right next one", async () => {
    const { tasks, reopen, setNow } = await setup();
    const opened = openWork(tasks);
    setNow(5_000);
    tasks.start(opened.id);
    let again = reopen();
    let task = must(again.get(opened.id));
    expect(links(task)[0]).toMatchObject({ number: 1, kind: "code", state: "stoppedByRestart" });
    expect(links(task)[1]).toMatchObject({ number: 2, kind: "code", state: "open" });
    expect(links(task).filter((link) => link.state === "open")).toHaveLength(1);
    expect(linkProblem(task)).toBeUndefined();

    setNow(5_100);
    task = again.finishWork(opened.id, { commit: "c1" });
    expect(links(task).at(-1)).toMatchObject({ number: 3, kind: "check", state: "open" });
    again = reopen();
    task = must(again.get(opened.id));
    expect(links(task)[2]).toMatchObject({ number: 3, kind: "check", state: "stoppedByRestart", commit: "c1" });
    expect(links(task)[3]).toMatchObject({ number: 4, kind: "check", state: "open" });
    expect(links(task).filter((link) => link.state === "open")).toHaveLength(1);
    expect(linkProblem(task)).toBeUndefined();

    task = again.checkPassed(opened.id);
    openReview(again, opened.id, "r1", "c1");
    task = again.reviewStarted(opened.id, "r1");
    expect(links(task).at(-1)).toMatchObject({
      number: 5,
      kind: "review",
      state: "open",
      reviewTaskId: "r1",
    });
    again = reopen();
    task = must(again.get(opened.id));
    expect(links(task)[4]).toMatchObject({ number: 5, kind: "review", state: "stoppedByRestart" });
    expect(links(task)[5]).toMatchObject({
      number: 6,
      kind: "review",
      state: "open",
      reviewTaskId: "r1",
    });
    expect(links(task).filter((link) => link.state === "open")).toHaveLength(1);
    expect(linkProblem(task)).toBeUndefined();
  });

  test("a restart at prepare or merge opens no link there", async () => {
    const { tasks, reopen } = await setup();
    const prepared = openWork(tasks, "prepared");
    tasks.start(prepared.id, { prepare: true });
    expect(links(must(tasks.get(prepared.id)))).toEqual([]);
    let again = reopen();
    expect(links(must(again.get(prepared.id)))).toEqual([]);
    again.finishPrepare(prepared.id);
    again.finishWork(prepared.id, { commit: "c1" });
    const pending = again.checkPassed(prepared.id);
    expect(pending.state).toBe("pending");
    const merging = again.accept(prepared.id, "person");
    expect(merging.step).toBe("merge");
    expect(links(merging).filter((link) => link.state === "open")).toHaveLength(0);
    again = reopen();
    const after = must(again.get(prepared.id));
    expect(after.step).toBe("merge");
    expect(links(after).filter((link) => link.state === "open")).toHaveLength(0);
    expect(linkProblem(after)).toBeUndefined();
  });

  test("a link ending and the next opening are one store write", async () => {
    const { tasks, store } = await setup();
    const opened = openWork(tasks);
    tasks.start(opened.id);
    const beforeWork = store.lastSeq();
    tasks.finishWork(opened.id, { commit: "c1" });
    expect(await countTaskFacts(store, beforeWork)).toBe(1);
    const beforeReturn = store.lastSeq();
    tasks.checkFailed(opened.id, "bad");
    expect(await countTaskFacts(store, beforeReturn)).toBe(1);
  });
});

describe("the link check", () => {
  test("accepts a good record and names what is broken in a broken one", async () => {
    const { tasks, setNow } = await setup();
    const opened = openWork(tasks);
    tasks.start(opened.id);
    const good = tasks.finishWork(opened.id, { commit: "c1" });
    expect(linkProblem(good)).toBeUndefined();
    const current = links(good);
    const openLink = current.find((link) => link.state === "open");
    if (openLink === undefined) throw new Error("no open link");
    expect(
      linkProblem({
        ...good,
        links: [...current, { ...openLink, id: `${good.id}-9`, number: 9, startedAt: 9 }],
      }),
    ).toContain("open links");
    expect(
      linkProblem({
        ...good,
        links: current.map((link) =>
          link.state === "open" ? { ...link, kind: "review" } : link,
        ),
      }),
    ).toContain('needs "check"');
    expect(linkProblem({ ...good, step: "prepare" })).toContain("open link at working prepare");
    expect(
      linkProblem({
        ...good,
        links: current.map((link, index) =>
          index === 1 ? { ...link, number: 1, id: `${good.id}-1` } : link,
        ),
      }),
    ).toContain("strictly increasing");
    expect(
      linkProblem({
        ...good,
        links: current.map((link) =>
          link.state === "open" ? { ...link, state: "passed", endedAt: 1_200 } : link,
        ),
      }),
    ).toContain("no open link");

    setNow(7_000);
    const failed = tasks.checkFailed(opened.id, "bad");
    const list = links(failed);
    const returned = list[1];
    if (returned === undefined) throw new Error("no returned link");
    expect(returned.state).toBe("returned");
    expect(
      linkProblem({
        ...failed,
        links: list.map((link) => (link.number === returned.number ? { ...link, returnedTo: 9 } : link)),
      }),
    ).toContain("returned to 9");

    tasks.start(opened.id);
    tasks.finishWork(opened.id, { commit: "c2" });
    tasks.checkPassed(opened.id);
    openReview(tasks, opened.id, "rx", "c2");
    const reviewing = tasks.reviewStarted(opened.id, "rx");
    const reviewLink = links(reviewing).find((link) => link.kind === "review");
    if (reviewLink === undefined) throw new Error("no review link");
    const { reviewTaskId: _id, ...withoutId } = reviewLink;
    expect(
      linkProblem({
        ...reviewing,
        links: links(reviewing).map((link) =>
          link.number === reviewLink.number ? withoutId : link,
        ),
      }),
    ).toContain("does not name its review task");
  });

  test("doctor reports an open task whose links are broken", async () => {
    const home = await tempRoot();
    const store = openStore({ path: join(home, "store.sqlite") });
    const tasks = openTasks({
      store,
      clock: () => 1_000,
      newId: () => "t1",
      projectSettings: SETTINGS,
      queuePlaces: { q: 2, checks: 1, review: 1 },
      agents: { agents: { fake: { sessions: 4, wallTimeSecs: 60, stallSecs: 10 } } },
      checks: { run: () => ({ passed: true }) },
      merge: { merge: () => ({ ok: true }) },
    });
    const opened = openWork(tasks);
    tasks.start(opened.id);
    const broken = tasks.finishWork(opened.id, { commit: "c1" });
    const current = links(broken);
    const open = current.find((link) => link.state === "open");
    if (open === undefined) throw new Error("no open link");
    saveTask(
      store,
      { ...broken, links: [...current, { ...open, id: `${broken.id}-9`, number: 9 }] },
      "test:broken-links",
    );
    store.close();
    const lines = await runDoctor({
      home,
      port: 8766,
      service: { platform: "linux", label: "l", program: ["bun", "x"], home, port: 8766, path: "" },
      host: {
        platform: "linux",
        uid: 1,
        userHome: "/nowhere",
        run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
        write: () => undefined,
        remove: () => undefined,
        exists: () => false,
      },
      path: "",
      portFree: () => Promise.resolve(true),
    });
    const found = lines.find((line) => line.check === "tasks");
    expect(found?.ok).toBe(false);
    expect(found?.detail).toContain(broken.id);
    expect(found?.detail).toContain("open links");
  });
});

describe("a killed server and the links it stored", () => {
  test("after the kill and restart there is exactly one open link, the check link", async () => {
    const root = await tempRoot();
    const started = join(root, "check-started");
    const release = join(root, "check-release");
    const pidFile = join(root, "check.pid");
    makeProject(join(root, "p"), {
      checks: [
        `echo $$ > '${pidFile}'; touch '${started}'; ${waitLine(release)}`,
      ],
      doneBy: "accept",
    });
    let child: ReturnType<typeof Bun.spawn> | undefined;
    let commandPid: number | undefined;
    // The line runs in its sentinel's group; the sentinel and its helper end up to
    // a second after the line, once they see the host is gone.
    let commandGroup: number | undefined;
    let released = false;
    const releaseCommand = async (): Promise<void> => {
      if (!released) {
        writeFileSync(release, "go\n");
        released = true;
      }
      if (commandPid !== undefined) await waitForGone(commandPid);
      if (commandGroup !== undefined) await waitForGroupGone(commandGroup);
    };
    try {
      child = Bun.spawn({
        cmd: [process.execPath, join(import.meta.dir, "../fixtures/links-child.ts"), root],
        env: { ...process.env },
        stdout: "inherit",
        stderr: "inherit",
      });
      await waitForFile(started);
      commandPid = await waitForPid(pidFile);
      commandGroup = groupOf(commandPid);
      child.kill("SIGKILL");
      await child.exited;
      child = undefined;

      const store = openStore({ path: join(root, "store.sqlite") });
      let stored: Task;
      try {
        const all = readTasks(store).filter((task) => task.owner.type === "project");
        expect(all).toHaveLength(1);
        stored = must(all[0]);
        const open = links(stored).filter((link) => link.state === "open");
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ kind: "check", number: 2 });
        expect(links(stored)[0]).toMatchObject({
          kind: "code",
          state: "passed",
          commit: expect.any(String),
        });
        expect(linkProblem(stored)).toBeUndefined();
      } finally {
        store.close();
      }
      await releaseCommand();

      const fresh = openWorld({ root });
      try {
        const restarted = must(fresh.runner.tasks.get(stored.id));
        const open = links(restarted).filter((link) => link.state === "open");
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ kind: "check", state: "open" });
        expect(
          links(restarted).some(
            (link) => link.kind === "check" && link.state === "stoppedByRestart",
          ),
        ).toBe(true);
        expect(linkProblem(restarted)).toBeUndefined();
        await waitUntil(() => fresh.runner.tasks.get(stored.id)?.state === "pending");
        const finished = must(fresh.runner.tasks.get(stored.id));
        expect(linkProblem(finished)).toBeUndefined();
        const branch = git(join(root, "p"), ["rev-parse", `refs/heads/work/${stored.id}`]);
        const codeLink = links(finished).find(
          (link) => link.kind === "code" && link.state === "passed",
        );
        const checkLink = links(finished)
          .filter((link) => link.kind === "check" && link.state === "passed")
          .at(-1);
        expect(codeLink?.commit).toBe(branch);
        expect(checkLink?.commit).toBe(branch);
      } finally {
        await fresh.runner.stop();
        fresh.store.close();
      }
    } finally {
      if (child !== undefined) {
        child.kill("SIGKILL");
        await child.exited;
      }
      await releaseCommand();
    }
  });
});

async function expectOldTaskQuiet(task: Task, home: string): Promise<void> {
  expect(linkProblem(task)).toBeUndefined();
  const line = await tasksDoctorLine(home);
  expect(line?.ok, line?.detail).toBe(true);
}

describe("a task stored before chains and links", () => {
  test("a working old record at work runs to its end, with doctor and the check quiet", async () => {
    const { tasks, store, home, reopen } = await setup();
    const opened = openWork(tasks, "old-work");
    tasks.start(opened.id);
    stripChainAndLinks(store, opened.id);
    const raw = must(tasks.get(opened.id));
    expect(raw.chain).toBeUndefined();
    expect(raw.links).toBeUndefined();
    await expectOldTaskQuiet(raw, home);

    let again = reopen();
    let task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "working", step: "work" });
    expect(task.chain).toBeUndefined();
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.finishWork(opened.id, { commit: "c1" });
    task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "working", step: "check" });
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.checkPassed(opened.id);
    task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "pending", reason: "waiting for you to accept the task" });
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.accept(opened.id, "person");
    task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "working", step: "merge" });
    await expectOldTaskQuiet(task, home);

    again.completeMerge(opened.id);
    task = must(again.get(opened.id));
    expect(task.state).toBe("done");
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);
  });

  test("a working old record at check runs to its end, with doctor and the check quiet", async () => {
    const { tasks, store, home, reopen } = await setup();
    const opened = openWork(tasks, "old-check");
    tasks.start(opened.id);
    tasks.finishWork(opened.id, { commit: "c1" });
    stripChainAndLinks(store, opened.id);
    await expectOldTaskQuiet(must(tasks.get(opened.id)), home);

    let again = reopen();
    let task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "working", step: "check" });
    expect(task.chain).toBeUndefined();
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.checkPassed(opened.id);
    task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "pending", reason: "waiting for you to accept the task" });
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.accept(opened.id, "person");
    await expectOldTaskQuiet(must(again.get(opened.id)), home);
    again.completeMerge(opened.id);
    expect(must(again.get(opened.id)).state).toBe("done");
    await expectOldTaskQuiet(must(again.get(opened.id)), home);
  });

  test("a working old record at review runs to its end, with doctor and the check quiet", async () => {
    const { tasks, store, home, reopen } = await setup();
    const opened = openWork(tasks, "old-review");
    tasks.start(opened.id);
    tasks.finishWork(opened.id, { commit: "c1" });
    tasks.checkPassed(opened.id);
    openReview(tasks, opened.id, "old-review-task", "c1");
    tasks.reviewStarted(opened.id, "old-review-task");
    stripChainAndLinks(store, opened.id);
    await expectOldTaskQuiet(must(tasks.get(opened.id)), home);

    const again = reopen();
    let task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "working", step: "review" });
    expect(task.chain).toBeUndefined();
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.reviewWait(opened.id, "review is clean");
    task = must(again.get(opened.id));
    expect(task).toMatchObject({ state: "pending", reason: "review is clean" });
    expect(task.links).toBeUndefined();
    await expectOldTaskQuiet(task, home);

    again.accept(opened.id, "person");
    await expectOldTaskQuiet(must(again.get(opened.id)), home);
    again.completeMerge(opened.id);
    expect(must(again.get(opened.id)).state).toBe("done");
    await expectOldTaskQuiet(must(again.get(opened.id)), home);
  });
});

describe("the chain and links a reader sees", () => {
  test("read_task carries the chain and links, including a review link's review task id", async () => {
    const f = await fixture({
      alpha: {
        checks: ["true"],
        queues: { default: { agents: ["fake"], places: 2 } },
        review: { queue: "default", rounds: 2 },
      },
    });
    try {
      const opened = await ok(f, "open_task", {
        project: "alpha",
        title: "one",
        text: "do one",
      });
      const id = String(opened.task);
      f.alpha.tasks.finishWork(id, { commit: "c1" });
      f.alpha.tasks.checkPassed(id);
      const review = f.alpha.tasks.open({
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "project-alpha" },
        message: "review it",
        review: { of: id, commit: "c1" },
        reviewAutomatic: true,
        rules: { queue: "default", checks: [], doneBy: "checks", openerAuthorised: false },
      });
      f.alpha.tasks.reviewStarted(id, review.id);
      const read = await ok(f, "read_task", { task: id });
      expect(read.chain).toEqual([
        {
          kind: "code",
          doer: "agent",
          queue: "default",
          brief: "work.md",
          changes: true,
          reviews: false,
        },
        {
          kind: "check",
          doer: "exec",
          commands: ["true"],
          changes: false,
          reviews: false,
        },
        {
          kind: "review",
          doer: "agent",
          queue: "default",
          brief: "review.md",
          changes: false,
          reviews: true,
        },
      ]);
      expect(read.links).toEqual([
        {
          number: 1,
          kind: "code",
          state: "passed",
          startedAt: expect.any(Number),
          endedAt: expect.any(Number),
          commit: "c1",
        },
        {
          number: 2,
          kind: "check",
          state: "passed",
          startedAt: expect.any(Number),
          endedAt: expect.any(Number),
        },
        {
          number: 3,
          kind: "review",
          state: "open",
          startedAt: expect.any(Number),
          commit: "c1",
          reviewTaskId: review.id,
        },
      ]);
    } finally {
      await f.stop();
    }
  });

  test("the HTTP task detail carries chain and links, while list_tasks stays a summary", async () => {
    const h = await httpFixture();
    try {
      const opened = await h.api.openTask("alpha", { title: "one", text: "do one" });
      expect(opened).not.toHaveProperty("chain");
      expect(opened).not.toHaveProperty("links");
      const listed = (await h.api.listTasks()).tasks[0];
      expect(listed).not.toHaveProperty("chain");
      expect(listed).not.toHaveProperty("links");
      h.alpha.tasks.finishWork(opened.id, { commit: "c1" });
      h.alpha.tasks.checkPassed(opened.id);
      const review = h.alpha.tasks.open({
        owner: { type: "project", id: "alpha" },
        opener: { type: "chat", id: "project-alpha" },
        message: "review it",
        review: { of: opened.id, commit: "c1" },
        reviewAutomatic: true,
        rules: { queue: "default", checks: [], doneBy: "checks", openerAuthorised: false },
      });
      h.alpha.tasks.reviewStarted(opened.id, review.id);
      const detail = await h.api.readTask(opened.id);
      expect(detail.chain?.map((link) => link.kind)).toEqual(["code", "check"]);
      expect(detail.chain?.[0]).toMatchObject({
        doer: "agent",
        queue: "default",
        brief: "work.md",
        changes: true,
        reviews: false,
      });
      expect(detail.links?.[0]).toMatchObject({
        number: 1,
        kind: "code",
        state: "passed",
        commit: "c1",
      });
      expect(detail.links?.[1]).toMatchObject({ number: 2, kind: "check", state: "passed" });
      expect(detail.links?.[2]).toMatchObject({
        number: 3,
        kind: "review",
        state: "open",
        commit: "c1",
        reviewTaskId: review.id,
      });
    } finally {
      await h.stop();
    }
  });
});

describe("the test world's link check", () => {
  test("counts the task writes it checks in a known run", async () => {
    const root = await tempRoot();
    makeProject(join(root, "p"), { checks: ["true"], doneBy: "accept" });
    const before = checkedTaskWritesCount();
    const w = openWorld({ root });
    try {
      const opened = w.open("one");
      const task = await w.reach(opened.id, (found) => found.step === "work");
      w.project().tasks.finishWork(task.id, { commit: "c1" });
      expect(checkedTaskWritesCount()).toBeGreaterThan(before);
      expect(checkedTaskWritesCount()).toBeGreaterThan(0);
      expect(linkProblem(must(w.project().tasks.get(task.id)))).toBeUndefined();
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("the hook checks a store opened by a test directly", async () => {
    const store = openStore({ path: join(await tempRoot(), "hooked.sqlite") });
    hookTaskSaves(store);
    const tasks = openTasks({
      store,
      clock: () => 1_000,
      newId: () => "t1",
      projectSettings: SETTINGS,
      queuePlaces: { q: 2, checks: 1, review: 1 },
      agents: { agents: { fake: { sessions: 4, wallTimeSecs: 60, stallSecs: 10 } } },
      checks: { run: () => ({ passed: true }) },
      merge: { merge: () => ({ ok: true }) },
    });
    const before = checkedTaskWritesCount();
    const opened = openWork(tasks);
    expect(checkedTaskWritesCount()).toBeGreaterThan(before);
  });
});
