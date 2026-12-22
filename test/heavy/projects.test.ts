import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  LOG_HEAD_BYTES,
  LOG_TAIL_BYTES,
  TaskStateError,
  defaultBrief,
  gateWorktreePath,
  holdFolder,
  mergeInProgress,
  openProjects,
  openStore,
  prepareNothingAnswer,
  readCheckRecord,
  recreateGateWorktree,
  runCheckCommands,
  runPrepareCommands,
  runProjectChecks,
  saveCheckRecord,
} from "../../src/index.ts";
import { cleanupTempRoots, tempRoot, waitForFile } from "../support.ts";
import { hookTaskSaves } from "../fixtures/runner-world.ts";
import { holdLine, waitLine } from "../fixtures/wait-line.ts";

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

function openProject(root: string, repo: string, home = join(root, "home")) {
  const store = openStore({ path: join(root, "store.sqlite") });
  hookTaskSaves(store);
  const projects = openProjects({
    store,
    projectPath: repo,
    home,
  });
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
      const log = readFileSync(
        join(root, "home", "logs", "project", "task-bad-prepare-r1.log"),
        "utf8",
      );
      expect(log).toContain("boom");
    } finally {
      store.close();
    }
  });
});

describe("work a cut-off round left, when the next preparation merges a newer main", () => {
  const TEXT = Array.from({ length: 9 }, (_, line) => `line ${line}\n`).join("");
  const PLAN = {
    kinds: { plan: { queue: "q", brief: "plan.md", changes: false, then: "code" }, code: { queue: "q", brief: "code.md" } },
    defaultKind: "plan",
    defaultQueue: "q",
    queues: { q: { agents: ["claude"], places: 1 } },
  };

  /** A task whose agent was stopped with `leave` in its tree, while main changed `a.txt`, sent back to its queue by a reply. */
  async function cutOff(leave: (tree: string, repo: string) => void, settings: Record<string, unknown> = {}) {
    const { root, repo } = await makeRepo();
    commitMain(repo, "a.txt", TEXT);
    writeSettings(repo, { prepare: ["true"], checks: ["true"], ...settings });
    mkdirSync(join(repo, ".operad", "brief"), { recursive: true });
    for (const name of ["plan.md", "code.md"]) writeFileSync(join(repo, ".operad", "brief", name), "Brief.");
    const opened = openProject(root, repo);
    const { projects } = opened;
    openTask(projects, "t1");
    projects.tasks.start("t1", { prepare: true });
    await projects.prepare("t1");
    const tree = projects.worktreePath("t1");
    leave(tree, repo);
    commitMain(repo, "a.txt", TEXT.replace("line 0", "main 0"));
    projects.tasks.stepFailed("t1", "the agent stopped (limit)");
    projects.tasks.reply("t1", "Go on.");
    projects.tasks.start("t1", { prepare: true });
    return { ...opened, repo, tree, prepare: () => projects.runPrepare("t1") };
  }

  const subject = (tree: string, ref: string): string => git(tree, ["log", "-1", "--format=%s", ref]);
  const leaves = (tree: string): void => {
    writeFileSync(join(tree, "a.txt"), TEXT.replace("line 8", "task 8"));
    writeFileSync(join(tree, "new [1].txt"), "new\n");
    writeFileSync(join(tree, "skipped.tmp"), "ignored\n");
  };

  for (const [branch, before] of [
    ["with no commit of its own", (): void => undefined],
    ["with a commit", (tree: string): void => void commitIn(tree, "own.txt", "own\n")],
  ] as const) {
    test(`is committed, new files too, and the task goes on: a branch ${branch}`, async () => {
      const w = await cutOff((tree, repo) => {
        writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n*.tmp\n");
        before(tree);
        leaves(tree);
      });
      try {
        const { task, kind } = await w.prepare();
        expect({ kind, step: task.step }).toEqual({ kind: "ready", step: "work" });
        const merged = readFileSync(join(w.tree, "a.txt"), "utf8");
        expect([merged.includes("main 0"), merged.includes("task 8")]).toEqual([true, true]);
        expect(git(w.tree, ["ls-files"]).split("\n")).toContain("new [1].txt");
        expect(git(w.tree, ["ls-files"])).not.toContain("skipped.tmp");
        expect(readFileSync(join(w.tree, "skipped.tmp"), "utf8")).toBe("ignored\n");
        expect(git(w.tree, ["status", "--porcelain"])).toBe("");
        expect(subject(w.tree, "HEAD^1")).toBe("Unfinished work of t1 (t1)");
        const commit = git(w.tree, ["rev-parse", "HEAD^1"]).slice(0, 12);
        expect(task.messages.at(-1)).toMatchObject({
          text: `Your unfinished changes were committed as ${commit}.`,
          sender: { type: "server" },
        });
      } finally {
        w.store.close();
      }
    });
  }

  test("leaves main out of this preparation when git refuses the commit, and nothing is lost", async () => {
    const w = await cutOff((tree, repo) => {
      const hooks = join(repo, "..", "hooks");
      mkdirSync(hooks);
      writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      leaves(tree);
      rmSync(join(tree, "skipped.tmp"));
    });
    try {
      git(w.repo, ["config", "core.hooksPath", join(w.repo, "..", "hooks")]);
      const { task, kind } = await w.prepare();
      expect({ kind, step: task.step }).toEqual({ kind: "ready", step: "work" });
      expect(task.messages.at(-1)?.text).toBe("Go on.");
      expect(readFileSync(join(w.tree, "a.txt"), "utf8")).toContain("task 8");
      expect(readFileSync(join(w.tree, "new [1].txt"), "utf8")).toBe("new\n");
    } finally {
      w.store.close();
    }
  });

  for (const [state, text, kind] of [
    ["a conflict that is not settled goes to the agent as it is", undefined, "conflict"],
    ["a conflict settled in the file is committed", "both\n", "ready"],
  ] as const) {
    test(`a merge in progress: ${state}`, async () => {
      const w = await cutOff((tree, repo) => {
        commitIn(tree, "b.txt", "ours\n");
        commitMain(repo, "b.txt", "theirs\n");
        expect(() => git(tree, ["merge", "--no-ff", "--no-edit", "main"])).toThrow();
        if (text !== undefined) writeFileSync(join(tree, "b.txt"), text);
      });
      try {
        const left = readFileSync(join(w.tree, "b.txt"), "utf8");
        const outcome = await w.prepare();
        expect({ kind: outcome.kind, step: outcome.task.step }).toEqual({ kind, step: "work" });
        expect(readFileSync(join(w.tree, "b.txt"), "utf8")).toBe(left);
        expect(mergeInProgress(w.tree)).toBe(kind === "conflict");
      } finally {
        w.store.close();
      }
    });
  }

  test("is not what a failed preparation made before any agent ran", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, { prepare: ["echo made > made.txt; test -f ../../ready"], checks: ["true"] });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      expect((await projects.prepare("t1")).state).toBe("pending");
      writeFileSync(join(repo, "ready"), "");
      projects.tasks.reply("t1", "Go on.");
      const ready = await projects.prepare("t1");
      expect(ready.step).toBe("work");
      expect(ready.messages.at(-1)?.text).toBe("Go on.");
      expect(git(projects.worktreePath("t1"), ["status", "--porcelain"])).toBe("?? made.txt");
    } finally {
      store.close();
    }
  });

  test("is not committed for a link that may not write", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, { prepare: ["true"], checks: ["true"], ...PLAN });
    mkdirSync(join(repo, ".operad", "brief"), { recursive: true });
    for (const name of ["plan.md", "code.md"]) writeFileSync(join(repo, ".operad", "brief", name), "Brief.");
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      writeFileSync(join(ensured.path, "stray.txt"), "stray\n");
      commitMain(repo, "moved.txt", "main moved\n");
      projects.tasks.start("t1", { prepare: true });
      await projects.prepare("t1");
      expect(git(ensured.path, ["status", "--porcelain"])).toBe("?? stray.txt");
      projects.tasks.restartPrepare("t1");
      await projects.prepare("t1");
      expect(git(ensured.path, ["status", "--porcelain"])).toBe("?? stray.txt");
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
      ["echo 'test/widget.test.ts:'", "echo '(fail) widget > shape [1ms]'", "exit 1"].join("\n"),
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
      commitIn(ensured.path, "test/widget.test.ts", "changed\n");
      projects.tasks.finishWork("t1");
      const failed = await projects.runChecks("t1");
      expect(failed.state).toBe("working");
      expect(failed.step).toBe("work");
      expect(failed.lastFailure).toContain("widget > shape");
    } finally {
      store.close();
    }
  });

  test("a task's prepare, check and merge logs are written under the home, none under the project", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo prepare-log-body"],
      checks: ["echo check-log-body"],
      mergedCheck: { commands: ["echo merge-log-body"], batch: 1 },
      doneBy: "checks",
    });
    const home = join(root, "home");
    const { store, projects } = openProject(root, repo, home);
    try {
      openTask(projects, "t1");
      const prepared = await projects.prepare("t1");
      expect(prepared.step).toBe("work");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "code.txt", "x\n");
      projects.tasks.finishWork("t1");
      const checked = await projects.runChecks("t1");
      expect(checked.step).toBe("merge");
      const merged = await projects.runMerge("t1");
      expect(merged.state).toBe("done");

      const logs = join(home, "logs", "project");
      expect(readFileSync(join(logs, "task-t1-prepare-r1.log"), "utf8")).toContain(
        "prepare-log-body",
      );
      expect(readFileSync(join(logs, "task-t1-r1-check-prepare.log"), "utf8")).toContain(
        "prepare-log-body",
      );
      expect(readFileSync(join(logs, "task-t1-r1-check.log"), "utf8")).toContain(
        "check-log-body",
      );
      expect(readFileSync(join(logs, "merge-t1-r1-prepare.log"), "utf8")).toContain(
        "prepare-log-body",
      );
      expect(readFileSync(join(logs, "merge-t1-r1.log"), "utf8")).toContain(
        "merge-log-body",
      );
      expect(existsSync(join(repo, ".operad", "logs"))).toBe(false);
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
      expect(conflicted.state).toBe("queued");
      expect(conflicted.step).toBeUndefined();
      expect(conflicted.reason).toBe('waiting for a place in queue "default"');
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
      expect(result.state).toBe("queued");
      expect(result.step).toBeUndefined();
      expect(result.reason).toBe('waiting for a place in queue "default"');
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
      queues: { default: { agents: ["fake"], places: 2 } },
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
      // The log both share names both, so it goes only when both have.
      expect(store.list("merge-batch-log").objects.map((note) => [note.id, note.data["tasks"]])).toEqual([
        ["merge-batch-2-a", ["a", "b"]],
      ]);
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
      queues: { default: { agents: ["fake"], places: 2 } },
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
      expect(byId.get("b")?.state).toBe("queued");
      expect(byId.get("b")?.step).toBeUndefined();
      expect(byId.get("b")?.reason).toBe('waiting for a place in queue "default"');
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

  test("a reply during the gate's removal sees a merged task and opens a follow-up", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    const moved = join(root, "main-moved");
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(
      join(repo, ".git", "hooks", "post-merge"),
      `#!/bin/sh\nif [ "$(git symbolic-ref --quiet --short HEAD)" = "main" ]; then printf 'moved\\n' > '${moved}'; fi\n`,
      { mode: 0o755 },
    );
    const { store, projects } = openProject(root, repo, home);
    try {
      const gate = gateWorktreePath(repo, projects.settings(), "merge-queue");
      const hold = holdFolder({ home, folder: gate, pid: process.pid });
      const taskCommit = await prepareTaskForMerge(projects, "t1", "feature.txt");
      const before = git(repo, ["rev-list", "--count", "main"]);
      const running = projects.runMerge("t1");
      await waitForFile(moved);
      const replied = projects.tasks.reply("t1", "one more thing");
      expect(replied.id).not.toBe("t1");
      expect(replied.rules.after).toEqual(["t1"]);
      expect(replied.messages[0]?.text).toBe("one more thing");

      const merged = await running;
      expect(merged.state).toBe("done");
      expect(merged.merged).toBe(merged.head);
      expect(readFileSync(join(repo, "feature.txt"), "utf8")).toBe("line\n");
      expect(() => git(repo, ["merge-base", "--is-ancestor", taskCommit, "main"])).not.toThrow();
      const mergedCount = String(Number(before) + 2);
      expect(git(repo, ["rev-list", "--count", "main"])).toBe(mergedCount);
      expect(projects.tasks.get(replied.id)?.state).toBe("queued");
      await expect(projects.runMerge("t1")).rejects.toBeInstanceOf(TaskStateError);
      expect(git(repo, ["rev-list", "--count", "main"])).toBe(mergedCount);
      hold.drop();
    } finally {
      store.close();
    }
  });
});

