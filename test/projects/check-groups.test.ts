import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  distinctChecks,
  entryLogger,
  MAX_OPEN_LINE,
  groupChecks,
  groupWaitHooks,
  runPlacedChecks,
  projectSettingsView,
  validateProjectSettings,
  workerNodeDoesNotAnswer,
  WORKER_NODE_LOOK_AGAIN_MS,
  type NodeProbe,
  type ResolvedProjectSettings,
  type WorkerNode,
  type WorkerNodeHost,
  type WorkerNodeSession,
} from "../../src/index.ts";
import { cleanupTempRoots, manualClock, tempRoot, waitUntil } from "../support.ts";

afterAll(cleanupTempRoots);

function settingsOf(extra: Record<string, unknown>): ResolvedProjectSettings {
  return validateProjectSettings({
    remote: null,
    defaultQueue: "pi",
    queues: {
      pi: { agents: ["fake"], places: 1 },
      mac: { places: 1 },
      linux: { places: 1, workerNode: "linux" },
    },
    checksQueue: "mac",
    ...extra,
  });
}

interface NodeRun {
  readonly line: string;
  readonly tree: string;
  aborted: boolean;
  ended: boolean;
}

/** A fake node: each line is answered by `answer`, or held until released or aborted. */
class FakeNode implements WorkerNodeHost {
  probe: NodeProbe = { ok: true };
  hold = false;
  /** A held run that was aborted ends only when `finishAborted` is called. */
  holdAbort = false;
  private readonly aborted: (() => void)[] = [];
  readonly runs: NodeRun[] = [];
  answer: (line: string) => { readonly output: string; readonly exitCode: number } = () => ({
    output: "",
    exitCode: 0,
  });
  private readonly waiting: (() => void)[] = [];

  open(node: WorkerNode): WorkerNodeSession {
    return {
      probe: () => Promise.resolve(this.probe),
      bring: (request) =>
        Promise.resolve({ ok: true, tree: `/node/${node.name}/place-${request.place}` }),
      run: (request) => {
        const run: NodeRun = { line: request.line, tree: request.tree, aborted: false, ended: false };
        this.runs.push(run);
        const step = this.answer(request.line);
        if (step.output.length > 0) request.onOutput(step.output);
        const finish = (): { exitCode: number | null; signal: string | null; dropped: false } => {
          run.ended = true;
          run.aborted = request.signal.aborted;
          return request.signal.aborted
            ? { exitCode: null, signal: "SIGTERM", dropped: false }
            : { exitCode: step.exitCode, signal: null, dropped: false };
        };
        if (!this.hold) return Promise.resolve(finish());
        return new Promise((resolve) => {
          const done = (): void => {
            if (this.holdAbort && request.signal.aborted) {
              run.aborted = true;
              this.aborted.push(() => resolve(finish()));
            } else resolve(finish());
          };
          this.waiting.push(done);
          if (request.signal.aborted) done();
          else request.signal.addEventListener("abort", done, { once: true });
        });
      },
    };
  }

  finishAborted(): void {
    for (const end of this.aborted.splice(0)) end();
  }

  release(): void {
    for (const done of this.waiting.splice(0)) done();
  }
}

async function setup(): Promise<{ home: string; tree: string; logs: string }> {
  const root = await tempRoot();
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, "worker-nodes.json"),
    JSON.stringify({
      nodes: [{ name: "linux", ssh: "linux-host", folder: "/var/checks", bun: "/opt/bun/bin/bun" }],
    }),
  );
  const tree = join(root, "tree");
  mkdirSync(tree, { recursive: true });
  return { home, tree, logs: join(root, "logs") };
}

