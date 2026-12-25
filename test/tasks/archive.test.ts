/**
 * What the running server archives by the hour: the store's replaced contents,
 * but for those of repeating tasks' runs, and the logs of tasks that ended.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeAdapter } from "../../src/agents/fake.ts";
import { noteBatchLog, readLogEnd } from "../../src/projects/log.ts";
import { latestCheck, linkOutput, MISSING_CHECK_LOG } from "../../src/projects/work.ts";
import { saveCheckRecord } from "../../src/projects/state.ts";
import { ARCHIVE_AFTER_MS } from "../../src/store/index.ts";
import { openStore } from "../../src/store/sqlite.ts";
import { openRunner, type Runner } from "../../src/tasks/runner.ts";
import type { TaskLink } from "../../src/tasks/links.ts";
import type { Task } from "../../src/tasks/types.ts";
import { archivedRows, storeRows, type RawRow } from "../fixtures/archived-rows.ts";
import { cleanupTempRoots, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

const DAY = 86_400_000;
const START = Date.parse("2026-03-02T08:00:00Z");
const PROJECT = { type: "project", id: "p1" } as const;
const opener = { type: "chat", id: "chat" } as const;

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function fixture() {
  const root = await tempRoot();
  const repo = join(root, "project");
  const home = join(root, "home");
  const path = join(home, "store.sqlite");
  mkdirSync(join(repo, ".operad"), { recursive: true });
  mkdirSync(home);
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
  const now = { value: START };
  const store = openStore({ path, clock: () => now.value });
  const logged: string[] = [];
  const open = (): Runner =>
    openRunner({
      store,
      adapters: [new FakeAdapter("fake")],
      agents: { agents: { fake: { wallTimeSecs: 600, stallSecs: 600 } } },
      projects: [{ id: "p1", path: repo }],
      home,
      attachmentsDir: join(root, "attachments"),
      clock: () => now.value,
      watchOptions: { follow: false },
      log: (line) => logged.push(line),
    });
  const runner = open();
  const never = runner.tasks.open(
    { owner: PROJECT, opener, message: "never", rules: { queue: "default", start: { kind: "at", at: START + 1000 * DAY } } },
    { confirmed: true },
  );
  /** A task that stays queued until the end of the test. */
  const waiting = (more: object = {}): string =>
    runner.tasks.open({ owner: PROJECT, opener, message: "wait", rules: { queue: "default", after: [never.id] }, ...more }).id;
  const closed = (more: object = {}): string => {
    const id = waiting(more);
    runner.tasks.close(id);
    return id;
  };
  const series = (): (() => string) => {
    const template = runner.tasks.open(
      {
        owner: PROJECT,
        opener,
        message: "look",
        rules: { queue: "default", after: [never.id], start: { kind: "calendar", days: [1], time: "09:00", zone: "UTC" } },
      },
      { confirmed: true },
    );
    runner.tasks.pause(template.id);
    return () => {
      now.value += 1000;
      const id = runner.tasks.runNow(template.id).id;
      runner.tasks.close(id);
      return id;
    };
  };
  const logs = join(home, "logs", "p1");
  mkdirSync(logs, { recursive: true });
  const logFile = (name: string, text = `text of ${name}\n`): string => {
    writeFileSync(join(logs, name), text);
    return join(logs, name);
  };
  const close = async (live: Runner = runner): Promise<void> => {
    await live.stop();
    store.close();
  };
  return { repo, home, path, folder: join(home, "archive", "store"), now, store, runner, open, logged, waiting, closed, series, logFile, close };
}

/** The objects whose contents went, or stayed, by the facts that name them. */
const about = (rows: readonly RawRow[], id: string): readonly RawRow[] =>
  rows.filter((row) => row.object_id !== null && row.object_id.split("/").includes(id));

