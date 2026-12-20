import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runDoctor, type DoctorOptions } from "../../src/cli/doctor.ts";
import type { ServiceHost } from "../../src/cli/service.ts";
import { FakeAdapter } from "../../src/agents/fake.ts";
import {
  LOAD_POLL_MS,
  notCodeTestHooks,
  openProjects,
  openRunner,
  openStore,
  placeRunScript,
  projectLogDirectory,
  projectSettingsPath,
  readProjectSettings,
  unknownWorkerNodeReason,
  workerNodeDoesNotAnswer,
  workerNodeHasNoBun,
  workerNodeHasNoFolder,
  readWorkerNodes,
  workerNodeRefusal,
  WORKER_NODE_LOOK_AGAIN_MS,
  type NodeProbe,
  type WorkerNode,
  type WorkerNodeHost,
  type WorkerNodeSession,
} from "../../src/index.ts";
import { cleanupTempRoots, manualClock, tempRoot, waitUntil } from "../support.ts";
import { NODE_PUSH_TIMEOUT_MS, sshNodeHost } from "../../src/projects/node-session.ts";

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

interface HeldRun {
  readonly line: string;
  readonly tree: string;
  readonly env: Readonly<Record<string, string>> | undefined;
  ended: boolean;
  aborted: boolean;
}

class FakeNodes implements WorkerNodeHost {
  readonly opened: WorkerNode[] = [];
  probe: NodeProbe = { ok: true };
  output = "ok\n";
  exitCode = 0;
  hold = false;
  script: { readonly output: string; readonly exitCode: number }[] = [];
  readonly runs: HeldRun[] = [];
  readonly brings: { readonly commit: string; readonly place: number }[] = [];
  private readonly waiting: (() => void)[] = [];

  open(node: WorkerNode): WorkerNodeSession {
    this.opened.push(node);
    return {
      probe: () => Promise.resolve(this.probe),
      bring: (request) => {
        this.brings.push({ commit: request.commit, place: request.place });
        if (request.signal.aborted) return Promise.resolve({ ok: false, kind: "failed", detail: "cancelled" });
        return Promise.resolve({ ok: true, tree: `/node/${node.name}/place-${request.place}` });
      },
      run: (request) => {
        const held: HeldRun = {
          line: request.line,
          tree: request.tree,
          env: request.env,
          ended: false,
          aborted: false,
        };
        this.runs.push(held);
        const step = this.script.shift();
        const output = step?.output ?? this.output;
        const exitCode = step?.exitCode ?? this.exitCode;
        if (output.length > 0) request.onOutput(output);
        const finish = (aborted: boolean): void => {
          held.ended = true;
          held.aborted = aborted;
        };
        if (!this.hold) {
          finish(request.signal.aborted);
          return Promise.resolve(
            request.signal.aborted
              ? { exitCode: null, signal: "SIGTERM", dropped: false }
              : { exitCode, signal: null, dropped: false },
          );
        }
        return new Promise((resolve) => {
          const done = (): void => {
            finish(request.signal.aborted);
            resolve(
              request.signal.aborted
                ? { exitCode: null, signal: "SIGTERM", dropped: false }
                : { exitCode, signal: null, dropped: false },
            );
          };
          this.waiting.push(done);
          if (request.signal.aborted) done();
          else request.signal.addEventListener("abort", done, { once: true });
        });
      },
    };
  }

  release(): void {
    const waiting = this.waiting.splice(0);
    for (const done of waiting) done();
  }
}

function writeNode(home: string, node: Record<string, unknown>): void {
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "worker-nodes.json"),
    JSON.stringify({ nodes: [node] }),
  );
}

function linuxNode(ssh = "linux-host"): Record<string, unknown> {
  return { name: "linux", ssh, folder: "/var/operad-checks", bun: "/opt/bun/bin/bun" };
}

async function makeRepo(settings: Record<string, unknown>): Promise<{
  readonly root: string;
  readonly repo: string;
  readonly home: string;
}> {
  const root = await tempRoot();
  const repo = join(root, "project");
  const home = join(root, "home");
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "test"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repo, "README.md"), "# test\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-qm", "start"]);
  mkdirSync(join(repo, ".git", "info"), { recursive: true });
  writeFileSync(join(repo, ".git", "info", "exclude"), ".operad/\n.operad-worktrees/\n");
  mkdirSync(join(repo, ".operad"), { recursive: true });
  writeFileSync(join(repo, ".operad", "project.json"), JSON.stringify({ remote: null, ...settings }));
  return { root, repo, home };
}

