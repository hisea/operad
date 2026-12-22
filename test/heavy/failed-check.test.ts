/** Judging a failed check by the task's change and the machine load. */

import { listFlakyTests, listRerunCounts } from "../../src/projects/flaky.ts";
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LOAD_POLL_MS,
  failureBelongsToTask,
  notCodeTestHooks,
  openProjects,
  openStore,
  projectSettingsPath,
} from "../../src/index.ts";
import { manualClock, type ManualClock } from "../manual-clock.ts";
import { hookTaskSaves } from "../fixtures/runner-world.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(() => {
  notCodeTestHooks.load = undefined;
  notCodeTestHooks.wait = undefined;
});

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

function commitMain(repo: string, file: string, text: string): void {
  const full = join(repo, file);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  git(repo, ["add", file]);
  git(repo, ["commit", "-qm", file]);
}

function commitIn(worktree: string, file: string, text = "changed\n"): void {
  const full = join(worktree, file);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  git(worktree, ["add", file]);
  git(worktree, ["commit", "-qm", file]);
}

function writeSettings(repo: string, settings: Record<string, unknown>): void {
  mkdirSync(join(repo, ".operad"), { recursive: true });
  writeFileSync(
    projectSettingsPath(repo),
    JSON.stringify({ remote: null, ...settings }, null, 2),
  );
}

function invokeCount(root: string): number {
  try {
    return readFileSync(join(root, "invocations"), "utf8")
      .split("\n")
      .filter((line) => line.length > 0).length;
  } catch {
    return 0;
  }
}

interface Repo {
  readonly root: string;
  readonly repo: string;
  readonly home: string;
  readonly storePath: string;
}

async function makeRepo(
  settings: Record<string, unknown>,
  files: Readonly<Record<string, string>> = {},
): Promise<Repo> {
  const root = await tempRoot();
  const repo = join(root, "project");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "README.md"), "# test\n");
  for (const [file, text] of Object.entries(files)) {
    const full = join(repo, file);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, text);
  }
  git(repo, ["add", "."]);
  git(repo, ["commit", "-qm", "start"]);
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  writeFileSync(
    join(repo, ".git", "info", "exclude"),
    ".operad/\n.operad-worktrees/\n",
  );
  writeSettings(repo, settings);
  return {
    root,
    repo,
    home: join(root, "home"),
    storePath: join(root, "store.sqlite"),
  };
}

function openRepo(repo: Repo, clock: ManualClock) {
  const store = openStore({ path: repo.storePath });
  hookTaskSaves(store);
  const projects = openProjects({
    store,
    projectPath: repo.repo,
    home: repo.home,
    clock: () => clock.now(),
    timerClock: clock,
    agents: {
      agents: { fake: { sessions: 20, wallTimeSecs: 600, stallSecs: 600 } },
    },
  });
  return { store, projects };
}

function prepareTask(
  projects: ReturnType<typeof openRepo>["projects"],
  id: string,
  changedFile: string,
  checks?: readonly string[],
): void {
  projects.openTask({
    id,
    owner: { type: "project", id: "p" },
    opener: { type: "chat", id: "c" },
    message: `do ${id}`,
    ...(checks === undefined ? {} : { rules: { checks } }),
  });
  projects.tasks.start(id);
  const ensured = projects.ensureWorktree(id);
  if (ensured.kind !== "ready") throw new Error(ensured.message);
  commitIn(ensured.path, changedFile);
  projects.tasks.finishWork(id);
}

const MATCH = "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$";

function failConfig(run: string, rerun: string): Record<string, unknown> {
  return {
    run,
    failed: { match: MATCH, rerun, max: 10 },
  };
}

function waitScheduled(
  clock: ManualClock,
  store: ReturnType<typeof openStore>,
  id: string,
): Promise<void> {
  return clock.when(
    () => store.get("task-check-wait", id) !== undefined && clock.pending > 0,
  );
}

function waitRecord(store: ReturnType<typeof openStore>, id: string): boolean {
  return store.get("task-check-wait", id) !== undefined;
}

