import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { saveBot, removeBot } from "../../src/bots/bots.ts";
import { validateBotsSettings } from "../../src/bots/settings.ts";
import { EXEC_RUN_TYPE } from "../../src/projects/exec-record.ts";
import { BATCH_LOG_TYPE, noteBatchLog } from "../../src/projects/log.ts";
import { CHECK_RECORD_TYPE, CHECK_RUN_TYPE } from "../../src/projects/state.ts";
import {
  TASK_MESSAGE_OBJECT_TYPE,
  TASK_TEXT_FIELDS,
  TASK_TEXT_OBJECT_TYPE,
  TOLD_OBJECT_TYPE,
  taskMessageId,
  taskTextId,
  toldId,
} from "../../src/store/schema.ts";
import { readTask, saveTask } from "../../src/tasks/persistence.ts";
import { openStore } from "../../src/store/sqlite.ts";
import { validateProjectSettings } from "../../src/tasks/project-settings.ts";
import { expiredRuns } from "./expired-runs.ts";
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

  test("the last run is the one opened last, not the one with the latest time, after the clock was set back", () => {
    const all = [run("a", 1000, { createdOrder: 1 }), run("b", 900, { createdOrder: 2 })];
    expect(removed(all, 100 * DAY)).toEqual([["a"]]);
    // A run without the order is older than one with it.
    expect(removed([run("a", 1000), run("b", 900, { createdOrder: 2 })], 100 * DAY)).toEqual([["a"]]);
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
      task("link", { treeOf: "a", state }),
      task("review", { review: { of: "a", commit: "c" } }),
    ];
    expect(removed(parts("done"), 100 * DAY)).toEqual([["review", "link", "a"]]);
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
      store.purge([{ type: "task", id: "a" }], "test");
      expect(store.get("task", "a")).toBeUndefined();
      expect(store.readSync({ object: { type: "task", id: "a" } }).map((fact) => fact.kind)).toEqual(["object.remove"]);
      expect(store.lastSeq()).toBeGreaterThan(before);
      expect(store.get("task", "b")).toBeDefined();
      const after = store.lastSeq();
      store.purge([{ type: "task", id: "never" }], "test");
      expect(store.lastSeq()).toBe(after);
    } finally {
      store.close();
    }
  });
});