function queues(places = 1, workerNode?: string): Record<string, unknown> {
  return {
    default: { agents: ["fake"], places: 10 },
    checks: { places, ...(workerNode === undefined ? {} : { workerNode }) },
  };
}

function openRepo(
  root: string,
  repo: string,
  home: string,
  nodes: WorkerNodeHost,
  timerClock?: ReturnType<typeof manualClock>,
) {
  const store = openStore({ path: join(root, "store.sqlite") });
  const projects = openProjects({
    store,
    projectPath: repo,
    projectId: "p1",
    home,
    nodes,
    agents: { agents: { fake: { sessions: 20, wallTimeSecs: 6000, stallSecs: 6000 } } },
    ...(timerClock === undefined
      ? {}
      : { timerClock, clock: () => timerClock.now() }),
  });
  return { store, projects };
}

function prepare(
  projects: ReturnType<typeof openRepo>["projects"],
  id: string,
  command: string,
) {
  projects.openTask({
    id,
    owner: OWNER,
    opener: OPENER,
    message: `do ${id}`,
    rules: { queue: "default", checks: [command], doneBy: "checks" },
  });
  projects.tasks.start(id);
  const ensured = projects.ensureWorktree(id);
  if (ensured.kind !== "ready") throw new Error(ensured.message);
  writeFileSync(join(ensured.path, `${id}.txt`), `${id}\n`);
  git(ensured.path, ["add", `${id}.txt`]);
  git(ensured.path, ["commit", "-qm", id]);
  projects.tasks.finishWork(id);
}

function checkLog(home: string): string {
  const directory = projectLogDirectory(home, "p1");
  const names = readdirSync(directory).filter((name) => name.includes("-check") && !name.includes("prepare"));
  const name = names[0];
  if (name === undefined) throw new Error(`no check log in ${directory}`);
  return readFileSync(join(directory, name), "utf8");
}

describe("worker node settings", () => {
  test("a queue names a worker node, and an unknown name is refused", async () => {
    const { repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(2, "linux"),
    });
    const read = await readProjectSettings(repo);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.settings.queues["checks"]).toEqual({ agents: [], places: 2, workerNode: "linux" });
    expect(workerNodeRefusal(read.settings, { ok: true, settings: { nodes: [] } })).toBe(
      unknownWorkerNodeReason("checks", "linux"),
    );
    writeNode(home, linuxNode());
    const nodes = await readWorkerNodes(home);
    expect(workerNodeRefusal(read.settings, nodes)).toBeUndefined();
    writeFileSync(join(repo, ".operad", "project.json"), JSON.stringify({
      remote: null,
      queues: { default: { agents: ["fake"], places: 1 }, checks: { places: 1, workerNode: "" } },
    }));
    const refused = await readProjectSettings(repo);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.message).toContain("workerNode");
  });
});

