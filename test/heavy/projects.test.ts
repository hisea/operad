import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  TaskStateError,
  mergeInProgress,
  openProjects,
  openStore,
  prepareNothingAnswer,
  runCheckCommands,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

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

async function makeRepo(): Promise<{ readonly root: string; readonly repo: string }> {
  const root = await tempRoot();
  const repo = join(root, "project");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "README.md"), "# test\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-qm", "start"]);
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  writeFileSync(
    join(repo, ".git", "info", "exclude"),
    ".operad/\n.operad-worktrees/\n",
  );
  return { root, repo };
}

function commitMain(repo: string, file: string, text: string, message = "main moves"): void {
  const full = join(repo, file);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  git(repo, ["add", file]);
  git(repo, ["commit", "-qm", message]);
}

function commitIn(worktree: string, file: string, text: string, message = "task work"): string {
  const full = join(worktree, file);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, text);
  git(worktree, ["add", file]);
  git(worktree, ["commit", "-qm", message]);
  return git(worktree, ["rev-parse", "HEAD"]);
}

function writeSettings(repo: string, value: Record<string, unknown>): void {
  mkdirSync(join(repo, ".operad"), { recursive: true });
  writeFileSync(
    join(repo, ".operad", "project.json"),
    `${JSON.stringify({ remote: null, ...value }, null, 2)}\n`,
  );
}

function openProject(root: string, repo: string) {
  const store = openStore({ path: join(root, "store.sqlite") });
  const projects = openProjects({ store, projectPath: repo });
  return { store, projects };
}

function openTask(
  projects: ReturnType<typeof openProject>["projects"],
  id: string,
  checks?: readonly string[],
) {
  return projects.openTask({
    id,
    owner: { type: "project", id: projects.projectPath },
    opener: { type: "chat", id: "chat-1" },
    message: `do ${id}`,
    rules: checks === undefined ? {} : { checks },
  });
}

async function prepareTaskForMerge(
  projects: ReturnType<typeof openProject>["projects"],
  id: string,
  file: string,
  text = "line\n",
): Promise<string> {
  openTask(projects, id);
  projects.tasks.start(id);
  const ensured = projects.ensureWorktree(id);
  if (ensured.kind !== "ready") throw new Error(`worktree failed: ${ensured.message}`);
  const commit = commitIn(ensured.path, file, text);
  projects.tasks.finishWork(id);
  const checked = await projects.runChecks(id);
  if (checked.state === "working" && checked.step !== "merge") {
    throw new Error(`checks failed: ${checked.lastFailure ?? "unknown"}`);
  }
  return commit;
}

describe("project worktrees", () => {
  test("creates a worktree from main, reuses it and merges main into it", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, { checks: ["true"] });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const first = projects.ensureWorktree("t1");
      expect(first.kind).toBe("ready");
      if (first.kind !== "ready") return;
      expect(git(first.path, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("work/t1");
      commitIn(first.path, "task.txt", "task\n");
      commitMain(repo, "main.txt", "main\n");
      const second = projects.ensureWorktree("t1");
      expect(second.kind).toBe("ready");
      expect(readFileSync(join(first.path, "main.txt"), "utf8")).toBe("main\n");
      expect(readFileSync(join(first.path, "task.txt"), "utf8")).toBe("task\n");

      commitIn(first.path, "README.md", "# task\n");
      commitMain(repo, "README.md", "# main\n");
      const third = projects.ensureWorktree("t1");
      expect(third.kind).toBe("conflict");
      if (third.kind !== "conflict") return;
      expect(third.files).toContain("README.md");
      expect(mergeInProgress(first.path)).toBe(true);
    } finally {
      store.close();
    }
  });
});