interface Fixture {
  readonly runner: Runner;
  readonly store: ReturnType<typeof openStore>;
  readonly repo: string;
  readonly home: string;
  readonly now: { value: number };
  /** A paused repeating task whose runs stay queued, and one of its runs, closed. */
  series(owner: TaskOwner): { readonly closedRun: () => string; readonly openRun: () => string };
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function fixture(): Promise<Fixture> {
  const root = await tempRoot();
  const repo = join(root, "project");
  const home = join(root, "home");
  mkdirSync(join(repo, ".operad"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "user.email", "test@example.com");
  writeFileSync(join(repo, ".gitignore"), ".operad/\n.operad-worktrees/\n");
  git(repo, "add", ".gitignore");
  git(repo, "commit", "-qm", "start");
  writeFileSync(
    join(repo, ".operad", "project.json"),
    JSON.stringify({ remote: null, keepRunsDays: 7, queues: { default: { agents: ["fake"], places: 5 } } }),
  );
  const store = openStore({ path: join(root, "store.sqlite") });
  saveBot({ store, home }, { name: "ada", agent: "fake", keepRunsDays: 9 });
  const now = { value: START };
  const runner = openRunner({
    store,
    adapters: [new FakeAdapter("fake")],
    agents: { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } },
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
  return { runner, store, repo, home, now, series };
}

/** The same store served again with no project, as after the project was taken out of the list. */
async function unserved(f: Fixture): Promise<Fixture> {
  await f.runner.stop();
  const runner = openRunner({
    store: f.store,
    adapters: [new FakeAdapter("fake")],
    agents: { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } },
    projects: [],
    home: f.home,
    attachmentsDir: join(f.home, "attachments"),
    clock: () => f.now.value,
    watchOptions: { follow: false },
    log: () => undefined,
  });
  return { ...f, runner };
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
      await waitUntil(() => [attached, ...mine].every((path) => !kept(path)));
      expect(f.runner.tasks.get(old)).toBeUndefined();
      expect(await f.runner.chats.get(old)).toBeUndefined();
      expect(f.store.readSync({ object: { type: "chat", id: old } }).map((fact) => fact.kind)).toEqual([
        "object.remove",
      ]);
      expect(f.store.readSync({ object: { type: "task", id: old } })).toHaveLength(1);
      expect([attached, ...mine].map(kept)).toEqual([false, false, false]);
      expect(kept(other)).toBe(true);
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

const PROJECT: TaskOwner = { type: "project", id: "p1" };

/** A run's own worktree with one commit on its branch. */
function addTree(f: Fixture, id: string): string {
  const tree = f.runner.served[0]?.projects.worktreePath(id) ?? "";
  git(f.repo, "worktree", "add", "-q", "-b", `work/${id}`, tree);
  writeFileSync(join(tree, `${id}.txt`), id);
  git(tree, "add", ".");
  git(tree, "commit", "-qm", id);
  return tree;
}

const branches = (f: Fixture, id: string): string => git(f.repo, "branch", "--list", `work/${id}`);

/** Whether a log is there, plain or compressed. */
const kept = (path: string): boolean => existsSync(path) || existsSync(`${path}.zst`);

function logFiles(f: Fixture, names: readonly string[]): readonly string[] {
  const logs = join(f.home, "logs", "p1");
  mkdirSync(logs, { recursive: true });
  return names.map((name) => {
    writeFileSync(join(logs, name), "x");
    return join(logs, name);
  });
}

describe("runs whose project or bot is gone", () => {
  test("a run of a project no longer served goes after the default 14 days", async () => {
    let f = await fixture();
    try {
      const { closedRun } = f.series({ type: "project", id: "p1" });
      const old = closedRun();
      closedRun();
      f = await unserved(f);
      f.now.value = START + 13 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeDefined();
      f.now.value = START + 15 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeUndefined();
    } finally {
      await close(f);
    }
  });

  test("the check and exec records of a run go with it though its project is no longer served", async () => {
    let f = await fixture();
    try {
      const { closedRun } = f.series({ type: "project", id: "p1" });
      const old = closedRun();
      const last = closedRun();
      const types = [CHECK_RECORD_TYPE, CHECK_RUN_TYPE, EXEC_RUN_TYPE];
      // Written under the path the project had, which nothing says any more.
      for (const id of [old, last]) for (const type of types) f.store.put(type, `/was/here/${id}`, {}, "test");
      f = await unserved(f);
      f.now.value = START + 15 * DAY;
      await f.runner.expireRuns();
      const kept = (id: string) => types.map((type) => f.store.get(type, `/was/here/${id}`) !== undefined);
      expect(kept(old)).toEqual([false, false, false]);
      expect(kept(last)).toEqual([true, true, true]);
    } finally {
      await close(f);
    }
  });

  test("a run of a project no longer served stays while a tree the store names is there", async () => {
    let f = await fixture();
    try {
      const { closedRun } = f.series({ type: "project", id: "p1" });
      const recorded = closedRun();
      const chatted = closedRun();
      const elsewhere = closedRun();
      closedRun();
      const trees = [recorded, chatted].map((id) => f.runner.served[0]?.projects.worktreePath(id) ?? "");
      for (const tree of trees) mkdirSync(tree, { recursive: true });
      f.store.put("kept-task-tree", recorded, { project: "p1", path: trees[0] ?? "" }, "test");
      f.runner.chats.open({ id: chatted, agent: "fake", folder: trees[1] ?? "" });
      f.runner.chats.open({ id: elsewhere, agent: "fake", folder: f.repo });
      f = await unserved(f);
      f.now.value = START + 15 * DAY;
      await f.runner.expireRuns();
      expect([recorded, chatted, elsewhere].map((id) => f.runner.tasks.get(id) !== undefined)).toEqual([true, true, false]);
    } finally {
      await close(f);
    }
  });

  test("a run of a removed bot goes after the default 14 days", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series({ type: "bot", id: "ada" });
      const old = closedRun();
      closedRun();
      removeBot(f.store, "ada");
      f.now.value = START + 13 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeDefined();
      f.now.value = START + 15 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeUndefined();
    } finally {
      await close(f);
    }
  });
});

describe("everything of a removed run", () => {
  test("its review and link tasks and the records of its checks and exec links go with it", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series(PROJECT);
      const old = closedRun();
      closedRun();
      const child = (more: object): string => {
        const opened = f.runner.tasks.open({
          owner: PROJECT,
          opener: { type: "chat", id: "chat" },
          message: "part",
          rules: { queue: "default" },
          ...more,
        });
        f.runner.tasks.close(opened.id);
        return opened.id;
      };
      const ids = [old, child({ review: { of: old, commit: "c" } }), child({ treeOf: old })];
      const messages = ids.map((id) => ({ type: TASK_MESSAGE_OBJECT_TYPE, id: taskMessageId(id, 0) }));
      expect(messages.map((row) => f.store.get(row.type, row.id) !== undefined)).toEqual([true, true, true]);
      // One of its texts was there only once; that is history to remove too.
      for (const id of ids) {
        const task = readTask(f.store, id);
        if (task === undefined) throw new Error("no task");
        saveTask(f.store, { ...task, openerText: "part", result: "ended", findings: [] }, "test");
        saveTask(f.store, { ...task, openerText: "part", result: "ended" }, "test");
      }
      const texts = ids.flatMap((id) => TASK_TEXT_FIELDS.map((field) => ({ type: TASK_TEXT_OBJECT_TYPE, id: taskTextId(id, field) })));
      expect(texts.filter((row) => f.store.get(row.type, row.id) !== undefined)).toHaveLength(6);
      const path = f.runner.served[0]?.projects.projectPath ?? "";
      const records = ids.flatMap((id) =>
        [CHECK_RECORD_TYPE, CHECK_RUN_TYPE, EXEC_RUN_TYPE].map((type) => ({ type, id: `${path}/${id}` })),
      );
      for (const record of records) f.store.put(record.type, record.id, { kept: true }, "test");
      const told = ["lead", "bot:ada"].flatMap((session) => ids.map((id) => ({ type: TOLD_OBJECT_TYPE, id: toldId(session, id) })));
      const kept = toldId("lead", "other");
      for (const id of [...told.map((row) => row.id), kept]) {
        f.store.put(TOLD_OBJECT_TYPE, id, { key: "", reports: 0, questions: [] }, "test");
      }
      f.now.value = START + 8 * DAY;
      await f.runner.expireRuns();
      expect(ids.map((id) => f.runner.tasks.get(id))).toEqual([undefined, undefined, undefined]);
      // What was said to each is gone from the history too.
      const said = [...messages, ...texts, ...told];
      expect(said.flatMap((row) => f.store.readSync({ object: row })).map((fact) => fact.kind)).toEqual(
        said.map(() => "object.remove"),
      );
      expect(said.filter((row) => f.store.get(row.type, row.id) !== undefined)).toEqual([]);
      expect(records.map((record) => f.store.get(record.type, record.id))).toEqual(records.map(() => undefined));
      // What sessions were told of them is gone, what they were told of other tasks stays.
      expect([...f.store.versions(TOLD_OBJECT_TYPE).keys()]).toEqual([kept]);
      expect(records.flatMap((record) => f.store.readSync({ object: record })).map((fact) => fact.kind)).toEqual(
        records.map(() => "object.remove"),
      );
    } finally {
      await close(f);
    }
  });

