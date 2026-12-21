import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  enterStep,
  markerEnv,
  parseEnvColumn,
  readProcessTable,
  StepTracker,
  type ProcessRow,
  reapStale,
  reapStep,
  runLine,
  withStepMarker,
  type StepMarker,
  type StepLogger,
} from "../../src/platform/index.ts";
import {
  alive,
  checkedPid,
  cleanupTempRoots,
  tempRoot,
  waitForFile,
  waitForGone,
} from "../support.ts";
import { holdLine } from "../fixtures/wait-line.ts";

afterAll(cleanupTempRoots);

const started: ChildProcess[] = [];

afterEach(() => {
  // Only processes this test file started.
  for (const child of started.splice(0)) child.kill("SIGKILL");
});

/** A long-lived process we started with the given extra environment. */
function bystander(env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, ["-e", IDLE], {
    env: { ...process.env, ...env },
    stdio: "ignore",
  });
  started.push(child);
  return child;
}

// The idle process is the runtime itself: macOS withholds the environment of
// Apple's own binaries (sleep, sh, bash, zsh), so a test of the marker needs
// a process whose environment the system shows.
const IDLE = "setTimeout(() => {}, 300000)";
const DETACH = `"${process.execPath}" -e "const c=require('child_process').spawn(process.execPath,['-e','${IDLE}'],{detached:true,stdio:'ignore'});c.unref();console.log(c.pid)"`;

function stepLogger(root: string, runId: string): StepLogger {
  const path = join(root, "store", "logs", "leaver", "runs", runId, "run.log");
  return {
    path,
    async write(text: string): Promise<string> {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, text.endsWith("\n") ? text : `${text}\n`, "utf8");
      return path;
    },
  };
}

async function stepWith(line: string, runId: string, root: string, home: string) {
  const step: StepMarker = { runId, step: "leaver/run", home };
  const leave = enterStep(step);
  const logger = stepLogger(root, runId);
  let outcome;
  try {
    outcome = await withStepMarker(step, () =>
      runLine({ line, cwd: root, signal: new AbortController().signal }),
    );
  } finally {
    if (leave()) await reapStep(step, logger);
  }
  return { result: "ok", data: { tail: [...outcome.tail] } };
}

/** The pid the step command printed first, read through the checked parser. */
function stepPid(outcome: { readonly data: { readonly tail: readonly string[] } }): number {
  return checkedPid(outcome.data.tail[0], "the step command output");
}

function zombieChildren(ppid: number): number[] {
  const uid = String(process.getuid?.() ?? "");
  const who = uid === "" ? ["-x"] : ["-U", uid];
  const ps = Bun.spawnSync(["ps", ...who, "-ww", "-o", "pid=,ppid=,stat=,command="]);
  const found: number[] = [];
  for (const line of ps.stdout.toString().split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s/.exec(line);
    if (match === null || match[2] !== String(ppid)) continue;
    if ((match[3] ?? "").startsWith("Z")) {
      found.push(checkedPid(match[1], "the ps zombie pid"));
    }
  }
  return found;
}

/** Resolves with the pid of a zombie child of `ppid`, once there is one. */
async function waitForZombie(ppid: number): Promise<number> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const [pid] = zombieChildren(ppid);
    if (pid !== undefined) return pid;
    if (Date.now() >= deadline) throw new Error(`no zombie child of ${ppid}`);
    // No event announces a process that ends; the table is the only source.
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function marker(runId: string, home: string): StepMarker {
  return { runId, step: "leaver/run", home };
}

