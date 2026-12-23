/** The today answer: the day's edges, its lists and counts, the tool's rights and its size. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  createClientToken,
  createSessionToken,
  openChats,
  openProjects,
  openStore,
  openTasks,
  startMcpServer,
  todayStatus,
  validateProjectSettings,
  type AgentsSettings,
  type Chats,
  type ServedProject,
  type StoreInternals,
  type Task,
  type TaskMerger,
  type Tasks,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { commitFile, makeProject } from "../fixtures/runner-world.ts";

afterAll(cleanupTempRoots);

const AGENTS: AgentsSettings = { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } };
const OPENER = { type: "chat", id: "c" } as const;

interface TodayAnswer {
  readonly projects: {
    readonly project: string;
    readonly working: number;
    readonly opened: number;
    readonly waiting: { readonly kind: string; readonly task?: Record<string, unknown> }[];
    readonly waitingCount: number;
    readonly merged: {
      readonly id: string;
      readonly title?: string;
      readonly endedAt: number;
      readonly tookMs: number;
      readonly change?: { readonly files: number; readonly added: number; readonly removed: number };
    }[];
    readonly mergedCount: number;
    readonly sentBack: {
      readonly id: string;
      readonly title?: string;
      readonly state?: string;
      readonly step?: string;
      readonly times: number;
      readonly by: { readonly check: number; readonly review: number };
    }[];
    readonly sentBackCount: number;
  }[];
}

async function world(initial = Date.UTC(2026, 5, 15, 12), extra: { readonly merge?: TaskMerger } = {}) {
  const root = await tempRoot();
  const now = { value: initial };
  const store = openStore({ path: join(root, "store.sqlite"), clock: () => now.value, follow: false });
  const tasks = openTasks({
    store,
    clock: () => now.value,
    maxCheckFailures: 3,
    projectSettings: validateProjectSettings({
      remote: null,
      defaultQueue: "q",
      queues: { q: { agents: ["fake"], places: 100 } },
      checks: [],
    }),
    agents: AGENTS,
    ...(extra.merge === undefined ? {} : { merge: extra.merge }),
  });
  const chats = {
    openQuestions: () => Promise.resolve(new Map()),
    ids: () => [],
  } as unknown as Chats;
  const served = (ids: readonly string[]): ServedProject[] =>
    ids.map((id) => ({
      id,
      projects: { tasks, projectPath: join(root, id) } as unknown as ServedProject["projects"],
    }));
  return { root, store, tasks, chats, now, served };
}

function openTask(tasks: Tasks, id: string, project = "p1", rules: Record<string, unknown> = {}, title = id): Task {
  return tasks.open({
    id,
    title,
    owner: { type: "project", id: project },
    opener: OPENER,
    message: `do ${id}`,
    rules: { queue: "q", checks: [], doneBy: "accept", ...rules },
  });
}

function finishAndMerge(tasks: Tasks, id: string, change?: { files: number; added: number; removed: number }): Task {
  tasks.start(id);
  tasks.finishWork(id, { changed: true });
  tasks.checkPassed(id);
  tasks.accept(id, "person");
  return tasks.completeMerge(id, undefined, change);
}

function doneAt(
  tasks: Tasks,
  now: { value: number },
  id: string,
  at: number,
  project = "p1",
  change?: { files: number; added: number; removed: number },
): Task {
  now.value = at;
  openTask(tasks, id, project);
  return finishAndMerge(tasks, id, change);
}

async function answer(w: Awaited<ReturnType<typeof world>>, at: number, zone?: string): Promise<TodayAnswer> {
  w.now.value = at;
  return (await todayStatus({
    served: w.served(["p1", "p2"]),
    store: w.store,
    chats: w.chats,
    now: at,
    ...(zone === undefined ? {} : { zone }),
  })) as unknown as TodayAnswer;
}

describe("the day's edges with an injected clock", () => {
  const EDGES: {
    name: string;
    zone: string;
    now: string;
    before: string;
    edge: string;
    after: string;
  }[] = [
    {
      name: "New York, just before and after midnight",
      zone: "America/New_York",
      now: "2026-06-15T16:00:00Z",
      before: "2026-06-15T03:59:59Z",
      edge: "2026-06-15T04:00:00Z",
      after: "2026-06-15T04:00:01Z",
    },
    {
      name: "Tokyo, just before and after midnight",
      zone: "Asia/Tokyo",
      now: "2026-06-15T03:00:00Z",
      before: "2026-06-14T14:59:59Z",
      edge: "2026-06-14T15:00:00Z",
      after: "2026-06-14T15:00:01Z",
    },
    {
      name: "New York, the day the clock goes forward",
      zone: "America/New_York",
      now: "2026-03-08T18:00:00Z",
      before: "2026-03-08T04:59:59Z",
      edge: "2026-03-08T05:00:00Z",
      after: "2026-03-08T05:00:01Z",
    },
    {
      name: "New York, the day the clock goes back",
      zone: "America/New_York",
      now: "2026-11-01T18:00:00Z",
      before: "2026-11-01T03:59:59Z",
      edge: "2026-11-01T04:00:00Z",
      after: "2026-11-01T04:00:01Z",
    },
  ];

  test.each(EDGES)("$name: midnight includes the edge and leaves out the moment before", async ({ zone, now, before, edge, after }) => {
    const w = await world(Date.parse(now));
    try {
      const at = (iso: string): number => Date.parse(iso);
      doneAt(w.tasks, w.now, "before", at(before));
      doneAt(w.tasks, w.now, "edge", at(edge));
      doneAt(w.tasks, w.now, "after", at(after));
      w.now.value = at(before);
      openTask(w.tasks, "opened-before");
      w.now.value = at(edge);
      openTask(w.tasks, "opened-edge");
      const read = await answer(w, at(now), zone);
      const project = read.projects.find((item) => item.project === "p1");
      expect(project?.merged.map((item) => item.id)).toEqual(["after", "edge"]);
      expect(project?.mergedCount).toBe(2);
      expect(project?.opened).toBe(3);
      expect(project?.working).toBe(0);
    } finally {
      w.store.close();
    }
  });

  test("a task opened before midnight and done today is merged today and was not opened today", async () => {
    const w = await world();
    try {
      const zone = "America/New_York";
      const from = Date.parse("2026-06-15T04:00:00Z");
      w.now.value = from - 1;
      openTask(w.tasks, "carried");
      w.now.value = from + 5_000;
      finishAndMerge(w.tasks, "carried");
      const read = await answer(w, from + 60_000, zone);
      const project = read.projects[0];
      expect(project?.merged).toMatchObject([{ id: "carried", endedAt: from + 5_000, tookMs: 5_001 }]);
      expect(project?.opened).toBe(0);
    } finally {
      w.store.close();
    }
  });

  test("an unknown time zone is refused with one line", async () => {
    const w = await world();
    try {
      await expect(answer(w, Date.UTC(2026, 5, 15, 12), "Nowhere/City")).rejects.toThrow(
        'there is no time zone "Nowhere/City"',
      );
    } finally {
      w.store.close();
    }
  });
});

describe("the lists and counts of a day", () => {
  test("done without a merge, a stored change, and a closed task that is not done", async () => {
    const w = await world();
    try {
      const base = Date.parse("2026-06-15T12:00:00Z");
      w.now.value = base;
      openTask(w.tasks, "plain", "p1", {}, "Plain");
      w.tasks.start("plain");
      expect(w.tasks.finishWork("plain", { changed: false, result: "nothing to do" }).state).toBe("done");
      doneAt(w.tasks, w.now, "changed", base + 60_000, "p1", { files: 2, added: 10, removed: 3 });
      w.now.value = base + 120_000;
      openTask(w.tasks, "stopped", "p1", {}, "Stopped");
      w.tasks.start("stopped");
      w.tasks.close("stopped");
      const read = await answer(w, base + 180_000, "UTC");
      const project = read.projects.find((item) => item.project === "p1");
      expect(project?.merged.map((item) => item.id)).toEqual(["changed", "plain"]);
      expect(project?.merged.find((item) => item.id === "plain")?.change).toBeUndefined();
      expect(project?.merged.find((item) => item.id === "changed")?.change).toEqual({ files: 2, added: 10, removed: 3 });
      expect(project?.mergedCount).toBe(2);
      expect(project?.opened).toBe(3);
    } finally {
      w.store.close();
    }
  });

  test("a review and another link task are no entries of their own", async () => {
    const w = await world();
    try {
      const base = Date.parse("2026-06-15T12:00:00Z");
      doneAt(w.tasks, w.now, "parent", base);
      w.now.value = base + 1_000;
      w.tasks.open({
        id: "review",
        title: "Review of parent",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "review parent",
        review: { of: "parent", commit: "c0" },
        rules: { queue: "q", checks: [], doneBy: "accept" },
      });
      w.tasks.start("review");
      expect(w.tasks.get("review")).toMatchObject({ state: "working", step: "work" });
      w.tasks.open({
        id: "tree-work",
        title: "Link working in parent",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "work in parent",
        treeOf: "parent",
        rules: { queue: "q", checks: [], doneBy: "accept" },
      });
      w.tasks.start("tree-work");
      w.tasks.open({
        id: "tree-pending",
        title: "Link waiting in parent",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "wait in parent",
        treeOf: "parent",
        rules: { queue: "q", checks: [], doneBy: "accept" },
      });
      w.tasks.start("tree-pending");
      w.tasks.finishWork("tree-pending", { changed: true });
      w.tasks.checkPassed("tree-pending");
      expect(w.tasks.get("tree-pending")?.state).toBe("pending");
      w.tasks.open({
        id: "tree-back",
        title: "Link sent back in parent",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "go back in parent",
        treeOf: "parent",
        rules: { queue: "q", checks: ["true"], doneBy: "accept" },
      });
      w.tasks.start("tree-back");
      w.tasks.finishWork("tree-back", { changed: true });
      w.now.value = base + 1_500;
      w.tasks.checkFailed("tree-back", "red");
      const read = await answer(w, base + 2_000, "UTC");
      const project = read.projects.find((item) => item.project === "p1");
      expect(project?.merged.map((item) => item.id)).toEqual(["parent"]);
      expect(project?.mergedCount).toBe(1);
      expect(project?.opened).toBe(1);
      expect(project?.working).toBe(0);
      expect(project?.waiting).toEqual([]);
      expect(project?.waitingCount).toBe(0);
      expect(project?.sentBack).toEqual([
        { id: "parent", title: "parent", state: "done", times: 1, by: { check: 1, review: 0 } },
      ]);
      expect(project?.sentBackCount).toBe(1);
    } finally {
      w.store.close();
    }
  });

  test("an exec link that passed is not sent back; a failing one that goes back is, and one that waits is not", async () => {
    async function run(maxCheckFailures: number, result: { readonly passed: boolean; readonly reason?: string }) {
      const root = await tempRoot();
      const now = Date.parse("2026-06-15T12:00:00Z");
      const store = openStore({ path: join(root, "store.sqlite"), clock: () => now, follow: false });
      try {
        const tasks = openTasks({
          store,
          clock: () => now,
          maxCheckFailures,
          projectSettings: validateProjectSettings({
            remote: null,
            defaultQueue: "code",
            queues: {
              code: { agents: ["fake"], places: 10 },
              build: { places: 10 },
            },
            checks: [],
            defaultKind: "code",
            kinds: {
              code: { queue: "code", brief: "work.md", then: "package" },
              package: { queue: "build", run: ["package it"] },
            },
          }),
          agents: AGENTS,
          checks: { run: () => result },
        });
        tasks.open({
          id: "t",
          title: "Exec link",
          owner: { type: "project", id: "p1" },
          opener: OPENER,
          message: "do it",
          rules: { queue: "code", checks: [], doneBy: "accept" },
        });
        tasks.start("t");
        tasks.finishWork("t", { changed: true });
        expect(tasks.get("t")).toMatchObject({ state: "working", step: "check" });
        await tasks.runChecks("t");
        const project = { id: "p1", projects: { tasks } } as unknown as ServedProject;
        const chats = { openQuestions: () => Promise.resolve(new Map()), ids: () => [] } as unknown as Chats;
        const read = (await todayStatus({ served: [project], store, chats, now, zone: "UTC" })) as unknown as TodayAnswer;
        return { task: tasks.get("t"), read };
      } finally {
        store.close();
      }
    }

    const passed = await run(3, { passed: true });
    expect(passed.task?.sentBack).toBeUndefined();
    expect(passed.read.projects[0]?.sentBackCount).toBe(0);

    const back = await run(3, { passed: false, reason: "package failed" });
    expect(back.task).toMatchObject({ state: "queued" });
    expect(back.task?.sentBack).toEqual([{ at: Date.parse("2026-06-15T12:00:00Z"), by: "check" }]);
    expect(back.read.projects[0]?.sentBack).toEqual([
      { id: "t", title: "Exec link", state: "queued", times: 1, by: { check: 1, review: 0 } },
    ]);

    const waits = await run(1, { passed: false, reason: "package failed" });
    expect(waits.task).toMatchObject({ state: "pending" });
    expect(waits.task?.sentBack).toBeUndefined();
    expect(waits.read.projects[0]?.sentBackCount).toBe(0);
  });

  test("a failed check of the merged branch is sent back by a check, but a merge conflict is not", async () => {
    async function mergeFailure(failure: { readonly conflict: string; readonly checkFailed?: true }) {
      const w = await world(Date.parse("2026-06-15T12:00:00Z"), {
        merge: { merge: () => ({ ok: false, ...failure }) },
      });
      try {
        const base = w.now.value;
        openTask(w.tasks, "t", "p1", {}, "Merged check");
        w.tasks.start("t");
        w.tasks.finishWork("t", { changed: true });
        w.tasks.checkPassed("t");
        w.tasks.accept("t", "person");
        const after = await w.tasks.runMerge("t");
        const read = await answer(w, base + 1_000, "UTC");
        return { after, read };
      } finally {
        w.store.close();
      }
    }
    const checked = await mergeFailure({
      conflict: "The check of the merged branch failed: red\n\nLog: /tmp/log\n\nFix the failure and continue.",
      checkFailed: true,
    });
    expect(checked.after).toMatchObject({ state: "queued" });
    expect(checked.after.sentBack).toEqual([{ at: Date.parse("2026-06-15T12:00:00Z"), by: "check" }]);
    expect(checked.read.projects[0]?.sentBack).toEqual([
      { id: "t", title: "Merged check", state: "queued", times: 1, by: { check: 1, review: 0 } },
    ]);

    const conflict = await mergeFailure({ conflict: "The task conflicts with the latest main." });
    expect(conflict.after).toMatchObject({ state: "queued" });
    expect(conflict.after.sentBack).toBeUndefined();
    expect(conflict.read.projects[0]?.sentBackCount).toBe(0);
  });

  test("a chain whose merged-branch check failed records the check return", async () => {
    const root = await tempRoot();
    const now = Date.parse("2026-06-15T12:00:00Z");
    const store = openStore({ path: join(root, "store.sqlite"), clock: () => now, follow: false });
    try {
      const tasks = openTasks({
        store,
        clock: () => now,
        maxCheckFailures: 3,
        projectSettings: validateProjectSettings({
          remote: null,
          defaultQueue: "code",
          queues: {
            code: { agents: ["fake"], places: 10 },
            build: { places: 10 },
          },
          checks: [],
          defaultKind: "code",
          kinds: {
            code: { queue: "code", brief: "work.md", then: "package" },
            package: { queue: "build", run: ["package it"] },
          },
        }),
        agents: AGENTS,
        checks: { run: () => ({ passed: true }) },
        merge: {
          merge: () => ({
            ok: false,
            conflict: "The check of the merged branch failed: red",
            checkFailed: true,
          }),
        },
      });
      tasks.open({
        id: "t",
        title: "Chain check",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "do it",
        rules: { queue: "code", checks: [], doneBy: "accept" },
      });
      tasks.start("t");
      tasks.finishWork("t", { changed: true });
      await tasks.runChecks("t");
      expect(tasks.get("t")?.state).toBe("pending");
      expect(tasks.accept("t", "person")).toMatchObject({ state: "working", step: "merge" });
      const after = await tasks.runMerge("t");
      expect(after).toMatchObject({ state: "queued" });
      expect(after.sentBack).toEqual([{ at: now, by: "check" }]);
    } finally {
      store.close();
    }
  });

  test("sent back twice by a check, and once by a review, most often first", async () => {
    const w = await world();
    try {
      const base = Date.parse("2026-06-15T12:00:00Z");
      w.now.value = base;
      openTask(w.tasks, "twice", "p1", { checks: ["true"] }, "Twice");
      w.tasks.start("twice");
      w.tasks.finishWork("twice", { changed: true });
      w.now.value = base + 1_000;
      w.tasks.checkFailed("twice", "red");
      if (w.tasks.get("twice")?.state === "queued") w.tasks.start("twice");
      w.tasks.finishWork("twice", { changed: true });
      w.now.value = base + 2_000;
      w.tasks.checkFailed("twice", "red again");

      w.now.value = base + 3_000;
      openTask(w.tasks, "reviewed", "p1", {}, "Reviewed");
      w.tasks.start("reviewed");
      w.tasks.finishWork("reviewed", { changed: true });
      w.tasks.checkPassed("reviewed");
      w.now.value = base + 4_000;
      w.tasks.reply("reviewed", "These are findings from the review of task reviewed:\n\nmajor a.ts:1: wrong Fix: fix it", {
        sender: { type: "server" },
        sentBackBy: "review",
      });

      const read = await answer(w, base + 5_000, "UTC");
      const project = read.projects.find((item) => item.project === "p1");
      expect(project?.sentBack).toEqual([
        { id: "twice", title: "Twice", state: "working", step: "work", times: 2, by: { check: 2, review: 0 } },
        { id: "reviewed", title: "Reviewed", state: "queued", times: 1, by: { check: 0, review: 1 } },
      ]);
      expect(project?.sentBackCount).toBe(2);
    } finally {
      w.store.close();
    }
  });

  test("two projects have their own lists and counts", async () => {
    const w = await world();
    try {
      const base = Date.parse("2026-06-15T12:00:00Z");
      doneAt(w.tasks, w.now, "one", base, "p1");
      doneAt(w.tasks, w.now, "two", base + 1_000, "p2");
      w.now.value = base + 2_000;
      openTask(w.tasks, "pending-one", "p1", { doneBy: "accept" });
      w.tasks.start("pending-one");
      w.tasks.finishWork("pending-one", { changed: true });
      w.tasks.checkPassed("pending-one");
      const read = await answer(w, base + 3_000, "UTC");
      const p1 = read.projects.find((item) => item.project === "p1");
      const p2 = read.projects.find((item) => item.project === "p2");
      expect(p1?.merged.map((item) => item.id)).toEqual(["one"]);
      expect(p1?.working).toBe(0);
      expect(p1?.waiting.map((item) => item.task?.id)).toEqual(["pending-one"]);
      expect(p1?.waitingCount).toBe(1);
      expect(p2?.merged.map((item) => item.id)).toEqual(["two"]);
      expect(p2?.waiting).toEqual([]);
      expect(p2?.opened).toBe(1);
    } finally {
      w.store.close();
    }
  });

  test("each list has at most 50 entries and its full count beside it", async () => {
    const w = await world();
    try {
      const base = Date.parse("2026-06-15T12:00:00Z");
      for (let index = 0; index < 60; index += 1) {
        doneAt(w.tasks, w.now, `d${index}`, base + index);
      }
      for (let index = 0; index < 60; index += 1) {
        w.now.value = base + 10_000 + index;
        openTask(w.tasks, `p${index}`, "p1", {}, `Waiting ${index}`);
        w.tasks.start(`p${index}`);
        w.tasks.finishWork(`p${index}`, { changed: true });
        w.tasks.checkPassed(`p${index}`);
      }
      w.store.putMany(
        Array.from({ length: 60 }, (_, index) => ({
          type: "task-return",
          id: `return-${index}`,
          data: { taskId: `d${index}`, at: base + 100_000 + index, by: "check" },
        })),
        "test:sent-back",
      );
      w.now.value = base + 200_000;
      const read = await answer(w, base + 300_000, "UTC");
      const project = read.projects[0];
      expect(project?.merged).toHaveLength(50);
      expect(project?.mergedCount).toBe(60);
      expect(project?.waiting).toHaveLength(50);
      expect(project?.waitingCount).toBe(60);
      expect(project?.sentBack).toHaveLength(50);
      expect(project?.sentBackCount).toBe(60);
      expect(project?.opened).toBe(120);
    } finally {
      w.store.close();
    }
  });
});

describe("the size of a merged change", () => {
  test("a merge keeps the size of its change once, in one git call, and today reads it from there", async () => {
    const root = await tempRoot();
    const repo = join(root, "repo");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const now = Date.parse("2026-06-15T12:00:00Z");
    makeProject(repo, {
      remote: null,
      defaultQueue: "q",
      queues: { q: { agents: ["fake"], places: 1 } },
      checks: [],
      doneBy: "accept",
    });
    const store = openStore({ path: join(root, "store.sqlite"), clock: () => now, follow: false });
    try {
      const projects = openProjects({ store, projectPath: repo, projectId: "p1", home, clock: () => now, agents: AGENTS });
      projects.openTask({
        id: "t",
        title: "A change",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "do it",
        rules: { queue: "q", checks: [], doneBy: "accept" },
      });
      projects.tasks.start("t");
      const tree = projects.ensureWorktree("t");
      if (tree.kind !== "ready") throw new Error(tree.message);
      commitFile(tree.path, "a.txt", "one\ntwo\n");
      projects.tasks.finishWork("t", { changed: true });
      projects.tasks.checkPassed("t");
      projects.tasks.accept("t", "person");
      await projects.tasks.runMerge("t");
      const chats = { openQuestions: () => Promise.resolve(new Map()), ids: () => [] } as unknown as Chats;
      const read = (await todayStatus({
        served: [{ id: "p1", projects }],
        store,
        chats,
        now,
        zone: "UTC",
      })) as unknown as TodayAnswer;
      expect(read.projects[0]?.merged).toMatchObject([
        { id: "t", title: "A change", change: { files: 1, added: 2, removed: 0 } },
      ]);
    } finally {
      store.close();
    }
  });
});

describe("a real failed merged-branch check", () => {
  test("comes back as a failed check, not a conflict, and is sent back by a check", async () => {
    const root = await tempRoot();
    const repo = join(root, "repo");
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const now = Date.parse("2026-06-15T12:00:00Z");
    makeProject(repo, {
      remote: null,
      defaultQueue: "q",
      queues: { q: { agents: ["fake"], places: 1 } },
      checks: [],
      mergedCheck: { commands: ["exit 1"] },
      doneBy: "accept",
    });
    const store = openStore({ path: join(root, "store.sqlite"), clock: () => now, follow: false });
    try {
      const projects = openProjects({ store, projectPath: repo, projectId: "p1", home, clock: () => now, agents: AGENTS });
      projects.openTask({
        id: "t",
        title: "Merged check",
        owner: { type: "project", id: "p1" },
        opener: OPENER,
        message: "do it",
        rules: { queue: "q", checks: [], doneBy: "accept" },
      });
      projects.tasks.start("t");
      const tree = projects.ensureWorktree("t");
      if (tree.kind !== "ready") throw new Error(tree.message);
      commitFile(tree.path, "a.txt");
      projects.tasks.finishWork("t", { changed: true });
      projects.tasks.checkPassed("t");
      projects.tasks.accept("t", "person");
      const after = await projects.tasks.runMerge("t");
      expect(after).toMatchObject({ state: "queued" });
      expect(after.sentBack).toEqual([{ at: now, by: "check" }]);
      const chats = { openQuestions: () => Promise.resolve(new Map()), ids: () => [] } as unknown as Chats;
      const read = (await todayStatus({
        served: [{ id: "p1", projects }],
        store,
        chats,
        now,
        zone: "UTC",
      })) as unknown as TodayAnswer;
      expect(read.projects[0]?.sentBack).toEqual([
        { id: "t", title: "Merged check", state: "queued", times: 1, by: { check: 1, review: 0 } },
      ]);
    } finally {
      store.close();
    }
  });
});

describe("the today read on a made store with 10,000 tasks", () => {
  test("reads today's rows by index and gives its time", async () => {
    const root = await tempRoot();
    const now = Date.parse("2026-06-15T12:00:00Z");
    const old = Date.parse("2025-01-01T00:00:00Z");
    const queries: string[] = [];
    const store = openStore({
      path: join(root, "store.sqlite"),
      clock: () => now,
      follow: false,
      onQuery: (sql) => queries.push(sql),
    });
    try {
      const tasks = openTasks({ store, clock: () => now });
      for (let start = 0; start < 10_000; start += 1_000) {
        const writes = Array.from({ length: 1_000 }, (_, offset) => {
          const index = start + offset;
          return {
            type: "task",
            id: `old${String(index).padStart(5, "0")}`,
            data: {
              ownerType: "project",
              ownerId: "p1",
              state: "done",
              createdAt: old,
              updatedAt: old,
              stepAt: old,
            },
          };
        });
        store.putMany(writes, "test:seed");
      }
      store.putMany(
        [
          {
            type: "task",
            id: "today",
            data: {
              ownerType: "project",
              ownerId: "p1",
              state: "done",
              title: "Today's one",
              createdAt: now - 3_600_000,
              updatedAt: now - 1_000,
              stepAt: now - 1_000,
              change: { files: 1, added: 2, removed: 3 },
            },
          },
        ],
        "test:seed",
      );
      const project = { id: "p1", projects: { tasks } } as unknown as ServedProject;
      const chats = { openQuestions: () => Promise.resolve(new Map()), ids: () => [] } as unknown as Chats;
      let taskRowsRead = 0;
      const list = store.list.bind(store);
      store.list = (type, options) => {
        const page = list(type, options);
        if (type === "task") taskRowsRead += page.objects.length;
        return page;
      };
      queries.length = 0;
      const started = performance.now();
      const read = (await todayStatus({ served: [project], store, chats, now, zone: "UTC" })) as unknown as TodayAnswer;
      const elapsed = performance.now() - started;
      console.log(`today read on a made store with 10,000 tasks: ${elapsed.toFixed(1)} ms`);
      expect(taskRowsRead).toBeLessThanOrEqual(2);
      const activeSql = queries.find(
        (sql) => sql.startsWith("SELECT type, id, data") && sql.includes("json_extract(data, '$.state')"),
      );
      expect(activeSql).toBeDefined();
      if (activeSql !== undefined) {
        const database = (store as unknown as StoreInternals).database;
        const plan = database
          .query<{ readonly detail: string }, [string, string, number]>("EXPLAIN QUERY PLAN " + activeSql)
          .all("task", "pending", 101);
        const detail = plan.map((step) => step.detail).join(" ");
        expect(detail).toContain("objects_task_state_id");
        expect(detail).not.toContain("TEMP B-TREE");
      }
      expect(read.projects[0]).toMatchObject({
        project: "p1",
        working: 0,
        opened: 1,
        mergedCount: 1,
        waitingCount: 0,
        sentBackCount: 0,
      });
      expect(read.projects[0]?.merged).toEqual([
        expect.objectContaining({
          id: "today",
          title: "Today's one",
          change: { files: 1, added: 2, removed: 3 },
        }),
      ]);
    } finally {
      store.close();
    }
  });
});

describe("the today road: HTTP, the tool and rights", () => {
  async function serverWorld() {
    const root = await tempRoot();
    const alphaPath = join(root, "alpha");
    const betaPath = join(root, "beta");
    mkdirSync(alphaPath);
    mkdirSync(betaPath);
    const now = Date.parse("2026-06-15T12:00:00Z");
    const store = openStore({ path: join(root, "store.sqlite"), clock: () => now, follow: false });
    const agents: AgentsSettings = { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } };
    const alpha = openProjects({ store, projectPath: alphaPath, projectId: "alpha", home: join(root, "home"), clock: () => now, agents });
    const beta = openProjects({ store, projectPath: betaPath, projectId: "beta", home: join(root, "home"), clock: () => now, agents });
    const chats = openChats({ store, adapters: [] });
    const logged: string[] = [];
    const resources = {
      tasks: alpha.tasks,
      agents,
      agentNames: ["fake"],
      readUsage: () => Promise.resolve([]),
      log: (line: string) => void logged.push(line),
      now: () => now,
    };
    const server = startMcpServer({
      store,
      chats,
      projects: [
        { id: "alpha", projects: alpha },
        { id: "beta", projects: beta },
      ],
      home: root,
      log: (line: string) => void logged.push(line),
      resources,
    });
    const client = createClientToken(store, { client: "desktop" }).token;
    const lead = createSessionToken(store, { session: "lead", projects: ["alpha"] }).token;
    const bot = createSessionToken(store, { session: "bot:helper", projects: [], bot: "helper" }).token;
    return { root, now, store, alpha, beta, server, client, lead, bot };
  }

  test("HTTP and the today tool give the same answer, with the rights of list_tasks", async () => {
    const w = await serverWorld();
    try {
      for (const project of ["alpha", "beta"]) {
        const owner = project === "alpha" ? w.alpha : w.beta;
        owner.openTask({
          id: project === "alpha" ? "a" : "b",
          owner: { type: "project", id: project },
          opener: OPENER,
          title: `Task ${project}`,
          message: "do",
          rules: { queue: "default", checks: [], doneBy: "accept" },
        });
        owner.tasks.start(project === "alpha" ? "a" : "b");
      }
      const http = (await (
        await fetch(`${w.server.origin}/v1/today?project=alpha`, {
          headers: { authorization: `Bearer ${w.client}` },
        })
      ).json()) as unknown as TodayAnswer;
      const call = async (token: string, name: string, args: Record<string, unknown>) => {
        const response = await fetch(w.server.url, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        });
        return (await response.json()) as {
          result: { isError?: boolean; content: { text?: string }[]; structuredContent?: TodayAnswer };
        };
      };
      const tool = await call(w.lead, "today", { project: "alpha" });
      expect(tool.result.isError).toBeUndefined();
      expect(tool.result.structuredContent).toEqual(http);
      expect(http.projects.map((item) => item.project)).toEqual(["alpha"]);
      expect(http.projects[0]?.working).toBe(1);

      const leadAll = await call(w.lead, "today", {});
      expect(leadAll.result.structuredContent?.projects.map((item) => item.project)).toEqual(["alpha"]);
      const refused = await call(w.lead, "today", { project: "beta" });
      expect(refused.result.isError).toBe(true);
      expect(refused.result.content[0]?.text).toBe('there is no project "beta"');

      const botAll = await call(w.bot, "today", {});
      expect(botAll.result.structuredContent?.projects.map((item) => item.project)).toEqual(["alpha", "beta"]);

      const badZone = await fetch(`${w.server.origin}/v1/today?zone=Nowhere%2FCity`, {
        headers: { authorization: `Bearer ${w.client}` },
      });
      expect(badZone.status).toBe(400);
      expect(((await badZone.json()) as { message: string }).message).toBe('there is no time zone "Nowhere/City"');
      const badTool = await call(w.lead, "today", { zone: "Nowhere/City" });
      expect(badTool.result.isError).toBe(true);
      expect(badTool.result.content[0]?.text).toBe('there is no time zone "Nowhere/City"');
    } finally {
      await w.server.stop();
      w.store.close();
    }
  });
});