  test("a merged run's tree and branch are gone; a closed run's branch stays", async () => {
    const f = await fixture();
    try {
      const { openRun, closedRun } = f.series(PROJECT);
      const merged = openRun();
      const mergedTree = addTree(f, merged);
      git(f.repo, "merge", "-q", "--no-ff", "-m", "land", `work/${merged}`);
      const data = f.store.get("task", merged)?.data ?? {};
      f.store.put("task", merged, { ...data, state: "done", merged: 0 }, "test");
      const closed = openRun();
      const closedTree = addTree(f, closed);
      f.runner.tasks.close(closed);
      closedRun();
      f.now.value = START + 8 * DAY;
      await f.runner.expireRuns();
      expect([merged, closed].map((id) => f.runner.tasks.get(id))).toEqual([undefined, undefined]);
      expect([mergedTree, closedTree].map((tree) => existsSync(tree))).toEqual([false, false]);
      expect(branches(f, merged)).toBe("");
      expect(branches(f, closed)).toContain(`work/${closed}`);
    } finally {
      await close(f);
    }
  });

  test("its own merge logs go; a batch's log goes with the last of its tasks", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series(PROJECT);
      const first = closedRun();
      const second = closedRun();
      const name = `merge-batch-2-${first}`;
      noteBatchLog(f.store, name, [first, second]);
      const own = logFiles(f, [`merge-${first}-r0.log`, `merge-${first}-r0-e1.log`]);
      const shared = logFiles(f, [`${name}.log`, `${name}-prepare.log`]);
      f.now.value = START + 8 * DAY;
      await f.runner.expireRuns();
      expect(own.map(kept)).toEqual([false, false]);
      expect(shared.map(kept)).toEqual([true, true]);
      closedRun();
      f.now.value = START + 30 * DAY;
      await f.runner.expireRuns();
      expect(shared.map(kept)).toEqual([false, false]);
      expect(f.store.get(BATCH_LOG_TYPE, name)).toBeUndefined();
    } finally {
      await close(f);
    }
  });
});