describe("project prepare", () => {
  test("prepare runs in the worktree before work", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["pwd > prepared.txt"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const ready = await projects.prepare("t1");
      expect(ready.step).toBe("work");
      const path = projects.worktreePath("t1");
      expect(readFileSync(join(path, "prepared.txt"), "utf8").trim().endsWith("/t1")).toBe(true);
    } finally {
      store.close();
    }
  });

  test("a prepare command may answer that there is nothing to do and the task ends without work", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo 'no new mail'; exit 10"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "empty");
      const ended = await projects.prepare("empty");
      expect(ended.state).toBe("done");
      expect(ended.head).toBe(0);
      expect(ended.result).toBe("no new mail");
      expect(ended.step).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("a prepare marker on exit 0 also means nothing to do", async () => {
    expect(prepareNothingAnswer("answer line\nNOTHING_TO_DO\n", 0)).toEqual({
      nothing: true,
      answer: "answer line",
    });
    expect(prepareNothingAnswer("NOTHING_TO_DO: no new mail\n", 0)).toEqual({
      nothing: true,
      answer: "no new mail",
    });
    expect(prepareNothingAnswer("done\n", 0)).toEqual({ nothing: false });
  });

  test("a failing prepare leaves the task pending with the reason", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo boom >&2; exit 2"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "bad");
      const failed = await projects.prepare("bad");
      expect(failed.state).toBe("pending");
      expect(failed.reason).toContain("prepare failed");
      const log = readFileSync(join(repo, ".operad", "logs", "task-bad-prepare-r1.log"), "utf8");
      expect(log).toContain("boom");
    } finally {
      store.close();
    }
  });
});

