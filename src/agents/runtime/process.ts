/**
 * Runs one agent process in its own process group, splits its stdout into
 * complete lines with a line-length bound, keeps a bounded stderr tail and
 * stops the group when the session ends.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { findProgram } from "../../platform/command-program.ts";
import { killProcessGroup } from "../../platform/process-group.ts";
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
/** How long output gets to drain after the process exits. */
const DRAIN_GRACE_MS = 250;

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
}

/** One started agent process. */
export class AgentProcess {
  readonly pid: number | undefined;
  readonly done: Promise<AgentProcessExit>;
  private readonly child: ChildProcess | undefined;
  private readonly stdin: ChildProcess["stdin"] | undefined;
  private killed = false;
  private stderr = "";

  constructor(options: AgentProcessOptions) {
    const found = findProgram(options.program, { cwd: options.cwd, env: process.env });
    if (found === undefined) {
      this.pid = undefined;
      this.child = undefined;
      this.stdin = undefined;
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
      this.done = Promise.resolve({ code: null, signal: null, stderrTail: "", missing: true });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(program, [...baseArgs, ...options.args], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      this.pid = undefined;
      this.child = undefined;
      this.stdin = undefined;
      this.done = Promise.resolve({
        code: null,
        signal: null,
        stderrTail: "",
        spawnError: messageOf(error),
      });
      return;
    }
    this.child = child;
    this.pid = child.pid;
    this.stdin = child.stdin ?? undefined;
    if (this.stdin !== null && this.stdin !== undefined) {
      this.stdin.on("error", () => undefined);
    }
    let overflowed = false;
    const lines = new Lines(
      options.onLine,
      (chars) => {
        options.onSkipped?.(chars);
      },
      () => {
        overflowed = true;
        options.onOverflow?.();
        this.kill();
      },
    );
    const decoder = new TextDecoder();
    const stdoutDone = (async (): Promise<void> => {
      if (child.stdout === null) return;
      try {
        for await (const chunk of child.stdout) {
          await lines.push(decoder.decode(chunk as Uint8Array, { stream: true }));
        }
        await lines.push(decoder.decode());
        await lines.end();
      } catch {
        // A failed spawn or a killed process may close the pipe with an error.
      }
    })();
    const stderrDone = (async (): Promise<void> => {
      if (child.stderr === null) return;
      try {
        for await (const chunk of child.stderr) {
          this.stderr = (this.stderr + decoder.decode(chunk as Uint8Array, { stream: true })).slice(
            -STDERR_LIMIT,
          );
        }
      } catch {
        // The pipe may close with an error.
      }
    })();
    const exit = new Promise<{ code: number | null; signal: string | null; error?: string }>(
      (resolve) => {
        let settled = false;
        const finish = (value: { code: number | null; signal: string | null; error?: string }): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        child.once("exit", (code, signal) => finish({ code, signal }));
        child.once("error", (error) => finish({ code: null, signal: null, error: messageOf(error) }));
      },
    );
    this.done = (async (): Promise<AgentProcessExit> => {
      const ended = await exit;
      if (this.pid !== undefined) {
        const killed = killProcessGroup(this.pid, "SIGKILL");
        if (!killed) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone.
          }
        }
      }
      const drain = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, DRAIN_GRACE_MS);
        timer.unref?.();
      });
      await Promise.race([Promise.all([stdoutDone, stderrDone]).then(() => undefined), drain]);
      return {
        code: ended.code,
        signal: ended.signal,
        stderrTail: this.stderr,
        ...(ended.error === undefined ? {} : { spawnError: ended.error }),
        ...(overflowed ? { lineTooLong: true } : {}),
      };
    })();
  }

  /** Writes text to the process's stdin. */
  write(text: string): void {
    if (this.stdin === null || this.stdin === undefined || this.stdin.destroyed || this.stdin.writableEnded) {
      return;
    }
    this.stdin.write(text);
  }

  /** Writes one line to the process's stdin. */
  writeLine(text: string): void {
    this.write(`${text}\n`);
  }

  /** Ends the process group with SIGKILL; idempotent. */
  kill(): void {
    if (this.killed) return;
    this.killed = true;
    if (this.pid !== undefined) {
      const killed = killProcessGroup(this.pid, "SIGKILL");
      if (killed) return;
    }
    try {
      this.child?.kill("SIGKILL");
    } catch {
      // Already gone.
    }
  }
}