describe("the store, by the hour", () => {
  test("the copies of a repeating task's runs, and of what they ran, stay in the store until they expire", async () => {
    const f = await fixture();
    try {
      const run = f.series();
      const old = run();
      const latest = run();
      const review = f.closed({ review: { of: latest, commit: "c" } });
      const plain = f.closed();
      // A shared merge log's record, written twice for a run and twice for another task.
      noteBatchLog(f.store, "merge-batch-1-run", [old]);
      noteBatchLog(f.store, "merge-batch-1-run", [latest]);
      noteBatchLog(f.store, "merge-batch-1-plain", [plain]);
      noteBatchLog(f.store, "merge-batch-1-plain", ["other"]);
      // Rows that are filed under a folder or a session, and end in the task.
      for (const id of [latest, plain]) {
        for (const n of [1, 2]) {
          f.store.put("project-check", `${f.repo}/${id}`, { n }, "test");
          f.store.put("mcp-told", `lead/${id}`, { n }, "test");
        }
      }
      const before = storeRows(f.path);
      f.now.value = START + 4 * DAY;
      await f.runner.expireRuns();
      expect(f.logged).toEqual([]);

      const archived = archivedRows(f.folder);
      for (const id of [old, latest, review]) {
        expect(about(archived, id)).toEqual([]);
        expect(about(storeRows(f.path).slice(0, before.length), id)).toEqual(about(before, id));
      }
      expect(about(archived, plain).map((row) => row.object_type).sort()).toContain("mcp-told");
      expect(about(archived, plain).some((row) => row.object_type === "task")).toBe(true);
      expect(about(archived, plain).some((row) => row.object_type === "project-check")).toBe(true);
      expect(archived.filter((row) => row.object_type === "merge-batch-log").map((row) => row.object_id)).toEqual([
        "merge-batch-1-plain",
      ]);

      // The run expires: nothing of it is left anywhere.
      f.now.value = START + 8 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(old)).toBeUndefined();
      expect(about(archivedRows(f.folder), old)).toEqual([]);
      expect(about(storeRows(f.path), old).map((row) => row.kind)).not.toContain("object.put");
    } finally {
      await f.close();
    }
  });

  test("tasks read and recover as before over emptied rows, and the pass comes with the tick", async () => {
    const f = await fixture();
    let live: Runner = f.runner;
    try {
      const ids = [f.closed(), f.closed(), f.waiting()];
      const before = ids.map((id) => f.runner.tasks.get(id));
      f.now.value = START + 4 * DAY;
      f.runner.tick();
      await waitUntil(() => storeRows(f.path).some((row) => row.payload === null));
      await f.runner.stop();
      live = f.open();
      expect(ids.map((id) => live.tasks.get(id))).toEqual(before);
      live.tasks.close(ids[2] ?? "");
      expect(live.tasks.get(ids[2] ?? "")?.state).toBe("closed");
    } finally {
      await f.close(live);
    }
  });
});