describe("a failed check judged by the task's change", () => {
  test("every failed test passed alone: the check passes and records the load", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    commitMain(
      repo,
      "check.sh",
      [
        `echo run >> '${counter}'`,
        'if [ "$1" = "--alone" ]; then exit 0; fi',
        "echo 'test/widget.test.ts:'",
        "echo '(fail) widget > shape [1ms]'",
        "exit 1",
      ].join("\n"),
    );
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 1 },
    });
    const clock = manualClock();
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    const { store, projects } = openRepo(full, clock);
    try {
      notCodeTestHooks.load = () => ({ load1: 3, cores: 10 });
      prepareTask(projects, "t1", "test/widget.test.ts");
      const checked = await projects.tasks.runChecks("t1");
      expect(checked.state).toBe("pending");
      expect(checked.reason).toBe("waiting for you to accept the task");
      expect(invokeCount(root)).toBe(2);
      const flaky = listFlakyTests(store, projects.projectPath);
      expect(flaky).toHaveLength(1);
      expect(flaky[0]?.occurrences[0]?.load).toEqual({ load1: 3, cores: 10 });
      expect(listRerunCounts(store)).toEqual([{ name: "widget > shape", count: 1 }]);
    } finally {
      store.close();
    }
  });

  test("a failed test that fails alone on a file the task did not touch waits for the person", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    commitMain(
      repo,
      "check.sh",
      [
        `echo run >> '${counter}'`,
        "echo 'test/other.test.ts:'",
        "echo '(fail) other > shape [1ms]'",
        "exit 1",
      ].join("\n"),
    );
    commitMain(repo, "test/other.test.ts", "// not the task's\n");
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 2, loadLimit: 5 },
    });
    const clock = manualClock();
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    const { store, projects } = openRepo(full, clock);
    try {
      notCodeTestHooks.load = () => ({ load1: 2, cores: 10 });
      prepareTask(projects, "t1", "docs/note.md");
      const checked = await projects.tasks.runChecks("t1");
      expect(checked.state).toBe("pending");
      expect(checked.reason).toStartWith(
        'check failed 2 times: the failed test "other > shape"',
      );
      expect(checked.reason).not.toContain("did not touch");
      expect(checked.reason).not.toContain("unknown");
      expect(checked.fails).toBe(0);
      expect(checked.failures ?? 0).toBe(0);
      expect(invokeCount(root)).toBe(4);
      expect(clock.pending).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a test timeout under load waits for a quiet machine and a second timeout waits for the person", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    const script = [
      `echo run >> '${counter}'`,
      "echo 'test/widget.test.ts:'",
      "echo '(fail) widget > slow [30001ms]'",
      "exit 1",
    ].join("\n");
    commitMain(repo, "check.sh", script);
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    });
    const clock = manualClock();
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    const { store, projects } = openRepo(full, clock);
    try {
      let load = 20;
      notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
      prepareTask(projects, "t1", "test/widget.test.ts");
      const running = projects.tasks.runChecks("t1");
      await waitScheduled(clock, store, "t1");
      expect(invokeCount(root)).toBe(2);
      expect(waitRecord(store, "t1")).toBe(true);
      expect(projects.tasks.get("t1")).toMatchObject({ state: "working", step: "check" });
      load = 2;
      clock.advance(LOAD_POLL_MS);
      const waited = await running;
      expect(waited.state).toBe("pending");
      expect(waited.reason).toStartWith("check failed 2 times:");
      expect(waited.reason).toContain("widget > slow");
      expect(waited.fails).toBe(0);
      expect(waited.failures ?? 0).toBe(0);
      expect(invokeCount(root)).toBe(4);
      expect(waitRecord(store, "t1")).toBe(false);
    } finally {
      store.close();
    }
  });

  test("the command hitting its time limit under load waits, runs once more, and waits for the person", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    const marker = join(root, "started");
    commitMain(
      repo,
      "slow.sh",
      [
        `echo run >> '${counter}'`,
        `echo started > '${marker}'`,
        "sleep 30",
      ].join("\n"),
    );
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checks: ["sh slow.sh"],
      doneBy: "accept",
      commandTimeoutSecs: 1,
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    });
    const clock = manualClock();
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    const { store, projects } = openRepo(full, clock);
    try {
      let load = 20;
      notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
      prepareTask(projects, "t1", "src/slow.ts");
      const running = projects.tasks.runChecks("t1");
      await waitForFile(marker);
      clock.advance(1_000);
      await waitScheduled(clock, store, "t1");
      expect(invokeCount(root)).toBe(1);
      expect(waitRecord(store, "t1")).toBe(true);
      rmSync(marker, { force: true });
      load = 2;
      clock.advance(LOAD_POLL_MS);
      await waitForFile(marker);
      clock.advance(1_000);
      const waited = await running;
      expect(waited.state).toBe("pending");
      expect(waited.reason).toStartWith("check failed 2 times:");
      expect(waited.reason).toContain("stopped after 1s");
      expect(waited.fails).toBe(0);
      expect(waited.failures ?? 0).toBe(0);
      expect(invokeCount(root)).toBe(2);
      expect(waitRecord(store, "t1")).toBe(false);
    } finally {
      store.close();
    }
  });

  test("a test that times out alone on a quiet machine is the code and goes back to the agent", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    commitMain(
      repo,
      "check.sh",
      [
        `echo run >> '${counter}'`,
        "echo 'test/widget.test.ts:'",
        "echo '(fail) widget > slow [30001ms]'",
        "exit 1",
      ].join("\n"),
    );
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    });
    const clock = manualClock();
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    const { store, projects } = openRepo(full, clock);
    try {
      notCodeTestHooks.load = () => ({ load1: 2, cores: 10 });
      prepareTask(projects, "t1", "test/widget.test.ts");
      const failed = await projects.tasks.runChecks("t1");
      expect(failed.state).toBe("working");
      expect(failed.step).toBe("work");
      expect(failed.fails).toBe(1);
      expect(failed.failures).toBe(1);
      expect(failed.lastFailure).toContain("widget > slow");
      expect(invokeCount(root)).toBe(2);
      expect(clock.pending).toBe(0);
    } finally {
      store.close();
    }
  });

  test("the judge follows the test file and the files it can reach", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(join(root, "test"), { recursive: true });
    writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "src", "b.ts"), "export const b = 2;\n");
    writeFileSync(
      join(root, "test", "a.test.ts"),
      'import { a } from "../src/a.ts";\nconsole.log(a);\n',
    );
    expect(failureBelongsToTask(root, "test/a.test.ts", ["src/a.ts"])).toBe(true);
    expect(failureBelongsToTask(root, "test/a.test.ts", ["src/b.ts"])).toBe(false);
    expect(failureBelongsToTask(root, "test/a.test.ts", ["test/a.test.ts"])).toBe(true);
    expect(failureBelongsToTask(root, "test/a.test.ts", ["docs/a.md"])).toBe(false);
    expect(failureBelongsToTask(root, "test/missing.test.ts", ["src/b.ts"])).toBe(true);
    expect(failureBelongsToTask(root, "test/a.test.ts", ["src/b.ts", "src/other.ts"])).toBe(false);
  });

  test("a restart while waiting for a quiet machine keeps waiting", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    commitMain(
      repo,
      "check.sh",
      [
        `echo run >> '${counter}'`,
        "echo 'test/widget.test.ts:'",
        "echo '(fail) widget > slow [30001ms]'",
        "exit 1",
      ].join("\n"),
    );
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    });
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    let load = 20;
    notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
    const firstClock = manualClock();
    const first = openRepo(full, firstClock);
    prepareTask(first.projects, "t1", "test/widget.test.ts");
    const running = first.projects.tasks.runChecks("t1");
    await waitScheduled(firstClock, first.store, "t1");
    expect(invokeCount(root)).toBe(2);
    first.projects.tasks.stopActive();
    const stopped = await running;
    expect(stopped).toMatchObject({ state: "working", step: "check" });
    expect(waitRecord(first.store, "t1")).toBe(true);
    first.store.close();

    const secondClock = manualClock();
    const second = openRepo(full, secondClock);
    try {
      expect(second.projects.tasks.get("t1")).toMatchObject({ state: "working", step: "check" });
      const again = second.projects.tasks.runChecks("t1");
      await waitScheduled(secondClock, second.store, "t1");
      expect(invokeCount(root)).toBe(2);
      expect(second.projects.tasks.get("t1")).toMatchObject({ state: "working", step: "check" });
      load = 2;
      secondClock.advance(LOAD_POLL_MS);
      const waited = await again;
      expect(waited.state).toBe("pending");
      expect(waited.reason).toStartWith("check failed 2 times:");
      expect(waited.fails).toBe(0);
      expect(waited.failures ?? 0).toBe(0);
      expect(invokeCount(root)).toBe(4);
      expect(waitRecord(second.store, "t1")).toBe(false);
    } finally {
      second.store.close();
    }
  });

  for (const action of ["reply", "close"] as const) {
    test(`a ${action} ends the wait for a quiet machine`, async () => {
      const root = await tempRoot();
      const repo = join(root, "project");
      mkdirSync(repo, { recursive: true });
      git(repo, ["init", "-q", "-b", "main"]);
      git(repo, ["config", "user.name", "test"]);
      git(repo, ["config", "user.email", "test@example.com"]);
      const counter = join(root, "invocations");
      commitMain(
        repo,
        "check.sh",
        [
          `echo run >> '${counter}'`,
          "echo 'test/widget.test.ts:'",
          "echo '(fail) widget > slow [30001ms]'",
          "exit 1",
        ].join("\n"),
      );
      git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
      mkdirSync(join(repo, ".git", "info"), { recursive: true });
      writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
      writeSettings(repo, {
        checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
        doneBy: "accept",
        check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
      });
      const clock = manualClock();
      const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
      const { store, projects } = openRepo(full, clock);
      try {
        notCodeTestHooks.load = () => ({ load1: 20, cores: 10 });
        prepareTask(projects, "t1", "test/widget.test.ts");
        const running = projects.tasks.runChecks("t1");
        await waitScheduled(clock, store, "t1");
        expect(invokeCount(root)).toBe(2);
        if (action === "reply") {
          const replied = projects.tasks.reply("t1", "change it");
          expect(replied).toMatchObject({ state: "working", step: "work" });
        } else {
          const closed = projects.tasks.close("t1");
          expect(closed.state).toBe("closed");
        }
        await running;
        expect(clock.pending).toBe(0);
        expect(waitRecord(store, "t1")).toBe(false);
        expect(invokeCount(root)).toBe(2);
        clock.advance(LOAD_POLL_MS);
        expect(invokeCount(root)).toBe(2);
      } finally {
        store.close();
      }
    });
  }

  test("waiting for a quiet machine holds no check place", async () => {
    const root = await tempRoot();
    const repo = join(root, "project");
    mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.name", "test"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    const counter = join(root, "invocations");
    commitMain(
      repo,
      "check.sh",
      [
        `echo run >> '${counter}'`,
        "echo 'test/widget.test.ts:'",
        "echo '(fail) widget > slow [30001ms]'",
        "exit 1",
      ].join("\n"),
    );
    git(repo, ["commit", "-q", "--allow-empty", "-m", "start"]);
    mkdirSync(join(repo, ".git", "info"), { recursive: true });
    writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
    writeSettings(repo, {
      checksQueue: "checks",
      queues: {
        default: { agents: ["fake"], places: 10 },
        checks: { places: 1 },
      },
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    });
    const clock = manualClock();
    const full = { root, repo, home: join(root, "home"), storePath: join(root, "store.sqlite") };
    const { store, projects } = openRepo(full, clock);
    try {
      notCodeTestHooks.load = () => ({ load1: 20, cores: 10 });
      prepareTask(projects, "a", "test/widget.test.ts");
      const runningA = projects.tasks.runChecks("a");
      await waitScheduled(clock, store, "a");
      expect(invokeCount(root)).toBe(2);

      prepareTask(projects, "b", "other.txt", ["true"]);
      const checkedB = await projects.tasks.runChecks("b");
      expect(checkedB.state).toBe("pending");
      expect(checkedB.reason).toBe("waiting for you to accept the task");

      projects.tasks.close("a");
      await runningA;
    } finally {
      store.close();
    }
  });

  test("waiting for a quiet machine holds no queue place, and the second run takes one again", async () => {
    const repo = await makeRepo({
      queues: { default: { agents: ["fake"], places: 1 } },
      checks: [failConfig("sh check.sh", "sh check.sh --alone {pattern}")],
      doneBy: "accept",
      check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    });
    const counter = join(repo.root, "invocations");
    commitMain(repo.repo, "check.sh", [
      `echo run >> '${counter}'`,
      "echo 'test/widget.test.ts:'",
      "echo '(fail) widget > slow [30001ms]'",
      "exit 1",
    ].join("\n"));
    const clock = manualClock();
    const { store, projects } = openRepo(repo, clock);
    try {
      let load = 20;
      notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
      prepareTask(projects, "a", "test/widget.test.ts");
      const runningA = projects.tasks.runChecks("a");
      await waitScheduled(clock, store, "a");
      expect(projects.tasks.queuePlacesUsed("default")).toBe(0);

      projects.openTask({ id: "b", owner: { type: "project", id: "p" }, opener: { type: "chat", id: "c" }, message: "do b" });
      expect(projects.tasks.start("b").state).toBe("working");

      load = 3;
      const said = Promise.withResolvers<string>();
      const unwatch = store.watch(() => {
        const reason = projects.tasks.get("a")?.reason;
        if (reason !== undefined) said.resolve(reason);
      });
      clock.advance(LOAD_POLL_MS);
      expect(await said.promise).toBe('queue "default" is full');
      unwatch();
      expect(invokeCount(repo.root)).toBe(2);

      projects.tasks.close("b");
      projects.tasks.startQueued();
      expect(projects.tasks.queuePlacesUsed("default")).toBe(1);
      const waited = await runningA;
      expect(waited.state).toBe("pending");
      expect(waited.reason).toStartWith("check failed 2 times:");
    } finally {
      store.close();
    }
  });
});