function options(
  where: Awaited<ReturnType<typeof setup>>,
  settings: ResolvedProjectSettings,
  nodes: WorkerNodeHost,
  signal: AbortSignal = new AbortController().signal,
) {
  const commands = settings.checks;
  return {
    settings,
    home: where.home,
    projectPath: where.tree,
    repository: where.tree,
    commit: "abc",
    kind: "task" as const,
    takesPlace: true,
    localTree: where.tree,
    commands,
    prepare: [] as readonly string[],
    signal,
    nodes,
    logDirectory: where.logs,
    logName: "check",
    timeoutSecs: 60,
    check: {},
  };
}

describe("groupChecks", () => {
  test("sorts entries by queue in order of first appearance; an entry with none takes the checks queue", () => {
    const settings = settingsOf({});
    const groups = groupChecks(
      ["a", { run: "b", queue: "linux" }, { run: "c", queue: "mac" }, { run: "d", queue: "linux" }],
      settings,
    );
    expect(groups.map((group) => [group.queue, group.numbers])).toEqual([
      ["mac", [1, 3]],
      ["linux", [2, 4]],
    ]);
  });

  test("no entries make one empty group", () => {
    expect(groupChecks([], { checksQueue: "mac" })).toEqual([
      { queue: "mac", commands: [], numbers: [] },
    ]);
  });
});