describe("the logs, by the hour", () => {
  test("those of tasks ended three days are compressed; every other log stays", async () => {
    const f = await fixture();
    try {
      const ended = f.closed();
      const open = f.waiting();
      f.now.value = START + DAY;
      const late = f.closed();
      noteBatchLog(f.store, `merge-batch-2-${ended}`, [ended, "purged"]);
      noteBatchLog(f.store, `merge-batch-2-${open}`, [ended, open]);
      const due = [
        `task-${ended}-r1-check.log`,
        `task-${ended}-prepare-r0.log`,
        `merge-${ended}-r0.log`,
        `merge-batch-2-${ended}.log`,
        `merge-batch-2-${ended}-prepare-e1.log`,
      ].map((name) => f.logFile(name));
      const stay = [
        `task-${open}-r1-check.log`,
        `task-${late}-r1-check.log`,
        `merge-batch-2-${open}.log`,
        "desktop-updates.log",
        "task-unknown-r1-check.log",
      ].map((name) => f.logFile(name));
      const unfinished = f.logFile(`.task-${ended}-r1-check.log.zst.1.x.tmp`);

      f.now.value = START + ARCHIVE_AFTER_MS;
      await f.runner.expireRuns();
      expect(f.logged).toEqual([]);
      expect(due.map((path) => [existsSync(path), existsSync(`${path}.zst`)])).toEqual(due.map(() => [false, true]));
      expect(stay.map((path) => [existsSync(path), existsSync(`${path}.zst`)])).toEqual(stay.map(() => [true, false]));
      expect(existsSync(unfinished)).toBe(false);
      for (const path of due) {
        const name = path.slice(path.lastIndexOf("/") + 1);
        expect(Bun.zstdDecompressSync(readFileSync(`${path}.zst`)).toString()).toBe(`text of ${name}\n`);
      }
    } finally {
      await f.close();
    }
  });

  test("the three days count from the end, not from a later rename or report; a record with no such time counts from its last change", async () => {
    const f = await fixture();
    try {
      const renamed = f.closed();
      const reported = f.closed();
      const older = f.closed();
      f.now.value = START + 2 * DAY;
      f.runner.tasks.rename(renamed, "another name");
      f.runner.tasks.report(reported, "one more word");
      // As a task stored before the time of its end was kept.
      const { stepAt: _stepAt, ...data } = f.store.get("task", older)?.data ?? {};
      f.store.put("task", older, data, "test");
      const paths = [renamed, reported, older].map((id) => f.logFile(`task-${id}-r1-check.log`));

      f.now.value = START + ARCHIVE_AFTER_MS;
      await f.runner.expireRuns();
      expect(f.logged).toEqual([]);
      expect(paths.map((path) => existsSync(`${path}.zst`))).toEqual([true, true, true]);
    } finally {
      await f.close();
    }
  });

  test("an expired run's compressed logs go with it, a shared merge's too", async () => {
    const f = await fixture();
    try {
      const run = f.series();
      const first = run();
      const second = run();
      run();
      const batch = `merge-batch-2-${first}`;
      noteBatchLog(f.store, batch, [first, second]);
      const paths = [`task-${first}-r1-check.log`, `${batch}.log`, `${batch}-prepare.log`].map((name) => f.logFile(name));
      f.now.value = START + 4 * DAY;
      await f.runner.expireRuns();
      expect(paths.map((path) => existsSync(`${path}.zst`))).toEqual([true, true, true]);
      f.now.value = START + 8 * DAY;
      await f.runner.expireRuns();
      expect(f.runner.tasks.get(second)).toBeUndefined();
      expect(paths.flatMap((path) => [path, `${path}.zst`]).filter((path) => existsSync(path))).toEqual([]);
    } finally {
      await f.close();
    }
  });

  test("a compressed log is read like a plain one, by a task's check and by a link's output", async () => {
    const f = await fixture();
    try {
      const id = f.closed();
      const long = `${"early\n".repeat(4000)}the end\n`;
      const path = f.logFile(`task-${id}-l1-check.log`, long);
      saveCheckRecord(f.store, f.repo, {
        taskId: id,
        repository: f.repo,
        revision: 1,
        commit: "abc",
        passed: false,
        work: [],
        changedTree: true,
        log: path,
        at: 1,
      });
      // A link's output is found by the log's name: of a chain's check, the link's number.
      const link = { number: 1, kind: "check", state: "done" } as unknown as TaskLink;
      const task = { id, head: 1, chainRun: {}, links: [link], chain: [{ kind: "check", doer: "exec" }] } as unknown as Task;
      const location = { projectPath: f.repo, projectId: "p1", home: f.home };
      const read = () => [latestCheck(f.store, f.repo, id)?.logTail, linkOutput(location, task, link)];
      const plain = read();
      expect(plain[0]).toEndWith("the end\n");
      expect(plain[1]).toBe(plain[0]);

      f.now.value = START + 4 * DAY;
      await f.runner.expireRuns();
      expect(existsSync(path)).toBe(false);
      expect(read()).toEqual(plain);
      expect(readLogEnd(path, 4)).toBe("end\n");
      expect(readLogEnd(`${path}-none`, 4)).toBeUndefined();
      expect(MISSING_CHECK_LOG).not.toBe(plain[0] ?? "");
    } finally {
      await f.close();
    }
  });
});
