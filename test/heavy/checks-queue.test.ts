import { afterAll, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  acquireCheckPlace,
  LOAD_POLL_MS,
  notCodeTestHooks,
  openProjects,
  openStore,
  projectSettingsPath,
  releaseCheckPlace,
  type Clock,
} from "../../src/index.ts";
import { caseBudget, fileExists, joinFailures } from "../fixtures/case-budget.ts";
import { commitFile, hookTaskSaves, makeProject, openWorld, until } from "../fixtures/runner-world.ts";
import {
  cleanupTempRoots,
  manualClock,
  tempRoot,
  waitForFile,
  waitUntil,
} from "../support.ts";
import { waitLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

const OWNER = { type: "project", id: "p1" } as const;
const OPENER = { type: "chat", id: "c" } as const;

function git(cwd: string, args: readonly string[]): string {
  const result = Bun.spawnSync({
    cmd: ["git", "-C", cwd, ...args],
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString().trim();
}

function writeSettings(repo: string, value: Record<string, unknown>): void {
  mkdirSync(join(repo, ".operad"), { recursive: true });
  writeFileSync(
    projectSettingsPath(repo),
    JSON.stringify({ remote: null, ...value }),
  );
}

async function makeRepo(settings: Record<string, unknown>): Promise<{
  readonly root: string;
  readonly repo: string;
}> {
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
  writeSettings(repo, settings);
  return { root, repo };
}

function commitIn(worktree: string, file: string): void {
  writeFileSync(join(worktree, file), `${file}\n`);
  git(worktree, ["add", file]);
  git(worktree, ["commit", "-qm", file]);
}

function openRepo(
  root: string,
  repo: string,
  options: { readonly timerClock?: Clock } = {},
) {
  const store = openStore({ path: join(root, "store.sqlite") });
  hookTaskSaves(store);
  const projects = openProjects({
    store,
    projectPath: repo,
    home: join(root, "home"),
    agents: {
      agents: { fake: { sessions: 20, wallTimeSecs: 6000, stallSecs: 6000 } },
    },
    ...(options.timerClock === undefined ? {} : { timerClock: options.timerClock }),
  });
  return { store, projects };
}

function prepareCheck(
  projects: ReturnType<typeof openRepo>["projects"],
  id: string,
  script: string | readonly string[],
) {
  const task = projects.openTask({
    id,
    owner: OWNER,
    opener: OPENER,
    message: `do ${id}`,
    rules: {
      queue: "default",
      checks: typeof script === "string" ? [script] : [...script],
      doneBy: "checks",
    },
  });
  projects.tasks.start(id);
  const ensured = projects.ensureWorktree(id);
  if (ensured.kind !== "ready") throw new Error(ensured.message);
  commitIn(ensured.path, `${id}.txt`);
  projects.tasks.finishWork(id);
  return task;
}

const hold = (started: string, release: string, log?: string): string =>
  `${log === undefined ? "" : `echo A >> '${log}'; `}touch '${started}'; ${waitLine(release)}`;

function baseQueues(places = 1): Record<string, unknown> {
  return {
    default: { agents: ["fake"], places: 10 },
    checks: { places },
  };
}

describe("the project's checks queue", () => {
  test("with one place, a second task's check starts only after the first ends", async () => {
    const { root, repo } = await makeRepo({
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openRepo(root, repo);
    const startedA = join(root, "started-a");
    const startedB = join(root, "started-b");
    const releaseA = join(root, "release-a");
    try {
      prepareCheck(projects, "a", hold(startedA, releaseA));
      prepareCheck(projects, "b", `touch '${startedB}'`);
      const runA = projects.tasks.runChecks("a");
      await waitForFile(startedA);
      expect(existsSync(startedB)).toBe(false);
      const runB = projects.tasks.runChecks("b");
      await waitUntil(
        () => projects.tasks.get("b")?.reason === 'queue "checks" is full',
      );
      expect(projects.tasks.get("b")).toMatchObject({
        state: "working",
        step: "check",
        reason: 'queue "checks" is full',
      });
      expect(existsSync(startedB)).toBe(false);
      writeFileSync(releaseA, "go\n");
      const [a, b] = await Promise.all([runA, runB]);
      expect(existsSync(startedB)).toBe(true);
      expect(a).toMatchObject({ state: "working", step: "merge" });
      expect(b).toMatchObject({ checked: 1, fails: 0 });
      expect(projects.tasks.get("b")?.reason).not.toBe(
        'queue "checks" is full',
      );
    } finally {
      projects.tasks.close("a");
      projects.tasks.close("b");
      store.close();
    }
  });

  test("no checksQueue leaves check runs unbounded", async () => {
    const { root, repo } = await makeRepo({
      queues: baseQueues(1),
      checks: ["true"],
      doneBy: "checks",
    });
    const { store, projects } = openRepo(root, repo);
    const startedA = join(root, "started-a");
    const startedB = join(root, "started-b");
    const releaseA = join(root, "release-a");
    try {
      prepareCheck(projects, "a", hold(startedA, releaseA));
      prepareCheck(projects, "b", `touch '${startedB}'`);
      const runA = projects.tasks.runChecks("a");
      await waitForFile(startedA);
      const runB = projects.tasks.runChecks("b");
      await waitUntil(() => existsSync(startedB));
      writeFileSync(releaseA, "go\n");
      await Promise.all([runA, runB]);
      expect(projects.tasks.get("a")?.checked).toBe(1);
      expect(projects.tasks.get("b")?.checked).toBe(1);
    } finally {
      projects.tasks.close("a");
      projects.tasks.close("b");
      store.close();
    }
  });

  test("a merge's check goes before a task's check that arrived earlier", async () => {
    const { root, repo } = await makeRepo({
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["true"],
      doneBy: "checks",
    });
    const log = join(root, "order.log");
    const startedA = join(root, "started-a");
    const startedB = join(root, "started-b");
    const releaseA = join(root, "release-a");
    const startedMerge = join(root, "started-merge");
    writeSettings(repo, {
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["true"],
      mergedCheck: {
        commands: [`echo M >> '${log}'; touch '${startedMerge}'`],
        batch: 1,
      },
      doneBy: "checks",
    });
    const { store, projects } = openRepo(root, repo);
    try {
      const mergeTask = projects.openTask({
        id: "m",
        owner: OWNER,
        opener: OPENER,
        message: "do m",
        rules: { queue: "default", checks: ["true"], doneBy: "accept" },
      });
      projects.tasks.start(mergeTask.id);
      const ensured = projects.ensureWorktree(mergeTask.id);
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "m.txt");
      projects.tasks.finishWork(mergeTask.id);
      await projects.tasks.runChecks(mergeTask.id);
      projects.tasks.accept(mergeTask.id, "person");

      prepareCheck(
        projects,
        "a",
        hold(startedA, releaseA, log).replace("echo A", "echo A"),
      );
      prepareCheck(
        projects,
        "b",
        `echo B >> '${log}'; touch '${startedB}'`,
      );
      const runA = projects.tasks.runChecks("a");
      await waitForFile(startedA);
      const runB = projects.tasks.runChecks("b");
      await waitUntil(
        () => projects.tasks.get("b")?.reason === 'queue "checks" is full',
      );
      const runMerge = projects.tasks.runMerge("m");
      await waitUntil(
        () => projects.tasks.get("m")?.reason === 'queue "checks" is full',
      );
      expect(projects.tasks.get("m")).toMatchObject({
        state: "working",
        step: "merge",
        reason: 'queue "checks" is full',
      });
      expect(existsSync(startedMerge)).toBe(false);
      writeFileSync(releaseA, "go\n");
      await Promise.all([runA, runB, runMerge]);
      expect(existsSync(startedMerge)).toBe(true);
      expect(existsSync(startedB)).toBe(true);
      expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
        "A",
        "M",
        "B",
      ]);
    } finally {
      projects.tasks.close("a");
      projects.tasks.close("b");
      store.close();
    }
  });

  test("a place is given back when a check fails, is stopped, or its task is closed", async () => {
    const cases = ["fails", "stopped", "closed"] as const;
    const results = await Promise.allSettled(
      cases.map(async (how) => {
        const { root, repo } = await makeRepo({
          checksQueue: "checks",
          queues: baseQueues(1),
          checks: ["true"],
          doneBy: "checks",
        });
        const { store, projects } = openRepo(root, repo);
        const startedA = join(root, "started-a");
        const startedB = join(root, "started-b");
        const releaseA = join(root, "release-a");
        // The deadline begins after the setup, which can throw, and nothing
        // between here and the try can: the timer ends on every way out.
        const budget = caseBudget(how, { bodyMs: 15_000, cleanupMs: 5_000 });
        const runs: Promise<unknown>[] = [];
        let first: unknown;
        try {
          const scriptA =
            how === "fails"
              ? `touch '${startedA}'; ${waitLine(releaseA)}; exit 1`
              : hold(startedA, releaseA);
          prepareCheck(projects, "a", scriptA);
          prepareCheck(projects, "b", `touch '${startedB}'`);
          const runA = projects.tasks.runChecks("a");
          runs.push(runA);
          await budget.step("A has started", (signal) => fileExists(startedA, signal));
          const runB = projects.tasks.runChecks("b");
          runs.push(runB);
          await budget.step("B waits for a place", (signal) =>
            until(
              store,
              () => projects.tasks.get("b"),
              (task) => task.reason === 'queue "checks" is full',
              signal,
            ),
          );
          expect(existsSync(startedB)).toBe(false);
          if (how === "fails") {
            writeFileSync(releaseA, "go\n");
            await budget.step("run of A ends", () => runA);
            await budget.step("B has started", (signal) => fileExists(startedB, signal));
            await budget.step("run of B ends", () => runB);
          } else if (how === "stopped") {
            projects.tasks.stopActive();
            await budget.step("runs of A and B end", () => Promise.all([runA, runB]));
            const rerun = projects.tasks.runChecks("b");
            runs.push(rerun);
            await budget.step("B has started", (signal) => fileExists(startedB, signal));
            await budget.step("rerun of B ends", () => rerun);
          } else {
            projects.tasks.close("a");
            await budget.step("run of A ends", () => runA);
            await budget.step("B has started", (signal) => fileExists(startedB, signal));
            await budget.step("run of B ends", () => runB);
          }
          expect(existsSync(startedB)).toBe(true);
          expect(projects.tasks.get("b")?.checked).toBe(1);
        } catch (error) {
          first = error;
        }
        // The cleanup has its own window, so a stopped run is awaited before
        // the store closes even after the body's deadline passed. A hung
        // cleanup is reported next to the first error, which stays first.
        let cleanupFailure: unknown;
        try {
          projects.tasks.stopActive();
          await budget.cleanup("the runs end after stopActive", () =>
            Promise.allSettled(runs),
          );
        } catch (error) {
          cleanupFailure = error;
        } finally {
          budget.end();
          try {
            if (projects.tasks.get("a")?.state !== "closed") {
              projects.tasks.close("a");
            }
            projects.tasks.close("b");
          } catch (error) {
            cleanupFailure ??= error;
          }
          store.close();
        }
        const ended = joinFailures(first, cleanupFailure);
        if (ended !== undefined) throw ended;
      }),
    );
    const failed = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failed !== undefined) throw failed.reason;
  });

  test("closing or replying to a task whose check waits takes it out of the line", async () => {
    for (const action of ["close", "reply"] as const) {
      const { root, repo } = await makeRepo({
        checksQueue: "checks",
        queues: baseQueues(1),
        checks: ["true"],
        doneBy: "checks",
      });
      const { store, projects } = openRepo(root, repo);
      const startedB = join(root, "started-b");
      const startedC = join(root, "started-c");
      let held = false;
      try {
        held = await acquireCheckPlace({
          projectPath: repo,
          queue: "checks",
          places: 1,
          kind: "task",
        });
        expect(held).toBe(true);
        prepareCheck(projects, "b", `touch '${startedB}'`);
        prepareCheck(projects, "c", `touch '${startedC}'`);
        const runB = projects.tasks.runChecks("b");
        await waitUntil(
          () => projects.tasks.get("b")?.reason === 'queue "checks" is full',
        );
        if (action === "close") projects.tasks.close("b");
        else projects.tasks.reply("b", "change it");
        await runB;
        expect(existsSync(startedB)).toBe(false);
        expect(projects.tasks.get("b")?.reason).not.toBe(
          'queue "checks" is full',
        );

        const runC = projects.tasks.runChecks("c");
        await waitUntil(
          () => projects.tasks.get("c")?.reason === 'queue "checks" is full',
        );
        expect(existsSync(startedC)).toBe(false);
        releaseCheckPlace(repo);
        held = false;
        await waitUntil(() => existsSync(startedC));
        await runC;
        expect(existsSync(startedC)).toBe(true);
        expect(existsSync(startedB)).toBe(false);
        expect(projects.tasks.get("c")?.checked).toBe(1);
      } finally {
        if (held) releaseCheckPlace(repo);
        if (projects.tasks.get("b")?.state === "working") projects.tasks.close("b");
        projects.tasks.close("c");
        store.close();
      }
    }
  });

  test("the time a run waits does not count against the command limit", async () => {
    const { root, repo } = await makeRepo({
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["true"],
      doneBy: "checks",
      commandTimeoutSecs: 0.5,
      stallSecs: 0.3,
    });
    const clock = manualClock();
    const { store, projects } = openRepo(root, repo, { timerClock: clock });
    const startedB = join(root, "started-b");
    let held = false;
    try {
      held = await acquireCheckPlace({
        projectPath: repo,
        queue: "checks",
        places: 1,
        kind: "task",
      });
      expect(held).toBe(true);
      prepareCheck(projects, "b", `touch '${startedB}'`);
      const runB = projects.tasks.runChecks("b");
      await waitUntil(
        () => projects.tasks.get("b")?.reason === 'queue "checks" is full',
      );
      expect(clock.pending).toBe(0);
      clock.advance(5_000);
      expect(existsSync(startedB)).toBe(false);
      expect(projects.tasks.get("b")).toMatchObject({
        state: "working",
        step: "check",
        reason: 'queue "checks" is full',
      });
      releaseCheckPlace(repo);
      held = false;
      await waitForFile(startedB);
      await runB;
      expect(projects.tasks.get("b")?.checked).toBe(1);
      expect(projects.tasks.get("b")?.lastFailure).toBeUndefined();
      expect(existsSync(startedB)).toBe(true);
    } finally {
      if (held) releaseCheckPlace(repo);
      projects.tasks.close("b");
      store.close();
    }
  });

  test("a smaller checks queue size on reload stops no running check and holds new ones", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, {
      checksQueue: "checks",
      queues: baseQueues(2),
      checks: ["true"],
      doneBy: "accept",
    });
    const startedA = join(root, "started-a");
    const startedB = join(root, "started-b");
    const startedC = join(root, "started-c");
    const releaseA = join(root, "release-a");
    const releaseB = join(root, "release-b");
    const w = openWorld({ root });
    try {
      const a = w.open("a", {
        checks: [hold(startedA, releaseA)],
        doneBy: "accept",
      });
      const sessionA = await w.adapter.session();
      commitFile(sessionA.request.cwd, "a.txt");
      sessionA.end("done");
      const b = w.open("b", {
        checks: [hold(startedB, releaseB).replace("echo A", "echo B")],
        doneBy: "accept",
      });
      const sessionB = await w.adapter.session();
      commitFile(sessionB.request.cwd, "b.txt");
      sessionB.end("done");
      await waitForFile(startedA);
      await waitForFile(startedB);

      const c = w.open("c", {
        checks: [`touch '${startedC}'`],
        doneBy: "accept",
      });
      const sessionC = await w.adapter.session();
      commitFile(sessionC.request.cwd, "c.txt");
      sessionC.end("done");
      await waitUntil(
        () => w.runner.tasks.get(c.id)?.reason === 'queue "checks" is full',
      );

      writeSettings(folder, {
        checksQueue: "checks",
        queues: baseQueues(1),
        checks: ["true"],
        doneBy: "accept",
      });
      await waitUntil(() => {
        const line = w.logged.find((item) => item.startsWith("settings changed: "));
        return (
          line?.includes(projectSettingsPath(folder)) === true &&
          w.project().settings().queues["checks"]?.places === 1
        );
      });
      expect(w.runner.tasks.get(a.id)).toMatchObject({
        state: "working",
        step: "check",
      });
      expect(w.runner.tasks.get(b.id)).toMatchObject({
        state: "working",
        step: "check",
      });

      writeFileSync(releaseA, "go\n");
      await waitUntil(
        () => w.runner.tasks.get(a.id)?.state === "pending",
      );
      expect(w.runner.tasks.get(c.id)?.reason).toBe(
        'queue "checks" is full',
      );
      expect(existsSync(startedC)).toBe(false);

      writeFileSync(releaseB, "go\n");
      await waitUntil(
        () =>
          w.runner.tasks.get(b.id)?.state === "pending" &&
          w.runner.tasks.get(c.id)?.state === "pending",
      );
      expect(existsSync(startedC)).toBe(true);
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("an unchecked merge runs no commands and takes no checks queue place", async () => {
    const { root, repo } = await makeRepo({
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["false"],
      doneBy: "accept",
    });
    const { store, projects } = openRepo(root, repo);
    let held = false;
    let merging: ReturnType<typeof projects.tasks.runMerge> | undefined;
    try {
      projects.openTask({
        id: "m",
        owner: OWNER,
        opener: OPENER,
        message: "do m",
        rules: { queue: "default", checks: ["false"], doneBy: "accept" },
      });
      projects.tasks.start("m");
      const ensured = projects.ensureWorktree("m");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      commitIn(ensured.path, "m.txt");
      projects.tasks.finishWork("m");
      projects.tasks.checkFailed("m", "red");
      projects.tasks.start("m");
      projects.tasks.finishWork("m");
      projects.tasks.checkFailed("m", "red");
      const accepted = projects.tasks.accept("m", "person", {
        pastFailedChecks: true,
      });
      expect(accepted).toMatchObject({
        state: "working",
        step: "merge",
        unchecked: accepted.head,
      });
      held = await acquireCheckPlace({
        projectPath: repo,
        queue: "checks",
        places: 1,
        kind: "task",
      });
      expect(held).toBe(true);
      merging = projects.tasks.runMerge("m");
      await waitUntil(
        () => projects.tasks.get("m")?.state === "done",
        1000,
      );
      const merged = await merging;
      expect(merged.state).toBe("done");
      expect(merged.merged).toBe(merged.head);
      expect(merged.unchecked).toBe(merged.head);
    } finally {
      if (held) releaseCheckPlace(repo);
      if (merging !== undefined) await merging.catch(() => undefined);
      store.close();
    }
  });

  test("a changed checks queue size applies to the next run on reload", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, {
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["true"],
      doneBy: "accept",
    });
    const startedA = join(root, "started-a");
    const startedB = join(root, "started-b");
    const releaseA = join(root, "release-a");
    const releaseB = join(root, "release-b");
    const w = openWorld({ root });
    try {
      const a = w.open("a", {
        checks: [hold(startedA, releaseA)],
        doneBy: "accept",
      });
      const sessionA = await w.adapter.session();
      commitFile(sessionA.request.cwd, "a.txt");
      sessionA.end("done");
      await waitForFile(startedA);

      const b = w.open("b", {
        checks: [`touch '${startedB}'; ${waitLine(releaseB)}`],
        doneBy: "accept",
      });
      const sessionB = await w.adapter.session();
      commitFile(sessionB.request.cwd, "b.txt");
      sessionB.end("done");
      await waitUntil(
        () => w.runner.tasks.get(b.id)?.reason === 'queue "checks" is full',
      );

      writeSettings(folder, {
        checksQueue: "checks",
        queues: baseQueues(2),
        checks: ["true"],
        doneBy: "accept",
      });
      await waitUntil(() => {
        const line = w.logged.find((item) => item.startsWith("settings changed: "));
        return line?.includes(projectSettingsPath(folder)) === true;
      });
      await waitUntil(() => existsSync(startedB));
      expect(w.runner.tasks.get(a.id)).toMatchObject({
        state: "working",
        step: "check",
      });

      writeFileSync(releaseA, "go\n");
      writeFileSync(releaseB, "go\n");
      await waitUntil(
        () =>
          w.runner.tasks.get(a.id)?.state === "pending" &&
          w.runner.tasks.get(b.id)?.state === "pending",
      );
    } finally {
      await w.runner.stop();
      w.store.close();
    }
  });

  test("a restart keeps the bound and rebuilds the waiting line from stored tasks", async () => {
    const root = await tempRoot();
    const folder = join(root, "p");
    makeProject(folder, {
      checksQueue: "checks",
      queues: baseQueues(1),
      checks: ["true"],
      doneBy: "accept",
    });
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        join(import.meta.dir, "../fixtures/checks-queue-child.ts"),
        root,
      ],
      env: { ...process.env },
      stdout: "inherit",
      stderr: "inherit",
    });
    try {
      await waitForFile(join(root, "ready"));
      const runsBefore = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
      expect(runsBefore).toEqual(["a"]);
      child.kill("SIGKILL");
      await child.exited;
      rmSync(join(root, "runs"), { force: true });
      rmSync(join(root, "started-a"), { force: true });
      rmSync(join(root, "started-b"), { force: true });

      const w = openWorld({ root });
      try {
        await waitUntil(() => {
          if (!existsSync(join(root, "runs"))) return false;
          return readFileSync(join(root, "runs"), "utf8").trim().split("\n").length > 0;
        });
        await waitUntil(() => {
          const started = existsSync(join(root, "started-a")) || existsSync(join(root, "started-b"));
          if (!started) return false;
          const lines = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
          return lines.length > 0;
        }, 1000);
        const first = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
        expect(first).toHaveLength(1);
        await waitUntil(() => {
          const lines = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
          if (lines.length !== 1) return false;
          const tasks = w.runner.tasks.list();
          const one = tasks.find((task) => task.title === "one");
          const two = tasks.find((task) => task.title === "two");
          if (
            one?.state !== "working" ||
            one.step !== "check" ||
            two?.state !== "working" ||
            two.step !== "check"
          ) {
            return false;
          }
          const waiting = [one, two].filter(
            (task) => task.reason === 'queue "checks" is full',
          );
          return waiting.length === 1;
        });
        expect(readFileSync(join(root, "runs"), "utf8").trim().split("\n")).toHaveLength(1);
        const firstId = first[0];
        if (firstId === undefined) throw new Error("no check started");
        writeFileSync(join(root, `release-${firstId}`), "go\n");
        await waitUntil(() => {
          const lines = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
          return lines.length >= 2;
        });
        const secondId = firstId === "a" ? "b" : "a";
        writeFileSync(join(root, `release-${secondId}`), "go\n");
        await waitUntil(() => {
          const tasks = w.runner.tasks.list();
          const one = tasks.find((task) => task.title === "one");
          const two = tasks.find((task) => task.title === "two");
          return one?.state === "pending" && two?.state === "pending";
        });
        const all = readFileSync(join(root, "runs"), "utf8").trim().split("\n");
        expect(all).toHaveLength(2);
        expect(new Set(all).size).toBe(2);
      } finally {
        await w.runner.stop();
        w.store.close();
      }
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await child.exited;
      }
    }
  });
});