describe("a check's entries name queues", () => {
  test("the settings read the queue of an entry, and refuse an unknown queue or one with agents", () => {
    const read = settingsOf({ checks: [{ run: "x", queue: "linux" }, "y"] });
    expect(read.checks[0]).toEqual({ run: "x", queue: "linux" });
    expect(() => settingsOf({ checks: [{ run: "x", queue: "nope" }] })).toThrow("nope");
    expect(() => settingsOf({ checks: [{ run: "x", queue: "pi" }] })).toThrow("agents");
    expect(() => settingsOf({ mergedCheck: { commands: [{ run: "x", queue: "pi" }] } })).toThrow(
      "mergedCheck.commands[0].queue",
    );
  });

  test("read_project_settings shows the queue of an entry, in checks and in the merged check", () => {
    const view = projectSettingsView(
      settingsOf({
        checks: [{ run: "x", queue: "linux" }],
        mergedCheck: { commands: [{ run: "y", queue: "linux" }] },
      }),
    );
    expect(view.checks).toEqual([{ run: "x", queue: "linux" }]);
    expect(view.merged_check.commands).toEqual([{ run: "y", queue: "linux" }]);
  });

  test("an entry runs on its queue's machine, the others here, and the check passes when all passed", async () => {
    const where = await setup();
    const settings = settingsOf({
      checks: ["echo local-out", { run: "echo node-out", queue: "linux" }],
    });
    const node = new FakeNode();
    node.answer = (line) => ({ output: `${line}\n`, exitCode: 0 });
    const result = await runPlacedChecks(options(where, settings, node));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome.passed).toBe(true);
    expect(node.runs.map((run) => run.line)).toEqual(["echo node-out"]);
    expect(node.runs[0]?.tree).toBe("/node/linux/place-0");
    const log = readFileSync(result.outcome.log, "utf8");
    expect(log).toContain("[1] local-out");
    expect(log).toContain("[2] echo node-out");
    // One log: nothing else is left in the folder but it and the prepare log.
    expect(readdirSync(where.logs).sort()).toEqual(["check-prepare.log", "check.log"]);
  });

  test("an entry that fails fails the check, and the entry still going is stopped on its node", async () => {
    const where = await setup();
    const settings = settingsOf({
      checks: ["exit 3", { run: "sleep-on-node", queue: "linux" }],
    });
    const node = new FakeNode();
    node.hold = true;
    const result = await runPlacedChecks(options(where, settings, node));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome.passed).toBe(false);
    expect(result.outcome.reason).toBe("the command exited 3");
    await waitUntil(() => node.runs.every((run) => run.ended));
    expect(node.runs[0]?.aborted).toBe(true);
  });

  test("a node that does not answer holds its entry, says so, and never runs it here; the other entry goes on", async () => {
    const where = await setup();
    const marker = join(where.tree, "ran-here");
    const settings = settingsOf({
      checks: [`touch '${marker}.local'`, { run: `touch '${marker}.node'`, queue: "linux" }],
    });
    const node = new FakeNode();
    node.probe = { ok: false, kind: "unreachable" };
    const clock = manualClock();
    const said: string[] = [];
    const events: string[] = [];
    const running = runPlacedChecks({
      ...options(where, settings, node),
      timerClock: clock,
      wait: {
        onWait: (reason) => {
          said.push(reason);
          events.push("wait");
        },
        onStart: () => events.push("start"),
      },
    });
    await waitUntil(() => existsSync(`${marker}.local`));
    await waitUntil(() => said.includes(workerNodeDoesNotAnswer("linux")));
    expect(existsSync(`${marker}.node`)).toBe(false);
    node.probe = { ok: true };
    await waitUntil(() => clock.pending > 0);
    clock.fireTimeoutsOf(WORKER_NODE_LOOK_AGAIN_MS);
    const result = await running;
    expect(result.kind).toBe("ran");
    expect(existsSync(`${marker}.node`)).toBe(false);
    expect(node.runs).toHaveLength(1);
    // The wait ends with a start: nothing is left saying the check waits.
    expect(events.at(-1)).toBe("start");
  });

  test("a held entry here does not keep the node's entry from starting and ending", async () => {
    const where = await setup();
    const fifo = join(where.tree, "hold");
    Bun.spawnSync({ cmd: ["mkfifo", fifo] });
    const settings = settingsOf({
      checks: [`cat '${fifo}' > /dev/null`, { run: "on-node", queue: "linux" }],
    });
    const node = new FakeNode();
    const running = runPlacedChecks(options(where, settings, node));
    await waitUntil(() => node.runs.length === 1 && node.runs[0]?.ended === true);
    // The local entry is still held while the node's entry has ended.
    writeFileSync(fifo, "go\n");
    const result = await running;
    expect(result.kind).toBe("ran");
    expect(result.kind === "ran" && result.outcome.passed).toBe(true);
  });

  test("a held entry on the node does not keep the local entry from running", async () => {
    const where = await setup();
    const marker = join(where.tree, "ran-here");
    const settings = settingsOf({
      checks: [`touch '${marker}'`, { run: "held-on-node", queue: "linux" }],
    });
    const node = new FakeNode();
    node.hold = true;
    const running = runPlacedChecks(options(where, settings, node));
    await waitUntil(() => node.runs.length === 1 && existsSync(marker));
    expect(node.runs[0]?.ended).toBe(false);
    node.release();
    const result = await running;
    expect(result.kind === "ran" && result.outcome.passed).toBe(true);
  });

  test("two queues on one worker node do not wait for each other", async () => {
    const where = await setup();
    const settings = settingsOf({
      queues: {
        pi: { agents: ["fake"], places: 1 },
        mac: { places: 1 },
        linux: { places: 1, workerNode: "linux" },
        linux2: { places: 1, workerNode: "linux" },
      },
      checks: [
        { run: "first-on-node", queue: "linux" },
        { run: "second-on-node", queue: "linux2" },
      ],
    });
    const node = new FakeNode();
    node.hold = true;
    const running = runPlacedChecks(options(where, settings, node));
    // Both are on the node at once, each in its own place's tree.
    await waitUntil(() => node.runs.length === 2);
    expect(node.runs.map((run) => run.ended)).toEqual([false, false]);
    node.release();
    const result = await running;
    expect(result.kind === "ran" && result.outcome.passed).toBe(true);
  });

  test("a group that throws stops the others, and the check returns only when they have ended", async () => {
    const where = await setup();
    writeFileSync(
      join(where.home, "worker-nodes.json"),
      JSON.stringify({
        nodes: [
          { name: "linux", ssh: "linux-host", folder: "/var/checks", bun: "/opt/bun/bin/bun" },
          { name: "boom", ssh: "boom-host", folder: "/var/checks", bun: "/opt/bun/bin/bun" },
        ],
      }),
    );
    const settings = settingsOf({
      queues: {
        pi: { agents: ["fake"], places: 1 },
        mac: { places: 1 },
        linux: { places: 1, workerNode: "linux" },
        boom: { places: 1, workerNode: "boom" },
      },
      checks: [
        { run: "held-on-node", queue: "linux" },
        { run: "never-starts", queue: "boom" },
      ],
    });
    const node = new FakeNode();
    node.hold = true;
    node.holdAbort = true;
    const host: WorkerNodeHost = {
      open: (named) => {
        const session = node.open(named);
        if (named.name !== "boom") return session;
        return {
          ...session,
          // Breaks once the other entry is running on its node.
          bring: async () => {
            await waitUntil(() => node.runs.length === 1);
            throw new Error("the node broke");
          },
        };
      },
    };
    let settled = false;
    const running = runPlacedChecks(options(where, settings, host)).then(
      () => "returned",
      (error: unknown) => (error instanceof Error ? error.message : "other"),
    ).finally(() => {
      settled = true;
    });
    await waitUntil(() => node.runs[0]?.aborted === true);
    // The held entry has been told to stop but has not ended: the check waits for it.
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    node.finishAborted();
    expect(await running).toBe("the node broke");
    expect(node.runs[0]?.ended).toBe(true);
  });

  test("a write to the shared log that fails fails the entry's flush", async () => {
    const own = { path: "/own.log", write: () => Promise.resolve("/own.log"), cap: () => Promise.resolve(0) };
    const shared = {
      path: "/shared.log",
      write: () => Promise.reject(new Error("the log is full")),
      cap: () => Promise.resolve(0),
    };
    const logger = entryLogger(shared, own);
    logger.setEntry(1);
    await logger.write("one line\n");
    await expect(logger.flush()).rejects.toThrow("the log is full");
    // The line left open is written and fails the same way.
    const second = entryLogger(shared, own);
    second.setEntry(2);
    await second.write("no newline");
    await expect(second.flush()).rejects.toThrow("the log is full");
  });

  test("sustained output keeps no settled write of the shared log", async () => {
    const lines: string[] = [];
    const own = { path: "/own.log", write: () => Promise.resolve("/own.log"), cap: () => Promise.resolve(0) };
    const shared = {
      path: "/shared.log",
      write: async (text: string) => {
        await Promise.resolve();
        lines.push(text);
        return "/shared.log";
      },
      cap: () => Promise.resolve(0),
    };
    const logger = entryLogger(shared, own);
    logger.setEntry(2);
    let most = 0;
    for (let index = 0; index < 5_000; index += 1) {
      await logger.write(`line ${index}\n`);
      await new Promise((resolve) => setImmediate(resolve));
      most = Math.max(most, logger.pendingWrites());
    }
    expect(most).toBeLessThan(5);
    await logger.flush();
    expect(logger.pendingWrites()).toBe(0);
    expect(lines).toHaveLength(5_000);
    expect(lines[4_999]).toBe("[2] line 4999\n");
  });

  test("a very long line is written out in parts, each with its entry's label", async () => {
    const lines: string[] = [];
    const own = { path: "/own.log", write: () => Promise.resolve("/own.log"), cap: () => Promise.resolve(0) };
    const shared = {
      path: "/shared.log",
      write: (text: string) => {
        lines.push(text);
        return Promise.resolve("/shared.log");
      },
      cap: () => Promise.resolve(0),
    };
    const logger = entryLogger(shared, own);
    logger.setEntry(3);
    const long = "x".repeat(MAX_OPEN_LINE * 2 + 10);
    // The text arrives in pieces and never has an end.
    for (let at = 0; at < long.length; at += 1_000) await logger.write(long.slice(at, at + 1_000));
    const before = lines.join("");
    expect(before.length).toBeGreaterThan(0);
    for (const part of lines.join("").split("\n").filter((part) => part.length > 0)) {
      expect(part.startsWith("[3] ")).toBe(true);
      expect(part.length).toBeLessThanOrEqual(MAX_OPEN_LINE + 4);
    }
    await logger.flush();
    const written = lines.join("").split("\n").filter((part) => part.length > 0);
    expect(written.map((part) => part.slice(4)).join("")).toBe(long);
    expect(written.length).toBe(3);
  });

  test("a stop ends every entry, the process on the node too", async () => {
    const where = await setup();
    const settings = settingsOf({
      checks: ["sleep 30", { run: "held-on-node", queue: "linux" }],
    });
    const node = new FakeNode();
    node.hold = true;
    const stop = new AbortController();
    const running = runPlacedChecks(options(where, settings, node, stop.signal));
    await waitUntil(() => node.runs.length === 1);
    stop.abort();
    expect((await running).kind).toBe("cancelled");
    expect(node.runs[0]?.aborted).toBe(true);
  });

  test("the rerun of a failed test runs on the machine of its entry", async () => {
    const where = await setup();
    const settings = settingsOf({
      checks: [
        "true",
        {
          run: "suite",
          queue: "linux",
          failed: { match: "^\\(fail\\) (.+)$", rerun: "suite --only {name}", max: 5 },
        },
      ],
    });
    const node = new FakeNode();
    node.answer = (line) =>
      line === "suite" ? { output: "(fail) one\n", exitCode: 1 } : { output: "", exitCode: 0 };
    const result = await runPlacedChecks(options(where, settings, node));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(result.outcome.passed).toBe(true);
    expect(node.runs.map((run) => run.line)).toEqual(["suite", "suite --only 'one'"]);
    expect(result.outcome.passedOnRerun).toEqual(["one"]);
  });

  test("entries that name no queue keep one log as before", async () => {
    const where = await setup();
    const settings = settingsOf({ checks: ["echo a", "echo b"] });
    const result = await runPlacedChecks(options(where, settings, new FakeNode()));
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;
    expect(readFileSync(result.outcome.log, "utf8")).toBe("a\nb\n");
  });
});