describe("a check on a worker node", () => {
  test("a failed bring reports the reason and gives the place back without running locally", async () => {
    const { root, repo, home } = await makeRepo({ checksQueue: "checks", queues: queues(1, "linux") });
    const marker = join(root, "local-ran");
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    let fail = true;
    const host: WorkerNodeHost = { open: (node) => {
      const session = fake.open(node);
      return { ...session, bring: (request) => fail
        ? Promise.resolve({ ok: false, kind: "failed", detail: "push failed" })
        : session.bring(request) };
    } };
    const { store, projects } = openRepo(root, repo, home, host);
    try {
      prepare(projects, "a", `touch '${marker}'`);
      const task = await projects.runChecks("a");
      expect(task.lastFailure).toBe('worker node "linux" could not take the content');
      expect(existsSync(marker)).toBe(false);
      expect(fake.runs).toHaveLength(0);
      fail = false;
      prepare(projects, "b", "echo next");
      await projects.runChecks("b");
      expect(fake.brings.map((bring) => bring.place)).toEqual([0]);
      expect(fake.runs.map((run) => run.line)).toEqual(["echo next"]);
    } finally { store.close(); }
  });

  test("aborting a push ends it and gives the place back", async () => {
    const { root, repo, home } = await makeRepo({ checksQueue: "checks", queues: queues(1, "linux") });
    writeNode(home, linuxNode());
    const clock = manualClock();
    let pushing = false;
    let aborted = false;
    const lines: string[] = [];
    const host = sshNodeHost(async (options) => {
      lines.push(options.line);
      if (options.timeoutMs === NODE_PUSH_TIMEOUT_MS && !pushing) {
        pushing = true;
        return new Promise((resolve) => {
          const timer = clock.setTimeout(() => resolve({ exitCode: null, signal: null, dropped: false }), options.timeoutMs ?? 0);
          options.signal.addEventListener("abort", () => {
            aborted = true;
            clock.clearTimeout(timer);
            resolve({ exitCode: null, signal: "SIGTERM", dropped: false });
          }, { once: true });
        });
      }
      options.onOutput("ok ready\n");
      return { exitCode: 0, signal: null, dropped: false };
    });
    const { store, projects } = openRepo(root, repo, home, host, clock);
    try {
      prepare(projects, "a", "echo first");
      const running = projects.runChecks("a");
      await waitUntil(() => pushing);
      projects.tasks.close("a");
      clock.fireTimeoutsOf(NODE_PUSH_TIMEOUT_MS);
      await running;
      expect(aborted).toBe(true);
      expect(clock.timers.some((timer) => timer.live && timer.ms === NODE_PUSH_TIMEOUT_MS)).toBe(false);
      prepare(projects, "b", "echo next");
      const next = await projects.runChecks("b");
      expect(next.lastFailure).toBeUndefined();
      expect(lines.filter((line) => line.includes("'push'")).length).toBe(2);
    } finally { store.close(); }
  });
  test("output and the exit code come back, and the failed-test rerun runs on the node", async () => {
    const local = await tempRoot();
    const marker = join(local, "ran-locally");
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: [
        {
          run: "bun test",
          failed: { match: "\\(fail\\) (.+)", rerun: "bun test {name}", max: 5 },
        },
      ],
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    fake.script = [
      { output: "(fail) the one test\n", exitCode: 1 },
      { output: "ok\n", exitCode: 0 },
    ];
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "a", "bun test");
      const task = await projects.runChecks("a");
      expect(existsSync(marker)).toBe(false);
      expect(fake.runs.map((run) => run.line)).toEqual([
        "bun test",
        "bun test 'the one test'",
      ]);
      expect(fake.runs.every((run) => run.tree === "/node/linux/place-0")).toBe(true);
      expect(checkLog(home)).toContain("(fail) the one test");
      expect(task.lastFailure).toBeUndefined();
      expect(fake.brings).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("a failing exit code comes back and nothing runs on this machine", async () => {
    const local = await tempRoot();
    const marker = join(local, "ran-locally");
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: [`touch '${marker}'`],
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    fake.output = "hello-from-node\n";
    fake.exitCode = 3;
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "a", `touch '${marker}'`);
      const task = await projects.runChecks("a");
      expect(existsSync(marker)).toBe(false);
      expect(fake.runs.map((run) => run.line)).toEqual([`touch '${marker}'`]);
      expect(checkLog(home)).toContain("hello-from-node");
      expect(task.lastFailure).toContain("exited 3");
    } finally {
      store.close();
    }
  });

  test("places stay in order, and a later run of a place uses its own tree", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: ["echo check"],
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    fake.hold = true;
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "a", "echo A");
      prepare(projects, "b", "echo B");
      const runA = projects.runChecks("a");
      await waitUntil(() => fake.runs.some((run) => run.line === "echo A"));
      const runB = projects.runChecks("b");
      await waitUntil(() => projects.tasks.get("b")?.reason === 'queue "checks" is full');
      expect(fake.runs.some((run) => run.line === "echo B")).toBe(false);
      fake.release();
      await runA;
      await waitUntil(() => fake.runs.some((run) => run.line === "echo B"));
      fake.release();
      await runB;
      expect(fake.brings.map((brought) => brought.place)).toEqual([0, 0]);
      expect(fake.runs.map((run) => run.tree)).toEqual([
        "/node/linux/place-0",
        "/node/linux/place-0",
      ]);
    } finally {
      fake.release();
      store.close();
    }
  });

  test("two places never share a tree", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(2, "linux"),
      checks: ["echo check"],
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    fake.hold = true;
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "a", "echo A");
      prepare(projects, "b", "echo B");
      const runA = projects.runChecks("a");
      const runB = projects.runChecks("b");
      await waitUntil(() => fake.runs.length === 2);
      expect(new Set(fake.runs.map((run) => run.tree)).size).toBe(2);
      expect(fake.brings.map((brought) => brought.place).sort()).toEqual([0, 1]);
      fake.release();
      await Promise.all([runA, runB]);
    } finally {
      fake.release();
      store.close();
    }
  });

  test("closing, replying, a command limit, a stall and a dropped connection end the run and give the place back", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: ["echo check"],
      commandTimeoutSecs: 30,
      stallSecs: 4,
    });
    writeNode(home, linuxNode());
    const clock = manualClock();
    const fake = new FakeNodes();
    fake.hold = true;
    fake.output = "";
    const { store, projects } = openRepo(root, repo, home, fake, clock);
    try {
      prepare(projects, "close", "echo close");
      const closing = projects.runChecks("close");
      await waitUntil(() => fake.runs.length === 1);
      projects.tasks.close("close");
      await closing;
      expect(fake.runs[0]?.aborted).toBe(true);

      prepare(projects, "reply", "echo reply");
      const replying = projects.runChecks("reply");
      await waitUntil(() => fake.runs.length === 2);
      projects.tasks.reply("reply", "change it");
      await replying;
      expect(fake.runs[1]?.aborted).toBe(true);

      let load = 20;
      notCodeTestHooks.load = () => ({ load1: load, cores: 10 });
      prepare(projects, "limit", "echo limit");
      const limited = projects.runChecks("limit");
      await waitUntil(() => clock.timers.some((timer) => timer.live && timer.ms === 30000) && fake.runs.length === 3);
      clock.fireTimeoutsOf(30000);
      await waitUntil(
        () =>
          store.get("task-check-wait", "limit") !== undefined &&
          clock.timers.some((timer) => timer.live && timer.ms === LOAD_POLL_MS),
      );
      expect(fake.runs[2]?.ended).toBe(true);
      load = 2;
      clock.fireTimeoutsOf(LOAD_POLL_MS);
      await waitUntil(() => fake.runs.length === 4);
      await waitUntil(() => clock.timers.some((timer) => timer.live && timer.ms === 30000));
      clock.fireTimeoutsOf(30000);
      const limitedTask = await limited;
      expect(limitedTask.state).toBe("pending");
      expect(limitedTask.reason).toContain("stopped after 30s");
      expect(fake.runs[3]?.ended).toBe(true);

      prepare(projects, "stall", "echo stall");
      const stalling = projects.runChecks("stall");
      await waitUntil(() => clock.timers.some((timer) => timer.live && timer.ms === 4000) && fake.runs.length === 5);
      clock.fireTimeoutsOf(4000);
      const stalledTask = await stalling;
      expect(fake.runs[4]?.ended).toBe(true);
      expect(stalledTask.lastFailure).toContain("wrote nothing");
    } finally {
      notCodeTestHooks.load = undefined;
      fake.release();
      store.close();
    }
  });

  test("a dropped connection ends the run and does not run it here", async () => {
    const local = await tempRoot();
    const marker = join(local, "ran-locally");
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: [`touch '${marker}'`],
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    const dropping: WorkerNodeHost = {
      open: (node) => {
        const session = fake.open(node);
        return {
          ...session,
          run: () => Promise.resolve({ exitCode: 255, signal: null, dropped: true }),
        };
      },
    };
    const { store, projects } = openRepo(root, repo, home, dropping);
    try {
      prepare(projects, "a", `touch '${marker}'`);
      const task = await projects.runChecks("a");
      expect(existsSync(marker)).toBe(false);
      expect(task.lastFailure).toBe(workerNodeDoesNotAnswer("linux"));
    } finally {
      store.close();
    }
  });

  test("an unreachable node waits, then starts when it answers, and never runs here", async () => {
    const local = await tempRoot();
    const marker = join(local, "ran-locally");
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: [`touch '${marker}'`],
    });
    writeNode(home, linuxNode());
    const clock = manualClock();
    const fake = new FakeNodes();
    fake.probe = { ok: false, kind: "unreachable" };
    const { store, projects } = openRepo(root, repo, home, fake, clock);
    try {
      prepare(projects, "a", `touch '${marker}'`);
      const running = projects.runChecks("a");
      await waitUntil(() => projects.tasks.get("a")?.reason === workerNodeDoesNotAnswer("linux"));
      expect(existsSync(marker)).toBe(false);
      expect(fake.runs).toHaveLength(0);
      fake.probe = { ok: false, kind: "folder" };
      await waitUntil(() => clock.pending > 0);
      clock.fireTimeoutsOf(WORKER_NODE_LOOK_AGAIN_MS);
      await waitUntil(() => projects.tasks.get("a")?.reason === workerNodeHasNoFolder("linux"));
      fake.probe = { ok: false, kind: "bun" };
      await waitUntil(() => clock.pending > 0);
      clock.fireTimeoutsOf(WORKER_NODE_LOOK_AGAIN_MS);
      await waitUntil(() => projects.tasks.get("a")?.reason === workerNodeHasNoBun("linux"));
      expect(existsSync(marker)).toBe(false);
      fake.probe = { ok: true };
      await waitUntil(() => clock.pending > 0);
      clock.fireTimeoutsOf(WORKER_NODE_LOOK_AGAIN_MS);
      const task = await running;
      expect(existsSync(marker)).toBe(false);
      expect(fake.runs).toHaveLength(1);
      expect(task.lastFailure).toBeUndefined();
    } finally {
      store.close();
    }
  });

  test("a command given twice with two queues runs once on the node and once here", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "local",
      queues: {
        default: { agents: ["fake"], places: 10 },
        local: { places: 1 },
        checks: { places: 1, workerNode: "linux" },
      },
    });
    const marker = join(root, "local-runs");
    const command = `echo run >> '${marker}'`;
    writeFileSync(
      projectSettingsPath(repo),
      JSON.stringify({
        remote: null,
        checksQueue: "local",
        queues: {
          default: { agents: ["fake"], places: 10 },
          local: { places: 1 },
          checks: { places: 1, workerNode: "linux" },
        },
        checks: [{ run: command, queue: "checks" }, command],
      }),
    );
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      projects.openTask({
        id: "a",
        owner: OWNER,
        opener: OPENER,
        message: "do a",
        rules: { queue: "default", checks: [command, command], doneBy: "checks" },
      });
      projects.tasks.start("a");
      const ensured = projects.ensureWorktree("a");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      writeFileSync(join(ensured.path, "a.txt"), "a\n");
      git(ensured.path, ["add", "a.txt"]);
      git(ensured.path, ["commit", "-qm", "a"]);
      projects.tasks.finishWork("a");
      const task = await projects.runChecks("a");
      expect(task.lastFailure).toBeUndefined();
      expect(fake.runs.map((run) => run.line)).toEqual([command]);
      expect(readFileSync(marker, "utf8")).toBe("run\n");
    } finally {
      store.close();
    }
  });

  test("a changed home setting applies to the next run", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: ["echo check"],
    });
    writeNode(home, linuxNode("first-host"));
    const fake = new FakeNodes();
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "a", "echo one");
      await projects.runChecks("a");
      expect(fake.opened[0]?.ssh).toBe("first-host");
      writeNode(home, linuxNode("second-host"));
      prepare(projects, "b", "echo two");
      await projects.runChecks("b");
      expect(fake.opened.at(-1)?.ssh).toBe("second-host");
    } finally {
      store.close();
    }
  });

  test("a queue without a worker node still runs on this machine", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1),
      checks: ["echo local"],
    });
    const marker = join(root, "local-ran");
    writeFileSync(
      projectSettingsPath(repo),
      JSON.stringify({
        remote: null,
        checksQueue: "checks",
        queues: queues(1),
        checks: [`touch '${marker}'`],
      }),
    );
    const fake = new FakeNodes();
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "a", `touch '${marker}'`);
      await projects.runChecks("a");
      expect(existsSync(marker)).toBe(true);
      expect(fake.opened).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  test("a merge's check runs on the node, before a task's check, and main is not written there", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: ["echo merged"],
      mergedCheck: { commands: ["echo merged"], batch: 1 },
      doneBy: "checks",
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    fake.hold = true;
    const { store, projects } = openRepo(root, repo, home, fake);
    try {
      prepare(projects, "m", "echo merged");
      fake.hold = false;
      const checked = await projects.runChecks("m");
      expect(checked).toMatchObject({ state: "working", step: "merge" });
      fake.hold = true;
      prepare(projects, "a", "echo A");
      prepare(projects, "b", "echo B");
      const runA = projects.runChecks("a");
      await waitUntil(() => fake.runs.some((run) => run.line === "echo A"));
      const runB = projects.runChecks("b");
      await waitUntil(() => projects.tasks.get("b")?.reason === 'queue "checks" is full');
      const merging = projects.runMerge("m");
      await waitUntil(() => projects.tasks.get("m")?.reason === 'queue "checks" is full');
      const before = fake.runs.length;
      fake.release();
      await runA;
      await waitUntil(() => fake.runs.length > before);
      expect(fake.runs[before]?.line).toBe("echo merged");
      expect(fake.runs.slice(before).some((run) => run.line === "echo B")).toBe(false);
      fake.hold = false;
      fake.release();
      await Promise.all([runB, merging]);
      expect(fake.runs.slice(before).map((run) => run.line)).toEqual(["echo merged", "echo B"]);
      expect(git(repo, ["branch", "--show-current"])).toBe("main");
    } finally {
      fake.release();
      store.close();
    }
  });

  test("the server stopping ends the run and gives the place back", async () => {
    const { root, repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
      checks: ["echo check"],
      doneBy: "checks",
    });
    writeNode(home, linuxNode());
    const fake = new FakeNodes();
    fake.hold = true;
    const store = openStore({ path: join(root, "store.sqlite") });
    const adapter = new FakeAdapter("fake");
    const runner = openRunner({
      store,
      adapters: [adapter],
      agents: { agents: { fake: { sessions: 2, wallTimeSecs: 600, stallSecs: 600 } } },
      projects: [{ id: "p1", path: repo }],
      home,
      nodes: fake,
      watchOptions: { follow: false },
    });
    try {
      const projects = runner.served[0]?.projects;
      if (projects === undefined) throw new Error("no project");
      projects.openTask({
        id: "s",
        owner: OWNER,
        opener: OPENER,
        message: "do s",
        rules: { queue: "default", checks: ["echo stop"], doneBy: "checks" },
      });
      await waitUntil(() => adapter.lastSession !== undefined);
      const session = adapter.lastSession;
      if (session === undefined) throw new Error("no session");
      const ensured = projects.ensureWorktree("s");
      if (ensured.kind !== "ready") throw new Error(ensured.message);
      writeFileSync(join(ensured.path, "s.txt"), "s\n");
      git(ensured.path, ["add", "s.txt"]);
      git(ensured.path, ["commit", "-qm", "s"]);
      session.end("done");
      await waitUntil(() => fake.runs.some((run) => run.line === "echo stop"));
      await runner.stop();
      expect(fake.runs.some((run) => run.line === "echo stop" && run.aborted)).toBe(true);
    } finally {
      fake.release();
      store.close();
    }
  });

  test("the run script puts bun's directory on PATH", () => {
    const script = placeRunScript({
      tree: "/var/operad-checks/place-0",
      pgid: "/var/operad-checks/place-0.pgid",
      bun: "/opt/bun/bin/bun",
      line: "echo hi",
    });
    expect(script).toContain(`dirname '/opt/bun/bin/bun'`);
    expect(script).toContain("echo hi");
    expect(script).toContain("kill -TERM -");
  });
});