describe("projects rework fixes", () => {
  test("checks run on the branch commit in a fresh gate, not on uncommitted worktree files", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["test -f needed.txt"],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["test -f needed.txt"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      // The agent leaves the needed file uncommitted in the live worktree.
      writeFileSync(join(ensured.path, "needed.txt"), "uncommitted\n");
      projects.tasks.finishWork("t1");
      const failed = await projects.runChecks("t1");
      expect(failed.state).toBe("working");
      expect(failed.step).toBe("work");
      expect(failed.lastFailure).toContain("exited");
    } finally {
      store.close();
    }
  });

  test("a task whose checked commit is already in main finishes as merged", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      const commit = await prepareTaskForMerge(projects, "t1", "work.txt");
      git(repo, ["merge", "--ff-only", commit]);
      const result = await projects.runMerge("t1");
      expect(result.state).toBe("done");
      expect(result.merged).toBe(1);
      expect(readFileSync(join(repo, "work.txt"), "utf8")).toBe("line\n");
    } finally {
      store.close();
    }
  });

  test("a branch with no commit of its own changes nothing and is done without a merge", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      const before = git(repo, ["rev-parse", "HEAD"]);
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      projects.tasks.finishWork("t1");
      const result = await projects.runChecks("t1");
      expect(result.state).toBe("done");
      expect(result.changed).toBe(false);
      expect(result.merged).toBe(-1);
      expect(result.result).toBe(`do t1\n\n---\n\n${defaultBrief("work")}`);
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
    } finally {
      store.close();
    }
  });

  test("fast-forwarding to a newer main with no own commit changes nothing, not merged", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitMain(repo, "moved.txt", "main moved\n");
      git(ensured.path, ["merge", "--ff-only", "main"]);
      projects.tasks.finishWork("t1");
      const result = await projects.runChecks("t1");
      expect(result.state).toBe("done");
      expect(result.changed).toBe(false);
      expect(result.merged).toBe(-1);
      expect(result.result).toBe(`do t1\n\n---\n\n${defaultBrief("work")}`);
    } finally {
      store.close();
    }
  });

  test("main moving without a branch commit is not labelled as no work when the tree differs", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitMain(repo, "moved.txt", "main moved\n");
      projects.tasks.finishWork("t1");
      const checked = await projects.runChecks("t1");
      expect(checked.step).toBe("merge");
      expect(checked.changed).not.toBe(false);
      const merged = await projects.runMerge("t1");
      expect(merged.state).toBe("done");
      expect(merged.merged).toBe(1);
    } finally {
      store.close();
    }
  });

  test("commits merged by hand then a retry finish as merged", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["false"], batch: 1 },
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      const commit = await prepareTaskForMerge(projects, "t1", "work.txt");
      git(repo, ["merge", "--no-ff", "-m", "merged by hand", commit]);
      const result = await projects.runMerge("t1");
      expect(result.state).toBe("done");
      expect(result.merged).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a crash after writing main then a retry finishes as merged", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      const commit = await prepareTaskForMerge(projects, "t1", "work.txt");
      git(repo, [
        "merge",
        "--no-ff",
        "-m",
        `Merge work/t1 (${commit.slice(0, 7)})`,
        commit,
      ]);
      const result = await projects.runMerge("t1");
      expect(result.state).toBe("done");
      expect(result.merged).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a later round after the commits reached main with nothing new changes nothing", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      const commit = commitIn(ensured.path, "work.txt", "round one\n");
      projects.tasks.finishWork("t1");
      const first = await projects.runChecks("t1");
      expect(first.step).toBe("merge");
      const replied = projects.tasks.reply("t1", "second round");
      expect(replied.state).toBe("queued");
      expect(replied.reason).toBe('waiting for a place in queue "default"');
      git(repo, ["merge", "--ff-only", commit]);
      projects.tasks.start("t1");
      projects.tasks.finishWork("t1");
      const result = await projects.runChecks("t1");
      expect(result.state).toBe("done");
      expect(result.changed).toBe(false);
      expect(result.merged).toBe(-1);
      expect(result.result).toBe("second round");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(commit);
    } finally {
      store.close();
    }
  });

  test("a superseded check run does not remove the newer run's gate", async () => {
    const { root, repo } = await makeRepo();
    const once = join(root, "once");
    const started = join(root, "started");
    const started2 = join(root, "started2");
    const release2 = join(root, "release2");
    const command = [
      `if [ ! -f '${once}' ]; then`,
      `  touch '${once}'`,
      `  echo started > '${started}'`,
      `  ${holdLine(root)}`,
      "fi",
      `echo started2 > '${started2}'`,
      waitLine(release2),
      "test -f gate-marker",
    ].join("\n");
    writeSettings(repo, {
      prepare: ["echo ok > gate-marker"],
      checks: [command],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", [command]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "code.txt", "x\n");
      projects.tasks.finishWork("t1");
      const first = projects.runChecks("t1");
      await waitForFile(started);
      const second = projects.runChecks("t1");
      await waitForFile(started2);
      await first;
      writeFileSync(release2, "go\n");
      const checked = await second;
      expect(checked.step).toBe("merge");
      expect(existsSync(gateWorktreePath(repo, projects.settings(), "task-t1"))).toBe(false);
      const merged = await projects.runMerge("t1");
      expect(merged.state).toBe("done");
    } finally {
      store.close();
    }
  });

  test("uncommitted changes in the task worktree are refused when its tree matches main", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      const before = git(repo, ["rev-parse", "HEAD"]);
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      writeFileSync(join(ensured.path, "needed.txt"), "uncommitted\n");
      projects.tasks.finishWork("t1");
      await projects.runChecks("t1");
      const result = await projects.runMerge("t1");
      expect(result.state).toBe("queued");
      expect(result.step).toBeUndefined();
      expect(result.reason).toBe('waiting for a place in queue "default"');
      expect(result.messages.at(-1)?.text).toContain("uncommitted changes");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
      expect(existsSync(join(repo, "needed.txt"))).toBe(false);
    } finally {
      store.close();
    }
  });

  test("a commit with no tree change is still merged rather than treated as no work", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      git(ensured.path, ["commit", "--allow-empty", "-qm", "empty"]);
      projects.tasks.finishWork("t1");
      await projects.runChecks("t1");
      const result = await projects.runMerge("t1");
      expect(result.state).toBe("done");
      expect(result.merged).toBe(1);
    } finally {
      store.close();
    }
  });

  test("preparing a task with no own commits after main moved fast-forwards instead of adding a merge commit", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["true"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitMain(repo, "moved.txt", "main moved\n");
      projects.tasks.start("t1", { prepare: true });
      const prepared = await projects.prepare("t1");
      expect(prepared.step).toBe("work");
      expect(git(ensured.path, ["rev-parse", "HEAD"])).toBe(
        git(repo, ["rev-parse", "HEAD"]),
      );
      expect(git(ensured.path, ["rev-list", "--merges", "--count", "HEAD"])) .toBe("0");
    } finally {
      store.close();
    }
  });

  test("task check gates live under .gates, run every prepare command, and are removed after pass or fail", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo NOTHING_TO_DO", "echo ok > gate-marker"],
      checks: ["test -f gate-marker"],
      mergedCheck: { commands: ["test -f gate-marker"], batch: 1 },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["test -f gate-marker"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "code.txt", "x\n");
      const checkGate = gateWorktreePath(repo, projects.settings(), "task-t1");
      mkdirSync(join(checkGate, "run-stale"), { recursive: true });
      writeFileSync(join(checkGate, "run-stale", "stale.txt"), "stale\n");
      projects.tasks.finishWork("t1");
      const checked = await projects.runChecks("t1");
      expect(checked.step).toBe("merge");
      expect(checkGate).toContain(join(".operad-worktrees", ".gates"));
      expect(existsSync(checkGate)).toBe(false);
      const merged = await projects.runMerge("t1");
      expect(merged.state).toBe("done");
      expect(existsSync(gateWorktreePath(repo, projects.settings(), "merge-queue"))).toBe(false);
    } finally {
      store.close();
    }
  });

  test("a failing check removes its gate too", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["false"],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["false"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "code.txt", "x\n");
      projects.tasks.finishWork("t1");
      const failed = await projects.runChecks("t1");
      expect(failed.step).toBe("work");
      expect(existsSync(gateWorktreePath(repo, projects.settings(), "task-t1"))).toBe(false);
    } finally {
      store.close();
    }
  });

  test("clearCheckGates removes only its run folders and never the parent recursively", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "x.txt", "x\n");
      const parentGate = gateWorktreePath(repo, projects.settings(), "task-t1");
      mkdirSync(join(parentGate, "run-stale"), { recursive: true });
      writeFileSync(join(parentGate, "run-stale", "stale.txt"), "stale\n");
      writeFileSync(join(parentGate, "keep.txt"), "keep\n");
      projects.tasks.finishWork("t1");
      const checked = await projects.runChecks("t1");
      expect(checked.step).toBe("merge");
      expect(existsSync(join(parentGate, "run-stale"))).toBe(false);
      expect(existsSync(join(parentGate, "keep.txt"))).toBe(true);
      expect(existsSync(parentGate)).toBe(true);
    } finally {
      store.close();
    }
  });

  test("the task's own checks run on the merged result too", async () => {
    const { root, repo } = await makeRepo();
    commitMain(repo, "config.txt", "ok\n", "base config");
    writeSettings(repo, {
      checks: ['test "$(cat config.txt)" = "ok"'],
      mergedCheck: { commands: [], batch: 1 },
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "t1", "other.txt");
      commitMain(repo, "config.txt", "broken\n", "main breaks the check");
      const before = git(repo, ["rev-parse", "HEAD"]);
      const result = await projects.runMerge("t1");
      expect(result.state).toBe("queued");
      expect(result.step).toBeUndefined();
      expect(result.reason).toBe('waiting for a place in queue "default"');
      expect(result.messages.at(-1)?.text).toContain("check of the merged branch failed");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
    } finally {
      store.close();
    }
  });

  test("an exception while building a batch rejects every task instead of hanging", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["true"], batch: 2 },
      queues: { default: { agents: ["fake"], places: 2 } },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "a", "a.txt");
      await prepareTaskForMerge(projects, "b", "b.txt");
      const logs = join(root, "home", "logs", "project");
      rmSync(logs, { recursive: true, force: true });
      writeFileSync(logs, "not a directory\n");
      const settled = await Promise.allSettled([
        projects.runMerge("a"),
        projects.runMerge("b"),
      ]);
      expect(settled.every((item) => item.status === "rejected")).toBe(true);
      expect(projects.tasks.get("a")?.step).toBe("merge");
      expect(projects.tasks.get("b")?.step).toBe("merge");
    } finally {
      store.close();
    }
  });

  test("a batch with many long default task ids does not fail on a too-long log name", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["true"], batch: 6 },
      queues: { default: { agents: ["fake"], places: 6 } },
      doneBy: "checks",
    });
    const store = openStore({ path: join(root, "store.sqlite") });
    hookTaskSaves(store);
    const agent = { sessions: 10, wallTimeSecs: 100, stallSecs: 10 };
    const projects = openProjects({
      store,
      projectPath: repo,
      home: join(root, "home"),
      agents: { agents: { claude: agent, pi: agent, codex: agent } },
    });
    try {
      const ids = Array.from(
        { length: 6 },
        (_, index) => `task-00000000-0000-0000-0000-00000000000${index}`,
      );
      for (const [index, id] of ids.entries()) {
        await prepareTaskForMerge(projects, id, `f${index}.txt`);
      }
      const merged = await Promise.all(ids.map((id) => projects.runMerge(id)));
      expect(merged.every((task) => task.state === "done")).toBe(true);
    } finally {
      store.close();
    }
  });

  test("a failed prepare is not read for a nothing-to-do marker", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo NOTHING_TO_DO; exit 1"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const result = await projects.prepare("t1");
      expect(result.state).toBe("pending");
      expect(result.reason).toContain("prepare failed");
      expect(result.head).toBe(0);
    } finally {
      store.close();
    }
  });

  test("an ordinary exit-0 prepare whose last line says nothing to do does not end the task", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ['echo "no new mail"'],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const result = await projects.prepare("t1");
      expect(result.state).toBe("working");
      expect(result.step).toBe("work");
    } finally {
      store.close();
    }
  });

  test("prepare nothing to do after earlier work continues to work instead of leaving the task stuck", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo 'nothing new'; exit 10"],
      checks: ["true"],
      doneBy: "accept",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "work.txt", "work\n");
      projects.tasks.finishWork("t1");
      await projects.runChecks("t1");
      expect(projects.tasks.get("t1")?.state).toBe("pending");
      projects.tasks.reply("t1", "please go on");
      const prepared = await projects.prepare("t1");
      expect(prepared.state).toBe("working");
      expect(prepared.step).toBe("work");
      expect(prepared.head).toBe(1);
    } finally {
      store.close();
    }
  });

  test("a merge conflict during prepare sends the task to work and its next round runs prepare first", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo prepared > prepared.txt"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "README.md", "# task\n");
      commitMain(repo, "README.md", "# main\n");
      const result = await projects.prepare("t1");
      expect(result.state).toBe("working");
      expect(result.step).toBe("work");
      expect(result.messages.at(-1)?.text).toContain("conflicts with the latest main");
      expect(result.messages.at(-1)?.text).toContain("README.md");
      expect(mergeInProgress(ensured.path)).toBe(true);
      expect(existsSync(join(ensured.path, "prepared.txt"))).toBe(false);

      // The agent resolves the conflict in its work round, then the next
      // round runs prepare before work.
      git(ensured.path, ["add", "README.md"]);
      git(ensured.path, ["commit", "-qm", "resolve conflict"]);
      const again = await projects.prepare("t1");
      expect(again.state).toBe("working");
      expect(again.step).toBe("work");
      expect(again.prepareAgain).toBeUndefined();
      expect(existsSync(join(ensured.path, "prepared.txt"))).toBe(true);
    } finally {
      store.close();
    }
  });

  test("cancelling between check commands is not a passing check and records no pass", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true", "true"],
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true", "true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "x.txt", "x\n");
      projects.tasks.finishWork("t1");
      const signal = abortAfterFirstCommand();
      const task = projects.tasks.get("t1");
      if (task === undefined) throw new Error("task missing");
      const outcome = await runProjectChecks({
        projectPath: repo,
        home: join(root, "home"),
        store,
        task,
        signal,
      });
      expect(outcome.passed).toBe(false);
      expect(outcome.reason).toBe("cancelled");
      expect(readCheckRecord(store, repo, "t1")).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("output offsets stay correct after the log was capped", async () => {
    const root = await tempRoot();
    const cap = { headBytes: 100, tailBytes: 200 };
    const prepared = await runPrepareCommands({
      cwd: root,
      commands: [
        "yes x | head -c 5000",
        "yes y | head -c 3000; echo 'NOTHING_TO_DO: no new mail'",
      ],
      logDirectory: join(root, "logs"),
      logName: "prepare-cap",
      timeoutSecs: 30,
      logCap: cap,
    });
    expect(prepared.kind).toBe("nothing");
    expect(prepared.answer).toBe("no new mail");

    const checked = await runCheckCommands({
      cwd: root,
      commands: [
        "yes x | head -c 5000",
        {
          run: "yes y | head -c 3000; printf 'check.sh:\\n(fail) widget > shape [1ms]\\n'; exit 1",
          failed: {
            match: "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$",
            rerun: "true",
            max: 10,
          },
        },
      ],
      logDirectory: join(root, "logs"),
      logName: "check-cap",
      timeoutSecs: 30,
      logCap: cap,
    });
    expect(checked.passed).toBe(true);
    expect(checked.passedOnRerun).toEqual(["widget > shape"]);
  });

  test("a check writing far over the log cap stays fast and ends capped", async () => {
    const root = await tempRoot();
    const result = await runCheckCommands({
      cwd: root,
      commands: ["head -c 30000000 /dev/zero | tr '\\0' 'x'"],
      logDirectory: join(root, "logs"),
      logName: "huge",
      timeoutSecs: 30,
    });
    expect(result.passed).toBe(true);
    const size = statSync(result.log).size;
    expect(size).toBeLessThanOrEqual(LOG_HEAD_BYTES + LOG_TAIL_BYTES + 200);
    expect(readFileSync(result.log, "utf8")).toContain("bytes were cut from this log");
  });

  test("a single infrastructure error rejects runMerge without sending the task back to work", async () => {
    const { root, repo } = await makeRepo();
    commitMain(repo, "shared.txt", "base\n", "base shared");
    writeSettings(repo, {
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1");
      const ensured = projects.ensureWorktree("t1");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "shared.txt", "from t1\n");
      projects.tasks.finishWork("t1");
      await projects.runChecks("t1");
      writeFileSync(join(repo, "shared.txt"), "dirty local\n");
      await expect(projects.runMerge("t1")).rejects.toThrow(/cannot move "main"/);
      expect(projects.tasks.get("t1")?.step).toBe("merge");
      expect(projects.tasks.get("t1")?.messages.at(-1)?.text).toBe(
        `do t1\n\n---\n\n${defaultBrief("work")}`,
      );
    } finally {
      store.close();
    }
  });

  test("a dirty main checkout is an error, not a conflict sent back to the task", async () => {
    const { root, repo } = await makeRepo();
    commitMain(repo, "shared.txt", "base\n", "base shared");
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["true"], batch: 2 },
      queues: { default: { agents: ["fake"], places: 2 } },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      const a = openTask(projects, "a", ["true"]);
      projects.tasks.start("a");
      const wtA = projects.ensureWorktree("a");
      if (wtA.kind !== "ready") throw new Error(wtA.message);
      commitIn(wtA.path, "shared.txt", "from a\n");
      projects.tasks.finishWork("a");
      await projects.runChecks("a");
      expect(a.id).toBe("a");

      openTask(projects, "b", ["true"]);
      projects.tasks.start("b");
      const wtB = projects.ensureWorktree("b");
      if (wtB.kind !== "ready") throw new Error(wtB.message);
      commitIn(wtB.path, "other.txt", "from b\n");
      projects.tasks.finishWork("b");
      await projects.runChecks("b");

      writeFileSync(join(repo, "shared.txt"), "dirty local\n");
      const settled = await Promise.allSettled([
        projects.runMerge("a"),
        projects.runMerge("b"),
      ]);
      expect(settled.every((item) => item.status === "rejected")).toBe(true);
      expect(projects.tasks.get("a")?.step).toBe("merge");
      expect(projects.tasks.get("b")?.step).toBe("merge");
      expect(projects.tasks.get("a")?.messages.at(-1)?.text).toBe(
        `do a\n\n---\n\n${defaultBrief("work")}`,
      );
    } finally {
      store.close();
    }
  });
  test("nothing to do is not read from a second prepare of a task with no work", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      prepare: ["echo 'NOTHING_TO_DO: nothing new'"],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1", ["true"]);
      projects.tasks.start("t1", { prepare: true });
      projects.tasks.reply("t1", "one more thing");
      const result = await projects.prepare("t1");
      expect(result.state).toBe("working");
      expect(result.step).toBe("work");
      expect(result.head).toBe(0);
    } finally {
      store.close();
    }
  });

  test("a project without a remote setting and no origin works on local main", async () => {
    const { root, repo } = await makeRepo();
    mkdirSync(join(repo, ".operad"), { recursive: true });
    writeFileSync(
      join(repo, ".operad", "project.json"),
      `${JSON.stringify({ prepare: ["true"], checks: ["true"], doneBy: "checks" })}\n`,
    );
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "t1", "local.txt");
      const merged = await projects.runMerge("t1");
      expect(merged.state).toBe("done");
      expect(readFileSync(join(repo, "local.txt"), "utf8")).toBe("line\n");

      openTask(projects, "t2", ["true"]);
      const prepared = await projects.prepare("t2");
      expect(prepared.state).toBe("working");
      expect(prepared.step).toBe("work");
    } finally {
      store.close();
    }
  });

  test("a prepare failure in the merge gate rejects the batch and leaves the tasks queued for merge", async () => {
    const { root, repo } = await makeRepo();
    const flag = join(root, "fail-prepare");
    writeSettings(repo, {
      prepare: [`if [ -f '${flag}' ]; then echo boom >&2; exit 2; fi`],
      checks: ["true"],
      mergedCheck: { commands: ["true"], batch: 2 },
      queues: { default: { agents: ["fake"], places: 2 } },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "a", "a.txt");
      await prepareTaskForMerge(projects, "b", "b.txt");
      const before = git(repo, ["rev-parse", "HEAD"]);
      writeFileSync(flag, "fail\n");
      const settled = await Promise.allSettled([
        projects.runMerge("a"),
        projects.runMerge("b"),
      ]);
      expect(settled.every((item) => item.status === "rejected")).toBe(true);
      for (const item of settled) {
        if (item.status === "rejected") {
          expect(String(item.reason)).toContain("prepare failed");
          expect(String(item.reason)).not.toContain("\n");
        }
      }
      expect(projects.tasks.get("a")?.step).toBe("merge");
      expect(projects.tasks.get("b")?.step).toBe("merge");
      expect(projects.tasks.get("a")?.messages.at(-1)?.text).toBe(
        `do a\n\n---\n\n${defaultBrief("work")}`,
      );
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
    } finally {
      store.close();
    }
  });

  test("a prepare already aborted before it starts runs no command", async () => {
    const { root, repo } = await makeRepo();
    const marker = join(root, "prepared");
    writeSettings(repo, {
      prepare: [`touch '${marker}'`],
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      openTask(projects, "t1");
      const controller = new AbortController();
      controller.abort();
      const outcome = await projects.runPrepare("t1", controller.signal);
      expect(outcome.kind).toBe("skipped");
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(projects.worktreePath("t1"))).toBe(false);
      expect(projects.tasks.get("t1")).toMatchObject({ state: "working", step: "prepare" });
    } finally {
      store.close();
    }
  });

  test("aborting one request in a merge batch cancels the batch command and checks the rest alone", async () => {
    const { root, repo } = await makeRepo();
    const started = join(root, "started");
    const aborted = join(root, "aborted");
    const release = join(root, "release");
    const countFile = join(root, "count");
    const script = [
      `n=$(cat '${countFile}' 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > '${countFile}'`,
      `if [ "$n" = 1 ]; then`,
      `  trap 'touch "${aborted}"; exit 143' TERM`,
      `  touch '${started}'`,
      `  ${waitLine(release)}`,
      "  exit 1",
      "fi",
      "exit 0",
    ].join("\n");
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: [script], batch: 2 },
      queues: { default: { agents: ["fake"], places: 2 } },
      doneBy: "checks",
      check: { rerun: 0, flakyTask: 2 },
    });
    const { store, projects } = openProject(root, repo);
    try {
      await prepareTaskForMerge(projects, "a", "a.txt");
      await prepareTaskForMerge(projects, "b", "b.txt");
      const first = projects.runMerge("a");
      const second = projects.runMerge("b");
      await waitForFile(started);
      projects.tasks.reply("b", "later");
      await waitForFile(aborted);
      writeFileSync(release, "go\n");
      const [a, b] = await Promise.all([first, second]);
      expect(a.state).toBe("done");
      expect(b.state).toBe("queued");
      expect(readFileSync(countFile, "utf8").trim()).toBe("2");
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("line\n");
      expect(existsSync(join(repo, "b.txt"))).toBe(false);
    } finally {
      writeFileSync(release, "go\n");
      store.close();
    }
  });

  test("recreateGateWorktree removes a leftover gate and its uncommitted files", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, { checks: ["true"], doneBy: "checks" });
    const home = join(root, "home");
    const { store, projects } = openProject(root, repo, home);
    try {
      const base = git(repo, ["rev-parse", "HEAD"]);
      const gate = gateWorktreePath(repo, projects.settings(), "merge-queue");
      mkdirSync(join(gate, ".."), { recursive: true });
      git(repo, ["worktree", "add", "--detach", gate, base]);
      writeFileSync(join(gate, "leftover.txt"), "leftover\n");
      expect(await recreateGateWorktree(repo, gate, base, home)).toBeUndefined();
      expect(git(gate, ["rev-parse", "HEAD"])).toBe(base);
      expect(existsSync(join(gate, "leftover.txt"))).toBe(false);
      expect(git(repo, ["worktree", "list", "--porcelain"]).split("\n").filter((line) => line.startsWith("worktree "))).toHaveLength(2);
    } finally {
      store.close();
    }
  });

  test("missing or empty check work falls back to the branch head's ancestry", async () => {
    for (const variant of ["missing", "empty"] as const) {
      const { root, repo } = await makeRepo();
      writeSettings(repo, {
        checks: ["true"],
        mergedCheck: { commands: ["false"], batch: 1 },
        doneBy: "checks",
        check: { rerun: 0, flakyTask: 2 },
      });
      const { store, projects } = openProject(root, repo);
      try {
        const commit = await prepareTaskForMerge(projects, "t1", "work.txt");
        if (variant === "missing") {
          store.remove("project-check", `${repo}/t1`, "test:remove-check-record");
        } else {
          const record = readCheckRecord(store, repo, "t1");
          if (record === undefined) throw new Error("missing check record");
          saveCheckRecord(store, repo, { ...record, work: [] });
        }
        git(repo, ["merge", "--no-ff", "-m", "merged by hand", commit]);
        const result = await projects.runMerge("t1");
        expect(result.state).toBe("done");
        expect(result.merged).toBe(1);
      } finally {
        store.close();
      }
    }
  });

  test("a batch with one commit already in main still merges the other task and finishes both", async () => {
    const { root, repo } = await makeRepo();
    writeSettings(repo, {
      checks: ["true"],
      mergedCheck: { commands: ["true"], batch: 2 },
      queues: { default: { agents: ["fake"], places: 2 } },
      doneBy: "checks",
    });
    const { store, projects } = openProject(root, repo);
    try {
      const first = await prepareTaskForMerge(projects, "a", "a.txt");
      await prepareTaskForMerge(projects, "b", "b.txt");
      git(repo, ["merge", "--ff-only", first]);
      const [a, b] = await Promise.all([
        projects.runMerge("a"),
        projects.runMerge("b"),
      ]);
      expect(a.state).toBe("done");
      expect(b.state).toBe("done");
      expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("line\n");
    } finally {
      store.close();
    }
  });
});

function abortAfterFirstCommand(): AbortSignal {
  let aborted = false;
  let removals = 0;
  const listeners = new Set<() => void>();
  return {
    get aborted() {
      return aborted;
    },
    get reason() {
      return undefined;
    },
    addEventListener(_type: string, listener: () => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: string, listener: () => void) {
      listeners.delete(listener);
      removals += 1;
      if (removals === 1) aborted = true;
    },
    dispatchEvent() {
      return false;
    },
    throwIfAborted() {},
    onabort: null,
  } as unknown as AbortSignal;
}
