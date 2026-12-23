/**
 * The production command runner for the usage sources. Commands that run to
 * their end go through the platform's line runner; an interactive command such
 * as `codex app-server` starts through the platform's program start with at
 * most three stdio entries, and its process group or Windows job is stopped by
 * the platform when the reading ends.
 */

import { findProgram, KILL_GRACE_MS, killProcessGroup, startProgram } from "../../platform/index.ts";
import { messageOf } from "../../platform/support.ts";
import type { CommandRunner, StartedCommand } from "./model.ts";
import { runCommand } from "./sources/process.ts";

/** The runner used outside tests. */
export const platformCommandRunner: CommandRunner = {
  exists: (command) => findProgram(command) !== undefined,
  run: (argv, timeoutMs, clock, cwd, signal) => runCommand(argv, timeoutMs, clock, cwd, signal),
  start: (options): StartedCommand => {
    const [programName, ...args] = options.argv;
    const found = programName === undefined ? undefined : findProgram(programName);
    if (programName === undefined || found === undefined) {
      queueMicrotask(() => {
        options.onClose({ code: null, signal: null, error: "the command could not be started" });
      });
      return {
        writeLine: () => undefined,
        stop: () => Promise.resolve(),
      };
    }
    const [program, ...baseArgs] = found.argv;
    if (program === undefined) {
      queueMicrotask(() => {
        options.onClose({ code: null, signal: null, error: "the command could not be started" });
      });
      return {
        writeLine: () => undefined,
        stop: () => Promise.resolve(),
      };
    }
    const child = startProgram({
      program,
      args: [...baseArgs, ...args],
      cwd: options.cwd,
      env: process.env,
    });
    let buffer = "";
    let closed = false;
    const close = (value: { readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly error?: string }): void => {
      if (closed) return;
      closed = true;
      options.onClose(value);
    };
    const stdout = child.stdout;
    if (stdout !== null) {
      stdout.setEncoding("utf8");
      stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          options.onLine(line);
        }
      });
    }
    // A write to a child that has ended is an error this reading ignores; its
    // close or error already says how the reading ended.
    child.stdin?.on("error", () => undefined);
    child.on("error", (error) => close({ code: null, signal: null, error: messageOf(error) }));
    child.on("close", (code, signal) => close({ code, signal }));

    // Settles when the caller wants the program gone at once, also out of a grace.
    const atOnce = new Promise<void>((resolve) => {
      options.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    const endNow = (): boolean => options.signal?.aborted === true;
    let stopping: Promise<void> | undefined;
    const stop = (): Promise<void> => {
      if (stopping !== undefined) return stopping;
      stopping = (async (): Promise<void> => {
        // Close this side of the pipes before the stop, so a descendant that
        // outlives the process group cannot keep the calling process alive.
        child.stdin?.destroy();
        child.stdout?.destroy();
        const pid = child.pid;
        if (pid === undefined) return;
        if (process.platform === "win32") {
          if (!killProcessGroup(pid, "SIGKILL")) child.kill("SIGKILL");
          return;
        }
        if (!endNow()) {
          if (!killProcessGroup(pid, "SIGTERM")) {
            // A process that already exited has no group to signal.
            killProcessGroup(pid, "SIGKILL");
            return;
          }
          const steps = Math.ceil(KILL_GRACE_MS / 10);
          for (let step = 0; step < steps && !endNow() && killProcessGroup(pid, 0); step += 1) {
            await Promise.race([options.clock.sleep(10), atOnce]);
          }
        }
        if (killProcessGroup(pid, 0)) {
          if (!killProcessGroup(pid, "SIGKILL")) child.kill("SIGKILL");
        }
      })();
      return stopping;
    };
    return {
      writeLine: (line) => {
        if (closed || child.stdin === null || child.stdin.destroyed || child.stdin.writableEnded) return;
        child.stdin.write(`${line}\n`);
      },
      stop,
    };
  },
};