describe("doctor and a worker node", () => {
  test("doctor says whether the worker node answers and which queues use it", async () => {
    const { repo, home } = await makeRepo({
      checksQueue: "checks",
      queues: queues(1, "linux"),
    });
    writeNode(home, linuxNode());
    mkdirSync(join(home, "projects"), { recursive: true });
    writeFileSync(
      join(home, "projects.json"),
      JSON.stringify({ projects: { p1: { path: repo } } }),
    );
    const host: ServiceHost = {
      platform: "linux",
      uid: 1,
      userHome: "/nowhere",
      run: () => Promise.resolve({ code: 3, out: "inactive\n" }),
      write: () => undefined,
      remove: () => undefined,
      exists: () => false,
    };
    const options = (probe: NodeProbe): DoctorOptions => ({
      home,
      port: 8766,
      service: { platform: "linux", label: "l", program: ["bun"], home, port: 8766, path: "" },
      host,
      path: "",
      portFree: () => Promise.resolve(true),
      nodeProbe: () => Promise.resolve(probe),
    });
    const answering = await runDoctor(options({ ok: true }));
    const line = answering.find((item) => item.check === "worker node linux");
    expect(line).toMatchObject({
      ok: true,
      detail: 'answers; project p1 queue "checks"',
    });
    const down = await runDoctor(options({ ok: false, kind: "unreachable" }));
    expect(down.find((item) => item.check === "worker node linux")).toMatchObject({
      ok: false,
      detail: 'does not answer; project p1 queue "checks"',
    });
    writeFileSync(join(home, "worker-nodes.json"), JSON.stringify({ nodes: [] }));
    const missing = await runDoctor(options({ ok: true }));
    const project = missing.find((item) => item.check === "project p1");
    expect(project?.ok).toBe(false);
    expect(project?.detail).toBe(unknownWorkerNodeReason("checks", "linux"));
  });
});
