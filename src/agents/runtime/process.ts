/**
 * Runs one agent process in a sentinel-led process group (or a Windows job),
 * splits its stdout into complete lines with a line-length bound, keeps a
 * bounded stderr tail and stops the group with SIGTERM then SIGKILL.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, statSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findProgram } from "../../platform/command-program.ts";
import {
  ControlReader,
  KILL_GRACE_MS,
  endStatus,
  exitFromStatus,
  killProcessGroup,
  killWindowsTree,
  markerEnv,
  realJobKernel,
  startWindowsHarness,
  systemClock,
  trackRoot,
  type Clock,
} from "../../platform/index.ts";
import type { JobKernel } from "../../platform/job-object.ts";
import { messageOf } from "../../platform/support.ts";

/** The reason a directory cannot be a working directory, if it cannot. */
export function directoryProblem(cwd: string): string | undefined {
  try {
    return statSync(cwd).isDirectory() ? undefined : `cwd is not a directory: ${cwd}`;
  } catch {
    return `cwd does not exist: ${cwd}`;
  }
}

/** The longest stdout line kept; a longer line is dropped unread. */
export const MAX_LINE_CHARS = 8 * 1024 * 1024;
/** A line that grows past this without ending ends the run. */
export const MAX_SKIPPED_LINE_CHARS = 256 * 1024 * 1024;
/** How much stderr tail is kept for a failure message. */
const STDERR_LIMIT = 64 * 1024;
/** How long output gets to drain after the program exits. */
const DRAIN_GRACE_MS = 250;

/**
 * The process-group leader of one agent run. It ignores SIGTERM, announces
 * ready on its control pipe (stderr), starts the agent in the same group with
 * its stderr in the named file, reports the exit status and stays alive until
 * the stop's last SIGKILL. Its helper kills the group if this server dies.
 */
const SENTINEL = [
  "trap ':' TERM",
  "parent=$2",
  '( while kill -0 "$parent" 2>/dev/null; do sleep 1; done; kill -KILL -$$ ) >/dev/null 2>&1 &',
  "printf 'ready\\n' >&2",
  "err=$1",
  "shift 2",
  '"$@" 2>"$err"',
  "status=$?",
  "printf 'end %s\\n' \"$status\" >&2",
  'while kill -0 "$parent" 2>/dev/null; do sleep 1 2>/dev/null; done',
].join("\n");

class Lines {
  private buffer = "";
  private skipped: number | undefined;
  private readonly onLine: (line: string) => void | Promise<void>;
  private readonly onSkipped: (chars: number) => void;
  private readonly onOverflow: () => void;

  constructor(
    onLine: (line: string) => void | Promise<void>,
    onSkipped: (chars: number) => void,
    onOverflow: () => void,
  ) {
    this.onLine = onLine;
    this.onSkipped = onSkipped;
    this.onOverflow = onOverflow;
  }

  async push(text: string): Promise<void> {
    let rest = text;
    while (rest.length > 0) {
      if (this.skipped !== undefined) {
        const end = rest.indexOf("\n");
        if (end < 0) {
          this.skipped += rest.length;
          if (this.skipped > MAX_SKIPPED_LINE_CHARS) {
            this.skipped = undefined;
            this.onOverflow();
          }
          return;
        }
        this.onSkipped(this.skipped + end);
        this.skipped = undefined;
        rest = rest.slice(end + 1);
        continue;
      }
      this.buffer += rest;
      rest = "";
      let newline = this.buffer.indexOf("\n");
      while (newline >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        if (line.length > MAX_LINE_CHARS) this.onSkipped(line.length);
        else await this.onLine(line);
        newline = this.buffer.indexOf("\n");
      }
      if (this.buffer.length > MAX_LINE_CHARS) {
        this.skipped = this.buffer.length;
        this.buffer = "";
      }
    }
  }

  async end(): Promise<void> {
    if (this.skipped !== undefined) {
      const chars = this.skipped;
      this.skipped = undefined;
      this.onSkipped(chars);
    }
    if (this.buffer.length === 0) return;
    const rest = this.buffer;
    this.buffer = "";
    if (rest.length > MAX_LINE_CHARS) this.onSkipped(rest.length);
    else await this.onLine(rest);
  }
}

/** What a finished agent process reports. */
export interface AgentProcessExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly stderrTail: string;
  readonly spawnError?: string | undefined;
  readonly missing?: boolean | undefined;
  readonly lineTooLong?: boolean | undefined;
}