describe("what a step leaves behind", () => {
  test("a detached loop in a new process group is gone when the step ends", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const outcome = await stepWith(DETACH, "run-1", root, home);
    const pid = stepPid(outcome);
    await waitForGone(pid);
    const log = readFileSync(
      join(root, "store", "logs", "leaver", "runs", "run-1", "run.log"),
      "utf8",
    );
    expect(log).toContain("stopping 1 process it left running");
    expect(log).toContain(`${pid}: `);
  });

  test("a process of another run, and one with no marker, are not touched", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const other = bystander(markerEnv(marker("run-other", home)));
    const plain = bystander({});
    const outcome = await stepWith(DETACH, "run-2", root, home);
    await waitForGone(stepPid(outcome));
    expect(other.exitCode).toBeNull();
    expect(plain.exitCode).toBeNull();
    expect(alive(checkedPid(other.pid, "the other-run bystander"))).toBe(true);
    expect(alive(checkedPid(plain.pid, "the plain bystander"))).toBe(true);
  });

  test("a process of the same run and step in another home is not touched", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const elsewhere = bystander(markerEnv(marker("run-3", join(root, "other-home"))));
    const outcome = await stepWith(DETACH, "run-3", root, home);
    await waitForGone(stepPid(outcome));
    expect(alive(checkedPid(elsewhere.pid, "the other-home bystander"))).toBe(true);
  });

  test("a step that leaves nothing writes nothing to its log", async () => {
    const root = await tempRoot();
    const outcome = await stepWith("echo hi", "run-4", root, join(root, "home"));
    expect(outcome.result).toBe("ok");
    expect(() => stepPid(outcome)).toThrow("the step command output");
    expect(
      await Bun.file(join(root, "store", "logs", "leaver", "runs", "run-4", "run.log")).exists(),
    ).toBe(false);
  });

  test("a process that ended and waits to be reaped is not in the table", async () => {
    // The shell's background `sleep` ends at once, then the shell execs a sleep
    // that never reaps it: the ended child is a zombie while the keeper lives.
    const keeper = spawn("/bin/sh", ["-c", "sleep 0.2 & exec sleep 20"], { stdio: "ignore" });
    started.push(keeper);
    const keeperPid = checkedPid(keeper.pid, "the keeper process");
    const dead = await waitForZombie(keeperPid);
    const rows = await readProcessTable();
    // The keeper is live and in the table, so the read worked; its child, which
    // runs nothing and cannot be stopped, is not there to be swept.
    expect(rows.some((row) => row.pid === keeperPid)).toBe(true);
    expect(rows.some((row) => row.pid === dead)).toBe(false);
  });

  test("of two steps with one marker at once, only the last to end sweeps", () => {
    const one = marker("run-5", "/home");
    const first = enterStep(one);
    const second = enterStep(one);
    expect(first()).toBe(false);
    expect(second()).toBe(true);
    expect(enterStep(one)()).toBe(true);
  });

  test("loops a command's shell left in the background are stopped, though the system hides their environment", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const pids = join(root, "pids");
    // What a coding agent's Bash tool does: its own process starts a shell in a
    // process group of its own; the shell starts loops in the background and
    // ends a few tens of milliseconds later, so the loops move to init. Nothing
    // waits for the step to look: the step watches the processes itself, as it runs.
    writeFileSync(
      join(root, "tool.sh"),
      `for k in 1 2 3; do ( ${holdLine(root)} ) & echo $! >> "${pids}"; done\nsleep 0.05\n`,
    );
    writeFileSync(
      join(root, "agent.js"),
      `require("child_process").spawn("/bin/sh", [${JSON.stringify(join(root, "tool.sh"))}], { detached: true, stdio: "ignore" });\n`,
    );
    await stepWith(`"${process.execPath}" "${join(root, "agent.js")}"`, "run-6", root, home);
    const loops = readFileSync(pids, "utf8")
      .trim()
      .split("\n")
      .map((line) => checkedPid(line, `the pid file ${pids}`));
    expect(loops).toHaveLength(3);
    for (const pid of loops) await waitForGone(pid);
  });

  test("a process group id that was reused later is not taken for the step's", () => {
    let now = 100;
    const tracker = new StepTracker({ now: () => now });
    const row = (pid: number, ppid: number, pgid: number, startSec: number): ProcessRow => ({
      pid,
      ppid,
      pgid,
      startSec,
      command: `c${pid}`,
    });
    tracker.addRoot(10);
    // The step's process 10 starts a shell 500, which leads its own group.
    tracker.observe([row(10, 1, 10, 90), row(500, 10, 500, 95)]);
    // The shell ends; a loop it left keeps the group id.
    now = 120;
    const loop = row(501, 1, 500, 96);
    tracker.observe([loop]);
    expect(tracker.has(loop)).toBe(true);
    // The pid 500 is given to a stranger long after, and so is a member of its group.
    expect(tracker.has(row(500, 1, 500, 900))).toBe(false);
    expect(tracker.has(row(777, 1, 500, 900))).toBe(false);
    // A process of another group is not ours.
    expect(tracker.has(row(778, 1, 778, 97))).toBe(false);
  });

  test("a system shell that starts the marked process again is stopped with it", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const pidFile = join(root, "pid");
    const childFile = join(root, "child-started");
    const childCode = `require("node:fs").writeFileSync(${JSON.stringify(childFile)}, String(process.pid)); ${IDLE}`;
    const loop = spawn(
      "/bin/sh",
      [
        "-c",
        `echo $$ > "${pidFile}"; while [ -d "${root}" ]; do "$0" -e ${JSON.stringify(childCode)}; done`,
        process.execPath,
      ],
      { env: { ...process.env, ...markerEnv(marker("run-dead", home)) }, stdio: "ignore" },
    );
    started.push(loop);
    await waitForFile(pidFile);
    const shell = checkedPid(loop.pid, "the shell loop process");
    // The loop must have started its first child before the sweep looks.
    await waitForFile(childFile);
    await reapStale({ home, activeRunIds: [], log: () => undefined });
    await waitForGone(shell);
    expect(Bun.spawnSync(["pgrep", "-P", String(shell)]).stdout.toString().trim()).toBe("");
  });

  test("the serve-start sweep stops a marked process whose run is not active", async () => {
    const root = await tempRoot();
    const home = join(root, "home");
    const stale = bystander(markerEnv(marker("run-dead", home)));
    const live = bystander(markerEnv(marker("run-live", home)));
    const foreign = bystander(markerEnv(marker("run-dead", join(root, "other-home"))));
    const messages: string[] = [];
    const found = await reapStale({
      home,
      activeRunIds: ["run-live"],
      log: (message) => messages.push(message),
    });
    const stalePid = checkedPid(stale.pid, "the stale bystander");
    const livePid = checkedPid(live.pid, "the live bystander");
    const foreignPid = checkedPid(foreign.pid, "the foreign bystander");
    expect(found.map((one) => one.pid)).toEqual([stalePid]);
    await waitForGone(stalePid);
    expect(alive(livePid)).toBe(true);
    expect(alive(foreignPid)).toBe(true);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("no longer active");
    expect(messages[0]).toContain(`${stalePid}: `);
  });

  test("a marked process that moved to a process above the sweeper does not have that process stopped", async () => {
    // On Linux a process whose parent ended moves to the nearest subreaper:
    // under a systemd user service that is the user's manager, which is also
    // above the sweeping process. The table says so: `manager` stands for it.
    const root = await tempRoot();
    const home = join(root, "home");
    const manager = bystander({});
    const orphan = bystander(markerEnv(marker("run-dead", home)));
    const managerPid = checkedPid(manager.pid, "the manager stand-in");
    const orphanPid = checkedPid(orphan.pid, "the orphan");
    const table = async (): Promise<readonly ProcessRow[]> => {
      const rows = (await readProcessTable()).filter((row) => row.pid !== process.ppid);
      const parent: ProcessRow = { pid: process.ppid, ppid: managerPid, pgid: process.ppid, startSec: 0, command: "parent" };
      return [
        parent,
        ...rows.map((row) =>
          row.pid === managerPid ? { ...row, ppid: 1 } : row.pid === orphanPid ? { ...row, ppid: managerPid } : row,
        ),
      ];
    };
    const found = await reapStale({ home, activeRunIds: [], log: () => undefined, table });
    expect(found.map((one) => one.pid)).toEqual([orphanPid]);
    await waitForGone(orphanPid);
    expect(alive(managerPid)).toBe(true);
  });
});

describe("the ps -E command column", () => {
  test("an argument that spells the variables does not override the environment", () => {
    const column =
      "node run.js OPERAD_RUN=fake:arg OPERAD_RUN_HOME=fakehome HOME=/h OPERAD_RUN=real:step OPERAD_RUN_HOME=realhome PATH=/bin";
    expect(parseEnvColumn(column)).toEqual({ marker: "real:step", home: "realhome" });
  });

  test("a column without the variable carries no marker", () => {
    expect(parseEnvColumn("node run.js HOME=/h")).toBeUndefined();
  });
});
