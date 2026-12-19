/** A task's chain is fixed when it is opened, and only the generated default runs. */

import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  KINDS_BEYOND_DEFAULT,
  TaskRuleError,
  generatedDefaultChain,
  openStore,
  openTasks,
  type ProjectSettings,
  type Task,
  type Tasks,
} from "../../src/index.ts";
import { TASK_OBJECT_TYPE } from "../../src/tasks/persistence.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";
import { fixture, ok, refused } from "../connection/support.ts";
import { httpFixture } from "../connection/http-support.ts";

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
  review: { queue: "review", rounds: 2, acceptWhenClean: false },
};

async function setup(settings: ProjectSettings = SETTINGS): Promise<{
  tasks: Tasks;
  store: ReturnType<typeof openStore>;
}> {
  const store = openStore({ path: join(await tempRoot(), "links.sqlite") });
  let next = 1;
  const tasks = openTasks({
    store,
    clock: () => 1_000,
    newId: () => `t${next++}`,
    projectSettings: settings,
    queuePlaces: { q: 2, checks: 1, review: 1 },
    agents: { agents: { fake: { sessions: 4, wallTimeSecs: 60, stallSecs: 10 } } },
    checks: { run: () => ({ passed: true }) },
    merge: { merge: () => ({ ok: true }) },
  });
  return { tasks, store };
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
        code: { doer: "agent", queue: "q", brief: "work.md", changes: true, reviews: false, then: "look" },
        look: { doer: "person", person: true },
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