export interface AgentProcessOptions {
  /** The program name or path; resolved on PATH when it has no directory. */
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly onLine: (line: string) => void | Promise<void>;
  readonly onSkipped?: ((chars: number) => void) | undefined;
  readonly onOverflow?: (() => void) | undefined;
  readonly clock?: Clock | undefined;
  /** Test seam: the system the run is for. */
  readonly platform?: NodeJS.Platform | undefined;
  readonly jobKernel?: JobKernel | undefined;
  readonly launcherPath?: string | undefined;
  readonly killGroup?:
    | ((pgid: number, signal: NodeJS.Signals | 0) => boolean)
    | undefined;
  readonly warn?: ((message: string) => void) | undefined;
}

async function readTail(path: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "r");
  } catch {
    return "";
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, STDERR_LIMIT);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    return new TextDecoder().decode(buffer.subarray(0, bytesRead));
  } catch {
    return "";
  } finally {
    await handle.close();
  }
}

/** One started agent process. */
export class AgentProcess {
  readonly pid: number | undefined;
  readonly done: Promise<AgentProcessExit>;
  private readonly child: ChildProcess | undefined;
  private readonly stdin: ChildProcess["stdin"] | undefined;
  private readonly control: ControlReader | undefined;
  private readonly clock: Clock;
  private readonly platform: NodeJS.Platform;
  private readonly sendGroup: (pgid: number, signal: NodeJS.Signals | 0) => boolean;
  private readonly errorDirectory: string | undefined;
  private readonly errorPath: string | undefined;
  private readonly readyGate: Promise<void>;
  private readonly programEnded: Promise<void>;
  private sentinelExited = false;
  private readySeen = false;
  private overflowed = false;
  private stopPromise: Promise<void> | undefined;
  private immediateKilled = false;