describe("a removal and what happens beside it", () => {
  test("a run is out of the store before its files go, and one named meanwhile keeps all of its own", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series(PROJECT);
      const first = closedRun();
      const second = closedRun();
      closedRun();
      // The one removed first is whichever the store lists first.
      const [gone, named] = f.runner.tasks.list().map((task) => task.id).filter((id) => id === first || id === second);
      if (gone === undefined || named === undefined) throw new Error("two runs expected");
      const files = logFiles(f, [`task-${gone}-r0-check.log`, `task-${named}-r0-check.log`]);
      f.now.value = START + 8 * DAY;
      const pass = f.runner.expireRuns();
      // Nothing was awaited yet: the run is gone, its files are not.
      expect(f.runner.tasks.get(gone)).toBeUndefined();
      expect(files.map((path) => existsSync(path))).toEqual([true, true]);
      expect(() => f.runner.tasks.reply(gone, "again")).toThrow();
      f.runner.tasks.open({
        owner: PROJECT,
        opener: { type: "chat", id: "chat" },
        message: "after it",
        rules: { queue: "default", after: [named, f.runner.tasks.open({
          owner: PROJECT,
          opener: { type: "chat", id: "chat" },
          message: "never",
          rules: { queue: "default", start: { kind: "at", at: START + 1000 * DAY } },
        }, { confirmed: true }).id] },
      });
      await pass;
      expect(f.runner.tasks.get(named)).toBeDefined();
      expect(files.map(kept)).toEqual([false, true]);
    } finally {
      await close(f);
    }
  });

  test("a run replied to, reviewed or come after while another is removed stays", async () => {
    const f = await fixture();
    try {
      const { closedRun } = f.series(PROJECT);
      const runs = [closedRun(), closedRun(), closedRun(), closedRun()];
      closedRun();
      // The runs in the order they are removed, which is the store's.
      const [gone, replied, reviewed, after] = f.runner.tasks.list().map((task) => task.id).filter((id) => runs.includes(id));
      if (!gone || !replied || !reviewed || !after) throw new Error("four runs expected");
      // A reply reopens a run that is done, not one that is closed.
      f.store.put("task", replied, { ...f.store.get("task", replied)?.data, state: "done" }, "test");
      f.now.value = START + 8 * DAY;
      const pass = f.runner.expireRuns();
      expect(f.runner.tasks.get(gone)).toBeUndefined();
      const opening = { owner: PROJECT, opener: { type: "chat", id: "chat" }, message: "more" } as const;
      f.runner.tasks.reply(replied, "again");
      f.runner.tasks.open({ ...opening, rules: { queue: "default" }, review: { of: reviewed, commit: "c" } });
      const never = f.runner.tasks.open(
        { ...opening, rules: { queue: "default", start: { kind: "at", at: START + 1000 * DAY } } },
        { confirmed: true },
      );
      f.runner.tasks.open({ ...opening, rules: { queue: "default", after: [after, never.id] } });
      await pass;
      expect([replied, reviewed, after].map((id) => f.runner.tasks.get(id) !== undefined)).toEqual([true, true, true]);
    } finally {
      await close(f);
    }
  });

  test("the tasks a pass reads grow with the runs that are due, not with their square", async () => {
    // How often a pass that removes this many runs reads a field of a task it was given.
    const reads = async (due: number): Promise<number> => {
      const f = await fixture();
      try {
        const { closedRun } = f.series(PROJECT);
        const runs = Array.from({ length: due }, closedRun);
        closedRun();
        // A pass with nothing due: what the ended runs set off is over before the counting starts.
        await f.runner.expireRuns();
        let count = 0;
        const counted = (found: Task): Task =>
          new Proxy(found, {
            get: (target, field, receiver): unknown => {
              count += 1;
              return Reflect.get(target, field, receiver);
            },
          });
        // The pass asks the index: each task it is given there is counted.
        const view = f.runner.tasks.view.bind(f.runner.tasks);
        const get = f.runner.tasks.get.bind(f.runner.tasks);
        const found = (task: Task | undefined): Task | undefined => (task === undefined ? undefined : counted(task));
        f.runner.tasks.view = () => {
          const real = view();
          return new Proxy(real, {
            get: (target, field): unknown => {
              if (field === "get") return (id: string) => found(target.get(id));
              if (field === "latestRun") return (id: string) => found(target.latestRun(id));
              if (field === "namersOf") return (id: string) => target.namersOf(id).map(counted);
              if (field === "keys") return () => target.keys();
              throw new Error(`the pass asked the index for ${String(field)}: count it here`);
            },
          });
        };
        f.now.value = START + 8 * DAY;
        await f.runner.expireRuns();
        expect(runs.filter((id) => get(id) !== undefined)).toEqual([]);
        return count;
      } finally {
        await close(f);
      }
    };
    const few = await reads(10);
    expect(few).toBeGreaterThan(10);
    // Four times the runs: about four times the reads, where a look at every task for every run reads sixteen times.
    expect(await reads(40)).toBeLessThan(6 * few);
  });

  test("files left by a stopped pass are deleted by the next", async () => {
    const f = await fixture();
    try {
      f.store.put("task-expired", "gone", { tasks: [{ id: "gone", logs: "p1" }] }, "test");
      const [log] = logFiles(f, ["task-gone-r0-check.log"]);
      await f.runner.expireRuns();
      expect(existsSync(log ?? "")).toBe(false);
      expect(f.store.get("task-expired", "gone")).toBeUndefined();
    } finally {
      await close(f);
    }
  });
});
