import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { createBot } from "../../src/bots/bots.ts";
import { validateBotsSettings } from "../../src/bots/settings.ts";
import { openStore } from "../../src/store/sqlite.ts";
import { validateProjectSettings } from "../../src/tasks/project-settings.ts";
import { expiredRuns } from "../../src/tasks/retention.ts";
import { openRunner, type Runner } from "../../src/tasks/runner.ts";
import { schemaProblems } from "../../src/tasks/settings-schema.ts";
import { projectSettingsView } from "../../src/tasks/settings-view.ts";
import type { Task, TaskOwner } from "../../src/tasks/types.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const DAY = 86_400_000;
const START = Date.parse("2026-03-02T08:00:00Z");

function task(id: string, more: Partial<Task> = {}): Task {
  const base = { id, state: "done", createdAt: 0, updatedAt: 0, rules: { after: [] }, links: [] };
  // Only the fields the rule reads.
  return { ...base, ...more } as unknown as Task;
}

const run = (id: string, createdAt: number, more: Partial<Task> = {}): Task =>
  task(id, { seriesId: "s", createdAt, ...more });

const removed = (all: readonly Task[], now: number, days = 7): readonly (readonly string[])[] =>
  expiredRuns(all, () => days, now).map((family) => family.map((item) => item.id));

describe("which runs have been kept long enough", () => {
  test("an ended run goes once its days have passed, not before", () => {
    const all = [run("a", 1), run("b", 2, { state: "closed" }), run("c", 3)];
    expect(removed(all, 7 * DAY - 1)).toEqual([]);
    expect(removed(all, 7 * DAY)).toEqual([["a"], ["b"]]);
  });

  test("the last run stays however old, and so does a task that is no run", () => {
    expect(removed([run("a", 1), task("t")], 100 * DAY)).toEqual([]);
  });

  test("a run that has not ended is never removed", () => {
    const all = ["queued", "working", "pending"].map((state, index) =>
      run(state, index, { state: state as Task["state"] }),
    );
    expect(removed([...all, run("z", 9)], 100 * DAY)).toEqual([]);
  });

  test("the review and link tasks of a run go with it, first; one not ended keeps them all", () => {
    const parts = (state: Task["state"]): Task[] => [
      run("a", 1),
      run("z", 9),
      task("review", { review: { of: "a", commit: "c" } }),
      task("link", { treeOf: "a", state }),
    ];
    expect(removed(parts("done"), 100 * DAY)).toEqual([["link", "review", "a"]]);
    expect(removed(parts("working"), 100 * DAY)).toEqual([]);
  });

  test("a run that a task not ended comes after or was opened by stays", () => {
    const base = [run("a", 1), run("z", 9)];
    const after = task("n", { state: "queued", rules: { after: ["a"] } as unknown as Task["rules"] });
    const opened = task("m", { state: "pending", opener: { type: "session", id: "a" } });
    expect(removed([...base, after], 100 * DAY)).toEqual([]);
    expect(removed([...base, opened], 100 * DAY)).toEqual([]);
    expect(removed([...base, { ...after, state: "done" }], 100 * DAY)).toEqual([["a"]]);
  });
});

describe("keepRunsDays in the settings", () => {
  test("a project takes 7 to 14 and refuses the rest", () => {
    const read = (keepRunsDays: unknown) => validateProjectSettings({ keepRunsDays }, { projectPath: "/p" });
    expect(read(7).keepRunsDays).toBe(7);
    expect(read(14).keepRunsDays).toBe(14);
    for (const wrong of [6, 15, 7.5, "7"]) expect(() => read(wrong)).toThrow("keepRunsDays");
    expect(schemaProblems({ keepRunsDays: 10, queues: { q: { places: 1 } } })).toEqual([]);
    expect(schemaProblems({ keepRunsDays: 15, queues: { q: { places: 1 } } })).toEqual(["keepRunsDays: must be at most 14"]);
  });

  test("the settings an agent reads say the days in force", () => {
    const view = (given: object) => projectSettingsView(validateProjectSettings(given, { projectPath: "/p" }));
    expect(view({}).keep_runs_days).toBe(14);
    expect(view({ keepRunsDays: 8 }).keep_runs_days).toBe(8);
  });

  test("a bot takes 7 to 14 and refuses the rest", () => {
    const read = (keepRunsDays: unknown) =>
      validateBotsSettings("/home", { bots: { ada: { agent: "fake", keepRunsDays } } });
    expect(read(9)[0]?.keepRunsDays).toBe(9);
    for (const wrong of [6, 15]) expect(() => read(wrong)).toThrow("bots.ada.keepRunsDays");
  });
});

describe("the store forgets an object", () => {
  test("its row and its earlier facts go, one removal fact stays and numbers go on", async () => {
    const store = openStore({ path: join(await tempRoot(), "s.sqlite") });
    try {
      store.put("task", "a", { n: 1 }, "test");
      store.put("task", "b", { n: 1 }, "test");
      store.append([{ kind: "chat.message", object: { type: "task", id: "a" }, cause: "test", payload: {} }]);
      const before = store.lastSeq();
      store.purge("task", "a", "test");
      expect(store.get("task", "a")).toBeUndefined();
      expect(store.readSync({ object: { type: "task", id: "a" } }).map((fact) => fact.kind)).toEqual(["object.remove"]);
      expect(store.lastSeq()).toBeGreaterThan(before);
      expect(store.get("task", "b")).toBeDefined();
      const after = store.lastSeq();
      store.purge("task", "never", "test");
      expect(store.lastSeq()).toBe(after);
    } finally {
      store.close();
    }
  });
});