test("a check entering the quiet wait lets the scheduler start a queued task, and takes a place back before the next", async () => {
  const root = await tempRoot();
  const folder = join(root, "p");
  const counter = join(root, "invocations");
  const again = join(root, "again");
  const release = join(root, "release");
  makeProject(folder, {
    queues: { default: { agents: ["fake"], places: 1 } },
    check: { rerun: 0, flakyTask: 2, loadLimit: 5, flakyLoadLimit: 8 },
    checks: [{ run: "sh check.sh", failed: { match: "^\\(fail\\) (.+?) \\[[0-9.]+m?s\\]$", rerun: "sh check.sh {pattern}", max: 10 } }],
  });
  // Every run fails on a test timeout; from the run after the wait on, it holds until released.
  commitFile(
    folder,
    "check.sh",
    [
      `echo run >> '${counter}'`,
      `if [ "$(grep -c . '${counter}')" -ge 3 ]; then touch '${again}'; ${waitLine(release)}; fi`,
      "echo 'test/widget.test.ts:'",
      "echo '(fail) widget > slow [30001ms]'",
      "exit 1",
    ].join("\n"),
  );
  let load = 20;
  notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
  const clock = manualClock();
  // Agent sessions to spare, so only the queue place can keep a task waiting.
  const w = openWorld({ root, clock, agents: { agents: { fake: { sessions: 8, wallTimeSecs: 600, stallSecs: 600 } } } });
  try {
    const a = w.open("a", {
      doneBy: "accept",
    });
    const sessionA = await w.adapter.session();
    commitFile(sessionA.request.cwd, "a.txt");
    const b = w.open("b");
    expect(w.runner.tasks.get(b.id)?.state).toBe("queued");

    sessionA.end("done");
    // Only the scheduler starts b: a gives its place up as it enters the wait.
    await w.reach(b.id, (task) => task.state === "working");
    await w.adapter.session();
    await clock.when(() => w.store.get("task-check-wait", a.id) !== undefined && clock.pending > 0);

    load = 3;
    const full = w.reach(a.id, (task) => task.reason === 'queue "default" is full');
    clock.advance(LOAD_POLL_MS);
    await full;
    const c = w.open("c");
    expect(w.runner.tasks.get(c.id)?.state).toBe("queued");

    w.runner.tasks.close(b.id);
    await waitForFile(again);
    expect(w.runner.tasks.get(c.id)?.state).toBe("queued");
    writeFileSync(release, "");
    await w.reach(a.id, (task) => task.state === "pending");
    await w.reach(c.id, (task) => task.state === "working");
  } finally {
    notCodeTestHooks.load = undefined;
    writeFileSync(release, "");
    await w.runner.stop();
    w.store.close();
  }
});