describe("the merged check's entries", () => {
  test("the same command in another queue is its own entry; with the same queue it runs once", () => {
    const task = ["bun test", { run: "bun test", queue: "linux" }, "bun test"] as const;
    const merged = [{ run: "bun test", queue: "linux" }, "bun test", "lint"] as const;
    expect(distinctChecks([task, merged])).toEqual([
      "bun test",
      { run: "bun test", queue: "linux" },
      "bun test",
      "lint",
    ]);
    expect(distinctChecks([task, task])).toEqual([...task]);
    // The same command and queue with another rerun rule is the same entry: the first one stays.
    const rule = (max: number) => ({ match: "^(.+)$", rerun: "bun test {name}", max });
    expect(
      distinctChecks([
        [{ run: "bun test", queue: "linux", failed: rule(5) }],
        [{ run: "bun test", queue: "linux", failed: rule(2) }, "bun test"],
      ]),
    ).toEqual([{ run: "bun test", queue: "linux", failed: rule(5) }, "bun test"]);
    // A task's plain command and the merged check's same command in a queue are two entries.
    expect(distinctChecks([["bun test"], [{ run: "bun test", queue: "linux" }]])).toEqual([
      "bun test",
      { run: "bun test", queue: "linux" },
    ]);
  });
});

describe("the wait of a check with two entries", () => {
  test("says why while any entry waits, and starts only when none waits", () => {
    const events: string[] = [];
    const [first, second] = groupWaitHooks(
      { onWait: (reason) => events.push(`wait ${reason}`), onStart: () => events.push("start") },
      2,
    );
    second?.onWait?.("node");
    first?.onStart?.();
    second?.onStart?.();
    expect(events).toEqual(["wait node", "wait node", "start"]);
  });
});