interface Fixture {
  readonly runner: Runner;
  readonly store: ReturnType<typeof openStore>;
  readonly home: string;
  readonly now: { value: number };
  /** A paused repeating task whose runs stay queued, and one of its runs, closed. */
  series(owner: TaskOwner): { readonly closedRun: () => string; readonly openRun: () => string };
}

async function fixture(): Promise<Fixture> {
  const root = await tempRoot();
  const repo = join(root, "project");
  const home = join(root, "home");
  mkdirSync(join(repo, ".operad"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  writeFileSync(
    join(repo, ".operad", "project.json"),
    JSON.stringify({ remote: null, keepRunsDays: 7, queues: { default: { agents: ["fake"], places: 5 } } }),
  );
  const store = openStore({ path: join(root, "store.sqlite") });
  createBot({ store, home }, { name: "ada", agent: "fake", keepRunsDays: 9 });
  const now = { value: START };
  const runner = openRunner({
    store,
    adapters: [new FakeAdapter("fake")],
    agents: { agents: { fake: { sessions: 5, wallTimeSecs: 600, stallSecs: 600 } } },
    projects: [{ id: "p1", path: repo }],
    home,
    attachmentsDir: join(root, "attachments"),
    clock: () => now.value,
    watchOptions: { follow: false },
    log: () => undefined,
  });
  const series: Fixture["series"] = (owner) => {
    const opener = { type: "chat", id: "chat" } as const;
    const queue = owner.type === "project" ? { queue: "default" } : {};
    const never = runner.tasks.open(
      { owner, opener, message: "later", rules: { ...queue, start: { kind: "at", at: START + 1000 * DAY } } },
      { confirmed: true },
    );
    const template = runner.tasks.open(
      {
        owner,
        opener,
        message: "look",
        rules: { ...queue, after: [never.id], start: { kind: "calendar", days: [1], time: "09:00", zone: "UTC" } },
      },
      { confirmed: true },
    );
    runner.tasks.pause(template.id);
    const openRun = (): string => {
      now.value += 1000;
      return runner.tasks.runNow(template.id).id;
    };
    const closedRun = (): string => {
      const id = openRun();
      runner.tasks.close(id);
      return id;
    };
    return { openRun, closedRun };
  };
  return { runner, store, home, now, series };
}

async function close({ runner, store }: Fixture): Promise<void> {
  await runner.stop();
  store.close();
}

describe("the running server removes old runs", () => {
  test("a project's run goes with its chat, attached files and logs after its days", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series({ type: "project", id: "p1" });
      const old = closedRun();
      const last = closedRun();
      f.runner.chats.open({ id: old, agent: "fake", folder: f.home });
      const message = await f.runner.chats.post(old, {
        text: "see this",
        attachments: [{ name: "a.txt", bytes: new TextEncoder().encode("a") }],
      });
      const attached = message.attachments[0]?.path ?? "";
      const logs = join(f.home, "logs", "p1");
      mkdirSync(logs, { recursive: true });
      const mine = [`task-${old}-r1-check.log`, `${old}-2.log`].map((name) => join(logs, name));
      const other = join(logs, `task-${last}-r1-check.log`);
      for (const path of [...mine, other]) writeFileSync(path, "x");

      f.now.value = START + 6 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeDefined();

      f.now.value = START + 8 * DAY;
      // The tick starts the pass by itself.
      f.runner.tick();
      await waitUntil(() => f.runner.tasks.get(old) === undefined);
      expect(await f.runner.chats.get(old)).toBeUndefined();
      expect(f.store.readSync({ object: { type: "chat", id: old } }).map((fact) => fact.kind)).toEqual([
        "object.remove",
      ]);
      expect(f.store.readSync({ object: { type: "task", id: old } })).toHaveLength(1);
      expect([attached, ...mine].map((path) => existsSync(path))).toEqual([false, false, false]);
      expect(existsSync(other)).toBe(true);
      expect(f.runner.tasks.get(last)).toBeDefined();
    } finally {
      await close(f);
    }
  });

  test("a bot's run is kept the bot's days, and a run not ended stays", async () => {
    const f = await fixture();
    try {
      const { closedRun, openRun } = f.series({ type: "bot", id: "ada" });
      const old = closedRun();
      const waiting = openRun();
      f.now.value = START + 8 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeDefined();
      f.now.value = START + 100 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeUndefined();
      expect(f.runner.tasks.get(waiting)?.state).toBe("queued");
    } finally {
      await close(f);
    }
  });

  test("a run whose worktree is still there stays", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series({ type: "project", id: "p1" });
      const old = closedRun();
      closedRun();
      const tree = f.runner.served[0]?.projects.worktreePath(old) ?? "";
      mkdirSync(tree, { recursive: true });
      f.now.value = START + 100 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeDefined();
    } finally {
      await close(f);
    }
  });
});