  constructor(options: AgentProcessOptions) {
    this.clock = options.clock ?? systemClock;
    const platform = options.platform ?? process.platform;
    this.platform = platform;
    const found = findProgram(options.program, {
      cwd: options.cwd,
      env: process.env,
      platform: this.platform,
    });
    if (found === undefined) {
      this.pid = undefined;
      this.child = undefined;
      this.stdin = undefined;
      this.control = undefined;
      this.errorDirectory = undefined;
      this.errorPath = undefined;
      this.readyGate = Promise.resolve();
      this.programEnded = Promise.resolve();
      this.sendGroup = killProcessGroup;
      this.done = Promise.resolve({
        code: null,
        signal: null,
        stderrTail: "",
        missing: true,
      });
      return;
    }
    const [program, ...baseArgs] = found.argv;
    if (program === undefined) {
      this.pid = undefined;
      this.child = undefined;
      this.stdin = undefined;
      this.control = undefined;
      this.errorDirectory = undefined;
      this.errorPath = undefined;
      this.readyGate = Promise.resolve();
      this.programEnded = Promise.resolve();
      this.sendGroup = killProcessGroup;
      this.done = Promise.resolve({ code: null, signal: null, stderrTail: "", missing: true });
      return;
    }
    const warn = options.warn ?? ((message: string): void => console.error(message));
    let errorDirectory: string;
    try {
      errorDirectory = mkdtempSync(join(tmpdir(), "operad-harness-"));
    } catch (error) {
      this.pid = undefined;
      this.child = undefined;
      this.stdin = undefined;
      this.control = undefined;
      this.errorDirectory = undefined;
      this.errorPath = undefined;
      this.readyGate = Promise.resolve();
      this.programEnded = Promise.resolve();
      this.sendGroup = killProcessGroup;
      this.done = Promise.resolve({
        code: null,
        signal: null,
        stderrTail: "",
        spawnError: messageOf(error),
      });
      return;
    }
    this.errorDirectory = errorDirectory;
    const errorPath = join(errorDirectory, "stderr");
    this.errorPath = errorPath;
    const windowsKill =
      this.platform === "win32"
        ? (pid: number, signal: NodeJS.Signals | 0): boolean =>
            killWindowsTree(options.jobKernel ?? realJobKernel(), pid, signal)
        : undefined;
    const sendGroup = options.killGroup ?? windowsKill ?? killProcessGroup;
    this.sendGroup = sendGroup;
    let child: ChildProcess;
    try {
      if (windowsKill === undefined) {
        child = spawn(
          "sh",
          [
            "-c",
            SENTINEL,
            "operad-harness",
            errorPath,
            String(process.pid),
            program,
            ...baseArgs,
            ...options.args,
          ],
          {
            cwd: options.cwd,
            env: { ...process.env, ...options.env, ...markerEnv() },
            detached: true,
            stdio: ["pipe", "pipe", "pipe"],
          },
        );
      } else {
        const started = startWindowsHarness({
          program,
          args: [...baseArgs, ...options.args],
          errorPath,
          cwd: options.cwd,
          env: { ...process.env, ...options.env, ...markerEnv() },
          ...(options.jobKernel === undefined ? {} : { kernel: options.jobKernel }),
          ...(options.launcherPath === undefined ? {} : { launcherPath: options.launcherPath }),
          warn,
        });
        child = started.child;
      }
    } catch (error) {
      const spawnError = messageOf(error);
      void rm(errorDirectory, { recursive: true, force: true }).catch(() => undefined);
      this.pid = undefined;
      this.child = undefined;
      this.stdin = undefined;
      this.control = undefined;
      this.readyGate = Promise.resolve();
      this.programEnded = Promise.resolve();
      this.done = Promise.resolve({ code: null, signal: null, stderrTail: "", spawnError });
      return;
    }
    this.child = child;
    this.pid = child.pid;
    this.stdin = child.stdin ?? undefined;
    if (this.stdin !== null && this.stdin !== undefined) {
      this.stdin.on("error", () => undefined);
    }
    trackRoot(child.pid);
    let resolveReady: () => void = () => undefined;
    this.readyGate = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    let resolveProgramEnded: () => void = () => undefined;
    this.programEnded = new Promise<void>((resolve) => {
      resolveProgramEnded = resolve;
    });
    const failed = new Promise<string>((resolve) => {
      child.once("error", (error) => resolve(messageOf(error)));
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.once("exit", (code, signal) => {
        this.sentinelExited = true;
        resolve({ code, signal });
      });
    });
    const settled = Promise.race<
      { code: number | null; signal: string | null; error?: string }
    >([
      exited.then((exit) => exit),
      failed.then((error) => ({ code: null, signal: null, error })),
    ]);
    const control = child.stderr === null ? undefined : new ControlReader(child.stderr);
    this.control = control;
    const nextControl = async (): Promise<string | null> => {
      if (control === undefined) return null;
      for (;;) {
        const line = await control.next();
        if (line === "fallback") {
          warn(
            "the Windows job could not be made; processes it started may be left running",
          );
          continue;
        }
        return line;
      }
    };
    const startupClosed = Promise.withResolvers<"ready" | "closed">();
    const ended = Promise.withResolvers<
      { readonly kind: "end"; readonly status: number } | { readonly kind: "closed" }
    >();
    void (async () => {
      for (;;) {
        const line = await nextControl();
        if (line === "ready") {
          if (!this.readySeen) {
            this.readySeen = true;
            resolveReady();
            startupClosed.resolve("ready");
          }
          continue;
        }
        if (line === null) {
          if (!this.readySeen) startupClosed.resolve("closed");
          resolveProgramEnded();
          ended.resolve({ kind: "closed" });
          return;
        }
        const status = endStatus(line);
        if (status !== undefined) {
          resolveProgramEnded();
          ended.resolve({ kind: "end", status });
          return;
        }
      }
    })();
    const lines = new Lines(
      options.onLine,
      (chars) => {
        options.onSkipped?.(chars);
      },
      () => {
        this.overflowed = true;
        options.onOverflow?.();
        this.kill();
      },
    );
    const stdoutDecoder = new TextDecoder();
    const stdoutDone = (async (): Promise<void> => {
      if (child.stdout === null) return;
      try {
        for await (const chunk of child.stdout) {
          await lines.push(stdoutDecoder.decode(chunk as Uint8Array, { stream: true }));
        }
        await lines.push(stdoutDecoder.decode());
        await lines.end();
      } catch {
        // A failed spawn or a killed process may close the pipe with an error.
      }
    })();
    this.done = (async (): Promise<AgentProcessExit> => {
      const startup = await Promise.race<
        | { readonly kind: "ready" | "closed" }
        | { readonly kind: "error"; readonly message: string }
        | { readonly kind: "exit"; readonly code: number | null; readonly signal: string | null }
      >([
        startupClosed.promise.then((kind) => ({ kind })),
        failed.then((message) => ({ kind: "error" as const, message })),
        exited.then((exit) => ({
          kind: "exit" as const,
          code: exit.code,
          signal: exit.signal,
        })),
      ]);
      if (startup.kind !== "ready") {
        const pid = child.pid;
        if (pid !== undefined && !this.sentinelExited) sendGroup(pid, "SIGKILL");
        const exit = await settled;
        if (child.stdout !== null) child.stdout.destroy();
        control?.destroy();
        if (this.stdin !== null && this.stdin !== undefined && !this.stdin.destroyed) {
          this.stdin.end();
        }
        await Promise.race([
          stdoutDone,
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, DRAIN_GRACE_MS);
            timer.unref?.();
          }),
        ]);
        const tail = await readTail(errorPath);
        await rm(errorDirectory, { recursive: true, force: true }).catch(() => undefined);
        return {
          code: exit.code,
          signal: exit.signal,
          stderrTail: tail,
          ...(startup.kind === "error"
            ? { spawnError: startup.message }
            : workerError(startup.kind, exit)),
        };
      }
      const outcome = await Promise.race<
        | { readonly kind: "end"; readonly status: number }
        | { readonly kind: "closed" }
        | { readonly kind: "exit"; readonly code: number | null; readonly signal: string | null }
      >([
        ended.promise,
        exited.then((exit) => ({
          kind: "exit" as const,
          code: exit.code,
          signal: exit.signal,
        })),
      ]);
      let exit: { code: number | null; signal: string | null };
      if (outcome.kind === "end") {
        exit =
          platform === "win32"
            ? { code: outcome.status, signal: null }
            : exitFromStatus(outcome.status);
      } else if (outcome.kind === "exit") {
        exit = { code: outcome.code, signal: outcome.signal };
      } else {
        const finished = await settled;
        exit = { code: finished.code, signal: finished.signal };
      }
      if (this.stopPromise !== undefined) {
        await this.stopPromise;
      } else if (child.pid !== undefined && !this.sentinelExited) {
        sendGroup(child.pid, "SIGKILL");
      }
      await settled;
      if (child.stdout !== null) child.stdout.destroy();
      control?.destroy();
      if (this.stdin !== null && this.stdin !== undefined && !this.stdin.destroyed) {
        this.stdin.end();
      }
      await Promise.race([
        stdoutDone,
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, DRAIN_GRACE_MS);
          timer.unref?.();
        }),
      ]);
      const tail = await readTail(errorPath);
      await rm(errorDirectory, { recursive: true, force: true }).catch(() => undefined);
      return {
        code: exit.code,
        signal: exit.signal,
        stderrTail: tail,
        ...(this.overflowed ? { lineTooLong: true } : {}),
      };
    })();
  }

  /** Writes text to the process's stdin. */
  write(text: string): void {
    if (
      this.stdin === null ||
      this.stdin === undefined ||
      this.stdin.destroyed ||
      this.stdin.writableEnded
    ) {
      return;
    }
    this.stdin.write(text);
  }

  /** Writes one line to the process's stdin. */
  writeLine(text: string): void {
    this.write(`${text}\n`);
  }

  /** Sends SIGTERM to the group, then SIGKILL after the grace or once the program ends. */
  terminate(): Promise<void> {
    if (this.stopPromise !== undefined) return this.stopPromise;
    if (this.immediateKilled) {
      this.stopPromise = Promise.resolve();
      return this.stopPromise;
    }
    const pid = this.child?.pid;
    if (pid === undefined) {
      this.stopPromise = Promise.resolve();
      return this.stopPromise;
    }
    this.stopPromise = (async (): Promise<void> => {
      if (this.platform === "win32") {
        this.sendGroup(pid, "SIGKILL");
        return;
      }
      if (this.sentinelExited) return;
      if (!this.readySeen) {
        await Promise.race([
          this.readyGate,
          this.clock.sleep(KILL_GRACE_MS),
        ]);
      }
      if (this.sentinelExited) return;
      if (!this.readySeen) {
        this.sendGroup(pid, "SIGKILL");
        return;
      }
      if (!this.sendGroup(pid, "SIGTERM")) return;
      await Promise.race([
        this.programEnded.then(() => "ended" as const),
        this.clock.sleep(KILL_GRACE_MS).then(() => "grace" as const),
      ]);
      if (!this.sentinelExited) this.sendGroup(pid, "SIGKILL");
    })();
    return this.stopPromise;
  }

  /** Ends the process group at once with SIGKILL; idempotent. */
  kill(): void {
    if (this.immediateKilled) return;
    this.immediateKilled = true;
    const pid = this.child?.pid;
    if (pid !== undefined) {
      const killed = this.sendGroup(pid, "SIGKILL");
      if (killed) return;
    }
    try {
      this.child?.kill("SIGKILL");
    } catch {
      // Already gone.
    }
    this.stopPromise ??= Promise.resolve();
  }
}

function workerError(
  kind: "closed" | "exit",
  exit: { readonly code: number | null; readonly signal: string | null },
): { readonly spawnError?: string } {
  if (kind === "closed") {
    return { spawnError: "the harness shell stopped before the command started" };
  }
  void exit;
  return {};
}
