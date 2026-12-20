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
  type JobHandle,
  type JobKernel,
  type Pty,
} from "../../src/platform/index.ts";
import { manualClock } from "../manual-clock.ts";
import { alive, checkedPid, waitForFile, waitForGone } from "../support.ts";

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

interface FakeJob {
  readonly members: Set<number>;
  terminated: boolean;
  closed: boolean;
}

class PtyJobKernel implements JobKernel {
  readonly jobs = new Map<string, FakeJob>();
  readonly live = new Set<number>();
  readonly created: string[] = [];
  readonly taskkills: number[] = [];
  readonly createFails: boolean;

  constructor(options: { readonly createFails?: boolean } = {}) {
    this.createFails = options.createFails === true;
  }

  create(name: string): JobHandle {
    if (this.createFails) throw new Error("no job");
    this.created.push(name);
    this.jobs.set(name, { members: new Set(), terminated: false, closed: false });
    return { name };
  }
  open(name: string): JobHandle | undefined {
    return this.jobs.has(name) ? { name } : undefined;
  }
  assign(job: JobHandle, pid: number): void {
    this.jobs.get(job.name)?.members.add(pid);
    this.live.add(pid);
  }
  terminate(job: JobHandle): boolean {
    const found = this.jobs.get(job.name);
    if (found === undefined) return false;
    found.terminated = true;
    for (const pid of found.members) this.live.delete(pid);
    return true;
  }
  members(job: JobHandle): readonly { readonly pid: number; readonly image: string | undefined }[] {
    return [...(this.jobs.get(job.name)?.members ?? [])].map((pid) => ({
      pid,
      image: undefined,
    }));
  }
  close(job: JobHandle): void {
    const found = this.jobs.get(job.name);
    if (found !== undefined) found.closed = true;
  }
  isProcessLive(pid: number): boolean {
    return this.live.has(pid);
  }
  taskkillTree(pid: number): boolean {
    this.taskkills.push(pid);
    return this.live.delete(pid);
  }
}

/** Strips the CSI and OSC sequences a Windows pseudo console adds. */
function plain(text: string): string {
  return text
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
}

function start(kernel: PtyJobKernel, line: string, shell?: string, cwd = directory()) {
  let output = "";
  const decoder = new TextDecoder();
  const pty = spawnPty({
    argv: ["/bin/sh", "-c", line],
    cwd,
    cols: 80,
    rows: 24,
    platform: "win32",
    jobKernel: kernel,
    launcherPath: FAKE_LAUNCHER,
    ...(shell === undefined ? {} : { shell }),
    clock: manualClock(),
    onData: (bytes) => {
      output += decoder.decode(bytes, { stream: true });
    },
  });
  started.push(pty);
  return { pty, output: () => output };
}