describe("project checks", () => {
  test("a failed test that passes alone makes the check pass and is recorded as flaky", async () => {
    const { root, repo } = await makeRepo();
    commitMain(
      repo,
      "check.sh",
      [
        "if [ \"$1\" = \"--alone\" ]; then exit 0; fi",
        "echo 'check.sh:'",
        "echo '(fail) widget > shape [1ms]'",
        "exit 1",
      ].join("\n"),
    );
    writeSettings(repo, {
      checks: [
        {
          run: "sh check.sh",
          failed: {
            match: "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$",
            rerun: "sh check.sh --alone {pattern}",
          },
        },
      ],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 1 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      const task = openTask(projects, "t1", ["sh check.sh"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "code.txt", "x\n");
      projects.tasks.finishWork("t1");
      const checked = await projects.runChecks("t1");
      expect(task.rules.checks).toEqual(["sh check.sh"]);
      expect(checked.step).toBe("merge");
      expect(projects.rerunCounts()).toEqual([{ name: "widget > shape", count: 1 }]);
      const flaky = projects.flakyTests();
      expect(flaky).toHaveLength(1);
      expect(flaky[0]?.name).toBe("widget > shape");
      expect(flaky[0]?.occurrences[0]?.excerpt).toContain("(fail) widget > shape");
      expect(["check.sh", undefined]).toContain(flaky[0]?.occurrences[0]?.file);
    } finally {
      store.close();
    }
  });

  test("a failed test that fails again alone fails the check", async () => {
    const { root, repo } = await makeRepo();
    commitMain(
      repo,
      "fail.sh",
      ["echo 'check.sh:'", "echo '(fail) widget > shape [1ms]'", "exit 1"].join("\n"),
    );
    writeSettings(repo, {
      checks: [
        {
          run: "sh fail.sh",
          failed: {
            match: "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$",
            rerun: "sh fail.sh --alone {pattern}",
          },
        },
      ],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["sh fail.sh"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "code.txt", "x\n");
      projects.tasks.finishWork("t1");
      const failed = await projects.runChecks("t1");
      expect(failed.state).toBe("working");
      expect(failed.step).toBe("work");
      expect(failed.lastFailure).toContain("widget > shape");
    } finally {
      store.close();
    }
  });

  test("a long check log is capped with a line saying how much was cut", async () => {
    const root = await tempRoot();
    const result = await runCheckCommands({
      cwd: root,
      commands: ["printf 'a%.0s' $(seq 1 1000); printf 'z%.0s' $(seq 1 1000)"],
      logDirectory: join(root, "logs"),
      logName: "big",
      timeoutSecs: 30,
      logCap: { headBytes: 100, tailBytes: 200 },
    });
    expect(result.passed).toBe(true);
    const log = readFileSync(result.log, "utf8");
    expect(log).toContain("bytes were cut from this log");
    expect(log).toContain("aaa");
    expect(log).toContain("zzz");
  });
});

describe("project merge", () => {
  test("a merge writes main only after the task check passed, and a conflict sends the task back to work", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["true"], batch: 1 },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "good", "good.txt");
      const merged = await projects.runMerge("good");
      expect(merged.state).toBe("done");
      expect(merged.merged).toBe(1);
      expect(readFileSync(join(repo, "good.txt"), "utf8")).toBe("line\n");

      // A task whose branch changed after its check merges the checked commit,
      // not the later commit.
      openTask(projects, "checked");
      projects.tasks.start("checked");
      const checkedWt = projects.ensureWorktree("checked");
      if (checkedWt.kind !== "ready") throw new Error(checkedWt.message);
      commitIn(checkedWt.path, "checked.txt", "checked\n");
      projects.tasks.finishWork("checked");
      await projects.runChecks("checked");
      commitIn(checkedWt.path, "after.txt", "after\n");
      const checkedDone = await projects.runMerge("checked");
      expect(checkedDone.state).toBe("done");
      expect(readFileSync(join(repo, "checked.txt"), "utf8")).toBe("checked\n");
      expect(existsSync(join(repo, "after.txt"))).toBe(false);

      // A conflict sends the task back to work with the conflict as a message.
      openTask(projects, "conflict");
      projects.tasks.start("conflict");
      const conflictWt = projects.ensureWorktree("conflict");
      if (conflictWt.kind !== "ready") throw new Error(conflictWt.message);
      commitIn(conflictWt.path, "README.md", "# task\n");
      projects.tasks.finishWork("conflict");
      await projects.runChecks("conflict");
      commitMain(repo, "README.md", "# main\n");
      const conflicted = await projects.runMerge("conflict");
      expect(conflicted.state).toBe("working");
      expect(conflicted.step).toBe("work");
      expect(conflicted.messages.at(-1)?.text).toContain("conflicts with the latest main");
      expect(conflicted.messages.at(-1)?.text).toContain("README.md");
      expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("# main\n");
    } finally {
      store.close();
    }
  });

  test("a failing merged-branch check leaves main alone and sends the task back to work", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["test ! -f bad.txt"], batch: 1 },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "bad", "bad.txt");
      const before = git(repo, ["rev-parse", "HEAD"]);
      const result = await projects.runMerge("bad");
      expect(result.state).toBe("working");
      expect(result.step).toBe("work");
      expect(result.messages.at(-1)?.text).toContain("check of the merged branch failed");
      expect(result.messages.at(-1)?.text).toContain("Log:");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
      expect(existsSync(join(repo, "bad.txt"))).toBe(false);
    } finally {
      store.close();
    }
  });

  test("a merge is refused before the task's checks passed", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["test -f ok.txt"],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["test -f ok.txt"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "other.txt", "x\n");
      projects.tasks.finishWork("t1");
      const failed = await projects.runChecks("t1");
      expect(failed.state).toBe("working");
      expect(failed.step).toBe("work");
      await expect(projects.runMerge("t1")).rejects.toBeInstanceOf(TaskStateError);
    } finally {
      store.close();
    }
  });

  test("a batch check passing once merges the tasks together", async () => {
    const { root, repo } = await makeRepo();
    const marker = join(root, "batch-runs");
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: {
        commands: [`echo run >> '${marker}'`],
        batch: 2,
      },
      queues: { default: { places: 2 } },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "a", "a.txt");
      await prepareTaskForMerge(projects, "b", "b.txt");
      const [first, second] = await Promise.all([
        projects.runMerge("a"),
        projects.runMerge("b"),
      ]);
      expect(first.state).toBe("done");
      expect(second.state).toBe("done");
      expect(readFileSync(marker, "utf8").trim().split("\n")).toHaveLength(1);
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("line\n");
      expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("line\n");
    } finally {
      store.close();
    }
  });

  test("a batch check failure checks each task alone and only a task that fails alone goes back to work", async () => {
    const { root, repo } = await makeRepo();
    const marker = join(root, "batch-runs");
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: {
        commands: [`echo run >> '${marker}'; test ! -f b.txt`],
        batch: 2,
      },
      queues: { default: { places: 2 } },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "a", "a.txt");
      await prepareTaskForMerge(projects, "b", "b.txt");
      const [first, second] = await Promise.all([
        projects.runMerge("a"),
        projects.runMerge("b"),
      ]);
      const byId = new Map([
        [first.id, first],
        [second.id, second],
      ]);
      expect(byId.get("a")?.state).toBe("done");
      expect(byId.get("b")?.state).toBe("working");
      expect(byId.get("b")?.step).toBe("work");
      expect(byId.get("b")?.messages.at(-1)?.text).toContain(
        "check of the merged branch failed",
      );
      expect(readFileSync(marker, "utf8").trim().split("\n")).toHaveLength(3);
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("line\n");
      expect(existsSync(join(repo, "b.txt"))).toBe(false);
    } finally {
      store.close();
    }
  });
});
