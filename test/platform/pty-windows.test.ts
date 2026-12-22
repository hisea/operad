import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  findGitShell,
  forgetJobTree,
  killProcessGroup,
  reapStep,
  shellCandidates,
  spawnPty,
  WINDOWS_NO_JOB_NOTICE,
  withStepMarker,
  type Pty,
  type PtyOptions,
} from "../../src/platform/index.ts";
import { manualClock } from "../manual-clock.ts";
import { alive, checkedPid, waitForFile, waitForGone } from "../support.ts";
import { FakeKernel, killLeft, useTmpdir } from "./windows-fakes.ts";

const directories: string[] = [];
const started: Pty[] = [];

afterAll(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

async function stopPty(pty: Pty): Promise<void> {
  const at = started.indexOf(pty);
  if (at >= 0) started.splice(at, 1);
  const pid = pty.pid;
  if (alive(pid)) {
    try {
      killProcessGroup(pid, "SIGKILL");
    } catch {
      // The group already ended.
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The launcher already ended.
    }
  }
  try {
    await pty.hangUp();
  } catch {
    // The terminal's table may be gone; the group was still stopped.
  }
  await pty.exited;
  if (alive(pid)) await waitForGone(pid);
  if (!alive(pid)) forgetJobTree(pid);
}

afterEach(async () => {
  for (const pty of [...started]) await stopPty(pty);
});

const FAKE_LAUNCHER = fileURLToPath(
  new URL("../fixtures/windows-launcher-fake.ts", import.meta.url),
);

function directory(): string {
  const path = mkdtempSync(join(tmpdir(), "operad-pty-windows-"));
  directories.push(path);
  return path;
}

/** Strips the CSI and OSC sequences a Windows pseudo console adds. */
function plain(text: string): string {
  return text
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

/** The options every terminal of these tests is opened with; `onData` collects into `output`. */
function open(kernel: FakeKernel, line: string, options: Partial<PtyOptions> = {}) {
  let output = "";
  const decoder = new TextDecoder();
  const pty = spawnPty({
    argv: ["/bin/sh", "-c", line],
    cwd: options.cwd ?? directory(),
    cols: 80,
    rows: 24,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    clock: manualClock(),
    onData: (bytes) => {
      output += decoder.decode(bytes, { stream: true });
    },
    ...options,
  });
  started.push(pty);
  return { pty, output: () => output };
}

describe("a terminal on Windows", () => {
  test("runs the program through the launcher on the pseudo console, in a job", async () => {
    const kernel = new FakeKernel();
    const run = open(kernel, "printf hello");
    expect(run.pty.jobName).toBeDefined();
    expect(kernel.created).toEqual([run.pty.jobName ?? ""]);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(run.output())).toBe("hello");
    // Nothing was left, so the empty job is closed with the terminal.
    const job = kernel.jobs.get(run.pty.jobName ?? "");
    expect(job?.terminated).toBe(true);
    expect(job?.closed).toBe(true);
  });

  // The gate is only for a macOS Bun, and its shell is /bin/sh, which Windows lacks.
  test.skipIf(process.platform === "win32")("an older macOS Bun starts the Windows launcher behind the start gate", async () => {
    const kernel = new FakeKernel();
    const spawn = spyOn(Bun, "spawn");
    try {
      const run = open(kernel, "printf gated", { runtimePlatform: "darwin", bunVersion: "1.4.3" });
      const argv = spawn.mock.calls[0]?.[0] as unknown as readonly string[] | undefined;
      expect(argv?.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
      expect(argv?.[2]).toContain('while [ ! -e "$release" ]');
      expect(argv?.slice(-3)).toEqual(["/bin/sh", "-c", "printf gated"]);
      expect(await run.pty.exited).toEqual({ code: 0, signal: null });
      expect(plain(run.output())).toBe("gated");
    } finally {
      spawn.mockRestore();
    }
  });

  test("a POSIX shell name runs through the resolved Git shell", async () => {
    const kernel = new FakeKernel();
    // On Windows the resolved shell is the one beside Git; on POSIX a shell
    // that exists there. The program name is what the argv rewrite checks.
    const shell = process.platform === "win32" ? findGitShell() : "/bin/bash";
    const run = open(kernel, 'printf %s "$0"', shell === undefined ? {} : { shell });
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    // Git's sh may spell $0 differently on Windows; the exit code already
    // proves /bin/sh was not started there.
    if (process.platform !== "win32") expect(run.output()).toBe("/bin/bash");
  });

  test("the program's exit leaves the job and what it started running", async () => {
    const kernel = new FakeKernel();
    const run = open(kernel, "printf left");
    const jobName = run.pty.jobName ?? "";
    // As the launcher joined: the leftover process of the program.
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);
    expect(kernel.jobs.get(jobName)?.closed).toBe(false);
    expect(await run.pty.alive()).toBe(true);
  });

  test("closing the terminal closes the console, waits the grace and ends the job", async () => {
    const kernel = new FakeKernel();
    const run = open(kernel, "sleep 10");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    await run.pty.hangUp();
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
    expect(kernel.jobs.get(jobName)?.closed).toBe(true);
    expect(await run.pty.alive()).toBe(false);
  });

  test("the terminal's environment keeps Git's login shell in its folder", async () => {
    const kernel = new FakeKernel();
    const run = open(kernel, 'printf %s "$CHERE_INVOKING:$OPERAD_PTY"');
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(run.output())).toBe(`1:${run.pty.marker}`);
  });

  test("without a base environment the child gets the server's whole environment", async () => {
    const previous = process.env["OPERAD_PTY_INHERITED"];
    process.env["OPERAD_PTY_INHERITED"] = "from-server";
    try {
      const kernel = new FakeKernel();
      const run = open(kernel, 'printf %s "$OPERAD_PTY_INHERITED"');
      expect(await run.pty.exited).toEqual({ code: 0, signal: null });
      expect(plain(run.output())).toBe("from-server");
    } finally {
      if (previous === undefined) delete process.env["OPERAD_PTY_INHERITED"];
      else process.env["OPERAD_PTY_INHERITED"] = previous;
    }
  });

  test("says once when the launcher cannot join the job, before the program ends", async () => {
    const kernel = new FakeKernel();
    const warnings: string[] = [];
    const { pty } = open(kernel, "printf joined", {
      env: { FAKE_LAUNCHER_FALLBACK: "1" },
      warn: (message) => warnings.push(message),
    });
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  });

  test("a launcher outside its job is found by taskkill when the terminal closes", async () => {
    const kernel = new FakeKernel();
    const run = open(kernel, "sleep 10");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    // The launcher itself never joined: it is outside the job and still live.
    kernel.live.add(run.pty.pid);
    await run.pty.hangUp();
    expect(kernel.taskkills).toContain(run.pty.pid);
  });

  test("an exited launcher's reused pid is not taskkilled when the terminal closes", async () => {
    const kernel = new FakeKernel();
    const run = open(kernel, "printf left");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);
    // The launcher is gone, and the pid now belongs to another process.
    kernel.live.add(run.pty.pid);
    await run.pty.hangUp();
    expect(kernel.taskkills).toEqual([]);
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
  });

  test("a step's terminal tree is swept when the step ends", async () => {
    const kernel = new FakeKernel();
    const marker = {
      runId: "pty-windows-step",
      step: "terminal",
      home: directory(),
    };
    const run = withStepMarker(marker, () => open(kernel, "printf left"));
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);

    const found = await reapStep(marker, undefined, {
      platform: "win32",
      jobKernel: kernel,
      treeWaitMs: 0,
    });
    expect(found.map((one) => one.pid)).toContain(9999);
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
  });

  test("a POSIX shell name finds Git's shell when none was given", async () => {
    const cwd = directory();
    const git = join(cwd, "Git", "cmd", "git.exe");
    const shell = shellCandidates(git)[0] ?? "";
    const path = process.platform === "win32" ? shell : join(cwd, shell);
    mkdirSync(dirname(path), { recursive: true });
    // The test checks which shell the launcher was given, not what it runs.
    writeFileSync(path, "");
    const record = join(cwd, "launcher-argv.json");
    const kernel = new FakeKernel();
    const pty = spawnPty({
      argv: ["sh", "-e", 'console.log("from-git-shell")'],
      cwd,
      env: { PATH: cwd, FAKE_LAUNCHER_RECORD: record },
      cols: 80,
      rows: 24,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      clock: manualClock(),
      gitHost: {
        platform: "win32",
        env: { PATH: join(cwd, "Git", "cmd") },
        which: (command) => (command === "git" ? git : null),
        exists: (candidate) => candidate === shell,
        run: () => ({ code: 1, out: "" }),
      },
      onData: () => undefined,
    });
    started.push(pty);
    // The empty placeholder cannot run, so its exit says nothing here.
    await pty.exited;

    const launched = JSON.parse(readFileSync(record, "utf8")) as { payload?: unknown };
    const payload = launched.payload;
    expect(Array.isArray(payload)).toBe(true);
    expect((payload as readonly unknown[])[0]).toBe(shell);
  });

  test.skipIf(process.platform !== "win32")(
    "runs a real program through the real launcher on the real pseudo console",
    async () => {
      let output = "";
      const pty = spawnPty({
        argv: [process.execPath, "-e", "console.log(\"real terminal\")"],
        cwd: directory(),
        cols: 80,
        rows: 24,
        platform: "win32",
        onData: (bytes) => {
          output += new TextDecoder().decode(bytes, { stream: true });
        },
      });
      started.push(pty);
      expect(pty.jobName).toStartWith("Global\\operad-");
      expect(await pty.exited).toEqual({ code: 0, signal: null });
      expect(output).toContain("real terminal");
    },
    30_000,
  );

  test.each([
    { spawn: "throws", result: "launcher spawn failed", gives: undefined, killed: [] },
    { spawn: "gives no terminal", result: "no pseudo terminal", gives: { pid: 4321 }, killed: ["SIGKILL"] },
  ])("a launcher spawn that $spawn closes the job and notice watch and removes its directory", (failure) => {
    const root = directory();
    const restore = useTmpdir(root);
    const clock = manualClock();
    let pendingDuringSpawn = 0;
    const killed: string[] = [];
    const spawn = spyOn(Bun, "spawn").mockImplementation((() => {
      pendingDuringSpawn = clock.pending;
      if (failure.gives === undefined) throw new Error("launcher spawn failed");
      return {
        ...failure.gives,
        exited: Promise.resolve(0),
        signalCode: null,
        kill: (signal: string) => killed.push(signal),
      };
    }) as never);
    const kernel = new FakeKernel();
    try {
      expect(() => open(kernel, "printf x", { cwd: root, clock })).toThrow(failure.result);
      expect(pendingDuringSpawn).toBeGreaterThan(0);
      expect(clock.pending).toBe(0);
      expect(killed).toEqual(failure.killed);
      expect([...kernel.jobs.values()].map((job) => job.closed)).toEqual([true]);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      spawn.mockRestore();
      restore();
    }
  });

  test("without a job the program still runs, and the fallback ends its tree", async () => {
    const notices: string[] = [];
    const kernel = new FakeKernel({ createFails: true });
    const { pty, output } = open(kernel, "printf fallback", { warn: (message) => notices.push(message) });
    expect(pty.jobName).toBeUndefined();
    expect(notices).toEqual([WINDOWS_NO_JOB_NOTICE]);
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(output())).toBe("fallback");
  });
});

test("stopping a terminal ends its fake launcher's whole group", async () => {
  const root = directory();
  const marker = join(root, "line.pid");
  const kernel = new FakeKernel();
  const run = open(kernel, `trap '' HUP; echo $$ > '${marker}.next'; mv '${marker}.next' '${marker}'; exec sleep 30`, { cwd: root });
  await waitForFile(marker);
  const linePid = checkedPid(readFileSync(marker, "utf8").trim(), "the terminal line pid");
  try {
    await stopPty(run.pty);
    await waitForGone(run.pty.pid);
    await waitForGone(linePid);
  } finally {
    if (alive(linePid)) killLeft(linePid);
  }
});