describe("a terminal on Windows", () => {
  test("runs the program through the launcher on the pseudo console, in a job", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "printf hello");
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
    const kernel = new PtyJobKernel();
    const spawn = spyOn(Bun, "spawn");
    try {
      let output = "";
      const pty = spawnPty({
        argv: ["/bin/sh", "-c", "printf gated"],
        cwd: directory(),
        cols: 80,
        rows: 24,
        platform: "win32",
        runtimePlatform: "darwin",
        bunVersion: "1.4.3",
        jobKernel: kernel,
        launcherPath: FAKE_LAUNCHER,
        clock: manualClock(),
        onData: (bytes) => {
          output += new TextDecoder().decode(bytes, { stream: true });
        },
      });
      started.push(pty);
      const argv = spawn.mock.calls[0]?.[0] as unknown as readonly string[] | undefined;
      expect(argv?.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
      expect(argv?.[2]).toContain('while [ ! -e "$release" ]');
      expect(argv?.slice(-3)).toEqual(["/bin/sh", "-c", "printf gated"]);
      expect(await pty.exited).toEqual({ code: 0, signal: null });
      expect(plain(output)).toBe("gated");
    } finally {
      spawn.mockRestore();
    }
  });

  test("a POSIX shell name runs through the resolved Git shell", async () => {
    const kernel = new PtyJobKernel();
    // On Windows the resolved shell is the one beside Git; on POSIX a shell
    // that exists there. The program name is what the argv rewrite checks.
    const shell = process.platform === "win32" ? findGitShell() : "/bin/bash";
    const run = start(kernel, 'printf %s "$0"', shell);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    // Git's sh may spell $0 differently on Windows; the exit code already
    // proves /bin/sh was not started there.
    if (process.platform !== "win32") expect(run.output()).toBe("/bin/bash");
  });

  test("the program's exit leaves the job and what it started running", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "printf left");
    const jobName = run.pty.jobName ?? "";
    // As the launcher joined: the leftover process of the program.
    kernel.assign({ name: jobName }, 9999);
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(kernel.jobs.get(jobName)?.terminated).toBe(false);
    expect(kernel.jobs.get(jobName)?.closed).toBe(false);
    expect(await run.pty.alive()).toBe(true);
  });

  test("closing the terminal closes the console, waits the grace and ends the job", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "sleep 10");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    await run.pty.hangUp();
    expect(kernel.jobs.get(jobName)?.terminated).toBe(true);
    expect(kernel.jobs.get(jobName)?.closed).toBe(true);
    expect(await run.pty.alive()).toBe(false);
  });

  test("the terminal's environment keeps Git's login shell in its folder", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, 'printf %s "$CHERE_INVOKING:$OPERAD_PTY"');
    expect(await run.pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(run.output())).toBe(`1:${run.pty.marker}`);
  });

  test("without a base environment the child gets the server's whole environment", async () => {
    const previous = process.env["OPERAD_PTY_INHERITED"];
    process.env["OPERAD_PTY_INHERITED"] = "from-server";
    try {
      const kernel = new PtyJobKernel();
      const run = start(kernel, 'printf %s "$OPERAD_PTY_INHERITED"');
      expect(await run.pty.exited).toEqual({ code: 0, signal: null });
      expect(plain(run.output())).toBe("from-server");
    } finally {
      if (previous === undefined) delete process.env["OPERAD_PTY_INHERITED"];
      else process.env["OPERAD_PTY_INHERITED"] = previous;
    }
  });

  test("says once when the launcher cannot join the job, before the program ends", async () => {
    const kernel = new PtyJobKernel();
    const warnings: string[] = [];
    const pty = spawnPty({
      argv: ["/bin/sh", "-c", "printf joined"],
      cwd: directory(),
      env: { FAKE_LAUNCHER_FALLBACK: "1" },
      cols: 80,
      rows: 24,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      clock: manualClock(),
      warn: (message) => warnings.push(message),
      onData: () => undefined,
    });
    started.push(pty);
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(warnings).toEqual([WINDOWS_NO_JOB_NOTICE]);
  });

  test("a launcher outside its job is found by taskkill when the terminal closes", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "sleep 10");
    const jobName = run.pty.jobName ?? "";
    kernel.assign({ name: jobName }, 9999);
    // The launcher itself never joined: it is outside the job and still live.
    kernel.live.add(run.pty.pid);
    await run.pty.hangUp();
    expect(kernel.taskkills).toContain(run.pty.pid);
  });

  test("an exited launcher's reused pid is not taskkilled when the terminal closes", async () => {
    const kernel = new PtyJobKernel();
    const run = start(kernel, "printf left");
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
    const kernel = new PtyJobKernel();
    const marker = {
      runId: "pty-windows-step",
      step: "terminal",
      home: directory(),
    };
    const run = withStepMarker(marker, () => start(kernel, "printf left"));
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
    const kernel = new PtyJobKernel();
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

  test("a launcher spawn that throws closes the job and notice watch and removes its directory", () => {
    const root = directory();
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = root;
    const clock = manualClock();
    let pendingDuringSpawn = 0;
    const spawn = spyOn(Bun, "spawn").mockImplementation((() => {
      pendingDuringSpawn = clock.pending;
      throw new Error("launcher spawn failed");
    }) as never);
    const kernel = new PtyJobKernel();
    try {
      expect(() =>
        spawnPty({
          argv: ["/bin/sh", "-c", "printf x"],
          cwd: root,
          cols: 80,
          rows: 24,
          platform: "win32",
          jobKernel: kernel,
          launcherPath: FAKE_LAUNCHER,
          clock,
          onData: () => undefined,
        }),
      ).toThrow("launcher spawn failed");
      expect(pendingDuringSpawn).toBeGreaterThan(0);
      expect(clock.pending).toBe(0);
      expect([...kernel.jobs.values()].map((job) => job.closed)).toEqual([true]);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      spawn.mockRestore();
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
  });

  test("a launcher spawn with no terminal closes the notice watch and removes its directory", () => {
    const root = directory();
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = root;
    const clock = manualClock();
    let pendingDuringSpawn = 0;
    const killed: string[] = [];
    const spawn = spyOn(Bun, "spawn").mockImplementation((() => {
      pendingDuringSpawn = clock.pending;
      return {
        pid: 4321,
        exited: Promise.resolve(0),
        signalCode: null,
        kill: (signal: string) => killed.push(signal),
      };
    }) as never);
    const kernel = new PtyJobKernel();
    try {
      expect(() =>
        spawnPty({
          argv: ["/bin/sh", "-c", "printf x"],
          cwd: root,
          cols: 80,
          rows: 24,
          platform: "win32",
          jobKernel: kernel,
          launcherPath: FAKE_LAUNCHER,
          clock,
          onData: () => undefined,
        }),
      ).toThrow("no pseudo terminal");
      expect(pendingDuringSpawn).toBeGreaterThan(0);
      expect(clock.pending).toBe(0);
      expect(killed).toEqual(["SIGKILL"]);
      expect([...kernel.jobs.values()].map((job) => job.closed)).toEqual([true]);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      spawn.mockRestore();
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
  });

  test("without a job the program still runs, and the fallback ends its tree", async () => {
    const notices: string[] = [];
    const kernel = new PtyJobKernel({ createFails: true });
    let output = "";
    const pty = spawnPty({
      argv: ["/bin/sh", "-c", "printf fallback"],
      cwd: directory(),
      cols: 80,
      rows: 24,
      platform: "win32",
      jobKernel: kernel,
      launcherPath: FAKE_LAUNCHER,
      clock: manualClock(),
      warn: (message) => notices.push(message),
      onData: (bytes) => {
        output += new TextDecoder().decode(bytes, { stream: true });
      },
    });
    started.push(pty);
    expect(pty.jobName).toBeUndefined();
    expect(notices).toEqual([WINDOWS_NO_JOB_NOTICE]);
    expect(await pty.exited).toEqual({ code: 0, signal: null });
    expect(plain(output)).toBe("fallback");
  });
});

test("stopping a terminal ends its fake launcher's whole group", async () => {
  const root = directory();
  const marker = join(root, "line.pid");
  const kernel = new PtyJobKernel();
  const run = start(kernel, `trap '' HUP; echo $$ > '${marker}.next'; mv '${marker}.next' '${marker}'; exec sleep 30`, undefined, root);
  await waitForFile(marker);
  const linePid = checkedPid(readFileSync(marker, "utf8").trim(), "the terminal line pid");
  try {
    await stopPty(run.pty);
    await waitForGone(run.pty.pid);
    await waitForGone(linePid);
  } finally {
    if (alive(linePid)) {
      try {
        process.kill(linePid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
});
