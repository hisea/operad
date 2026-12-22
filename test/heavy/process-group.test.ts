import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  ControlReader,
  createGroupStop,
  exitFromStatus,
  runLine,
  type Clock,
} from "../../src/platform/index.ts";
import { CHECK_MACHINE_WAIT_PREFIX } from "../../src/platform/support.ts";
import { runCommandLine } from "../../src/projects/commands.ts";
import {
  alive,
  checkedPid,
  cleanupTempRoots,
  manualClock,
  signalable,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
  type ManualClock,
  killGroupsNaming,
  makeDirectory,
} from "../support.ts";
import { holdLine, waitLine } from "../fixtures/wait-line.ts";
import { STARTER_VARIABLE } from "../fixtures/waiting.ts";

afterAll(cleanupTempRoots);

/**
 * A clock whose waits end when the test says so. A wait that a stop starts
 * before the sentinel's `ready` was read is bounded by the same clock; letting
 * it end at once (the manual clock) made the stop give up on `ready` and send
 * only SIGKILL whenever the abort beat the read of the pipe. Here every wait
 * stays open until `release`, which the test calls from its `killGroup` once
 * SIGTERM went out, so the order TERM, grace, KILL does not depend on timing.
 */
function gatedClock(): Clock & { release(): void; readonly sleepsAfterRelease: number } {
  let open = false;
  let after = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = () => {
      open = true;
      resolve();
    };
  });
  return {
    setTimeout() {
      return {};
    },
    clearTimeout() {},
    async sleep() {
      if (open) after += 1;
      await gate;
    },
    release,
    get sleepsAfterRelease() {
      return after;
    },
  };
}

/**
 * The signals of a stop without the repeats of its last SIGKILL: after the
 * KILL the stop looks for members of the group until it is empty and repeats
 * the KILL while one is left, so a count of KILLs depends on how fast the
 * kernel reaps.
 */
function afterTerm(signals: readonly (string | number)[]): readonly (string | number)[] {
  const first = signals.indexOf("SIGKILL");
  if (first < 0) return signals;
  const rest = signals.slice(first + 1);
  expect(rest.every((signal) => signal === "SIGKILL")).toBe(true);
  return signals.slice(0, first + 1);
}

/** Ends a line a test started, even when the test failed before its own stop. */
async function cancelLine(
  controller: AbortController,
  release: () => void,
  running: Promise<unknown>,
): Promise<void> {
  controller.abort();
  release();
  await running;
}

describe("process groups", () => {
  test("a finished line is stopped at once, while its group still exists", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "leader.pid");
    let groupsSeen: boolean | undefined;
    let sleeps = 0;
    const clock: Clock = {
      setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
      clearTimeout: (handle) =>
        globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
      sleep: async () => {
        sleeps += 1;
      },
    };

    const outcome = await runLine({
      line: `echo $PPID > '${pidFile}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock,
      // At the moment of the stop's SIGKILL, the sentinel is still the leader,
      // so the numeric group id cannot have been reused by another command.
      killGroup: (pgid, signal) => {
        const group = checkedPid(pgid, "the line's process group");
        if (signal === "SIGKILL") {
          try {
            process.kill(-group, 0);
            groupsSeen = true;
          } catch {
            groupsSeen = false;
          }
        }
        try {
          process.kill(-group, signal);
          return true;
        } catch {
          return false;
        }
      },
    });

    expect(outcome.exitCode).toBe(0);
    // A line that already reported its status does not wait out the grace.
    expect(sleeps).toBe(0);
    expect(groupsSeen).toBe(true);
  });

  test("a finished line is stopped without the grace", async () => {
    const root = await tempRoot();
    const signals: (string | number)[] = [];
    const clock = manualClock();
    const outcome = await runLine({
      line: "true",
      cwd: root,
      signal: new AbortController().signal,
      clock,
      // Record the signals and forward them, so the real sentinel this run
      // started does not outlive the test.
      killGroup: (pgid, signal) => {
        const group = checkedPid(pgid, "the line's process group");
        signals.push(signal);
        try {
          process.kill(-group, signal);
          return true;
        } catch {
          return false;
        }
      },
    });

    expect(outcome.exitCode).toBe(0);
    expect(clock.sleeps).toBe(0);
    // A group that still has a live member gets another SIGKILL, as the TERM
    // path does; a TERM or a grace wait here would be the mistake.
    expect(afterTerm(signals)).toEqual(["SIGKILL"]);
  });

  test("a child forked as a line that ended is signaled does not outlive it", async () => {
    const root = await tempRoot();
    const childFile = join(root, "child");
    // The sentinel forks a child before it reports the end, as its own `sleep`
    // does. A test cannot land a fork in the kernel's window, so the first
    // SIGKILL reaches the leader alone: the child is missed, as a fork at that
    // instant would be. The stop must look again, as the TERM path does.
    let kills = 0;
    const outcome = await runLine({
      line: "echo hi",
      cwd: root,
      signal: new AbortController().signal,
      sentinelScript: [
        "trap ':' TERM",
        "printf 'ready\\n' >&2",
        'sh -c "$1" 2>&1',
        "status=$?",
        "sleep 10 &",
        `echo $! > '${childFile}'`,
        "printf 'end %s\\n' \"$status\" >&2",
        "wait",
      ].join("\n"),
      killGroup: (pgid, signal) => {
        const group = checkedPid(pgid, "the line's process group");
        kills += 1;
        try {
          process.kill(kills === 1 ? group : -group, signal);
          return true;
        } catch {
          return false;
        }
      },
    });

    expect(outcome.exitCode).toBe(0);
    const child = await waitForPid(childFile);
    await waitForGone(child, 5000);
  }, 20_000);

  test("a cancelled line still takes SIGTERM, the grace and SIGKILL", async () => {
    const root = await tempRoot();
    const marker = join(root, "started");
    const signals: (string | number)[] = [];
    const clock = gatedClock();
    const controller = new AbortController();
    const running = runLine({
      line: `echo $$ > '${marker}'; sleep 60`,
      cwd: root,
      signal: controller.signal,
      clock,
      killGroup: (pgid, signal) => {
        const group = checkedPid(pgid, "the line's process group");
        signals.push(signal);
        // The grace starts when TERM has gone out; ending it sends KILL.
        if (signal === "SIGTERM") clock.release();
        try {
          process.kill(-group, signal);
          return true;
        } catch {
          return false;
        }
      },
    });
    try {
      await waitForFile(marker);
      controller.abort();

      const outcome = await running;
      expect(outcome.cancelled).toBe(true);
      // One grace after the TERM. A wait for `ready` that the abort beat is
      // bounded by the clock too, but it ends because `ready` came.
      expect(clock.sleepsAfterRelease).toBe(1);
      expect(afterTerm(signals)).toEqual(["SIGTERM", "SIGKILL"]);
    } finally {
      await cancelLine(controller, () => clock.release(), running);
    }
  });

  test("the sentinel does not outlive the run", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "sentinel.pid");
    const outcome = await runLine({
      line: `echo $PPID > '${pidFile}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock: manualClock(),
    });

    expect(outcome.exitCode).toBe(0);
    const pid = await waitForPid(pidFile);
    await waitForGone(pid);
  });

  test("the sentinel survives the stop's SIGTERM", async () => {
    const root = await tempRoot();
    const sentinelFile = join(root, "sentinel.pid");
    const marker = join(root, "got-term");
    let releaseGrace: (() => void) | undefined;
    const grace = new Promise<void>((resolve) => {
      releaseGrace = resolve;
    });
    const clock: Clock = {
      setTimeout: (handler, ms) => globalThis.setTimeout(handler, ms),
      clearTimeout: (handle) =>
        globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
      // The test decides when the grace ends, so the sentinel is observed
      // while the SIGTERM is the only signal it has received.
      sleep: async () => {
        await grace;
      },
    };
    const controller = new AbortController();
    const signals: (string | number)[] = [];
    const running = runLine({
      // The sleep runs in the background before the pid is written, and `wait`
      // takes the trap at once. A foreground `sleep` that the abort beat to its
      // fork would not be in the group when SIGTERM went out, and the shell
      // would hold the trap until that sleep ended, with the grace waiting for
      // the trap: the test would hang.
      line: `trap 'echo got-term > "${marker}"' TERM; sleep 60 & echo $PPID > '${sentinelFile}'; wait`,
      cwd: root,
      signal: controller.signal,
      clock,
      killGroup: (pgid, signal) => {
        const group = checkedPid(pgid, "the line's process group");
        signals.push(signal);
        try {
          process.kill(-group, signal);
          return true;
        } catch {
          return false;
        }
      },
    });

    let sentinelPid: number | undefined;
    try {
      sentinelPid = await waitForPid(sentinelFile);
      controller.abort();

      // Wait for the line's own shell to report the TERM. The signal is only
      // delivered after this point, so the check on the sentinel below is not
      // a same-tick race. The marker is a file event, so wait on the directory
      // rather than poll for it under the full test run's load.
      await waitForFile(marker);
      expect(signals).toEqual(["SIGTERM"]);
      expect(alive(sentinelPid)).toBe(true);

      releaseGrace?.();
      await running;
      await waitForGone(checkedPid(sentinelPid, "the sentinel pid"));
    } finally {
      await cancelLine(controller, () => releaseGrace?.(), running).catch(() => undefined);
      if (signalable(sentinelPid) && alive(sentinelPid)) {
        const pid = checkedPid(sentinelPid, "the sentinel pid");
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // The group ended after all.
        }
      }
    }
  });

  test("a stop before ready waits for the sentinel's trap", async () => {
    const root = await tempRoot();
    const sentinelFile = join(root, "sentinel.pid");
    const readyFile = join(root, "ready");
    const release = join(root, "release");
    // The sentinel records its pid at once, then waits for the test to release
    // it before installing the trap and announcing readiness, so the stop
    // below starts before `ready` can arrive.
    const sentinelScript = [
      `echo $$ > '${sentinelFile}'`,
      waitLine(release),
      "trap ':' TERM",
      `touch '${readyFile}'`,
      "printf 'ready\\n' >&2",
      'sh -c "$1" 2>&1',
      "status=$?",
      "printf 'end %s\\n' \"$status\" >&2",
      holdLine(root),
    ].join("\n");
    const controller = new AbortController();
    const signals: { readonly signal: string | number; readonly ready: boolean }[] = [];
    // The wait for `ready` is bounded by the grace; a real 500 ms ended before
    // the delayed announcement under load and the stop sent only SIGKILL. The
    // clock holds every wait until TERM went out, so `ready` always wins.
    const clock = gatedClock();
    const running = runLine({
      line: "sleep 60",
      cwd: root,
      signal: controller.signal,
      sentinelScript,
      clock,
      killGroup: (pgid, signal) => {
        const group = checkedPid(pgid, "the line's process group");
        signals.push({ signal, ready: existsSync(readyFile) });
        if (signal === "SIGTERM") clock.release();
        try {
          process.kill(-group, signal);
          return true;
        } catch {
          return false;
        }
      },
    });
    try {
      // runLine is at its startup await now: the stop starts before the
      // sentinel is released to announce `ready`.
      controller.abort();
      writeFileSync(release, "go");

      const outcome = await running;
      expect(outcome.cancelled).toBe(true);
      expect(afterTerm(signals.map((entry) => entry.signal))).toEqual([
        "SIGTERM",
        "SIGKILL",
      ]);
      // Every signal was sent only after the sentinel had installed its trap and
      // announced `ready`; the signal that follows the announcement reaches a
      // sentinel that ignores it.
      expect(signals.every((entry) => entry.ready)).toBe(true);
      const sentinelPid = await waitForPid(sentinelFile);
      await waitForGone(sentinelPid);
    } finally {
      await cancelLine(controller, () => clock.release(), running);
    }
  });

  test("a straggler that missed the SIGKILL is killed again while the group exists", async () => {
    const signals: (string | number)[] = [];
    // The group still has a member (a child forked while the signal went out)
    // for the first two looks, then it is gone.
    const looks = [true, true, false];
    const stop = createGroupStop({
      clock: manualClock(),
      killGroup: (_pgid, signal) => {
        signals.push(signal);
        return true;
      },
      pid: () => 4242,
      sentinelExited: () => false,
      readySeen: () => true,
      ready: Promise.resolve(),
      groupExists: () => looks.shift() ?? false,
      pause: () => undefined,
    });
    await stop();
    expect(signals).toEqual(["SIGTERM", "SIGKILL", "SIGKILL", "SIGKILL"]);
    expect(looks).toEqual([]);
  });

  test("a stop that gave up on ready also kills a straggler again", async () => {
    const signals: (string | number)[] = [];
    const looks = [true, false];
    await createGroupStop({
      clock: manualClock(),
      killGroup: (_pgid, signal) => {
        signals.push(signal);
        return true;
      },
      pid: () => 4242,
      sentinelExited: () => false,
      readySeen: () => false,
      // `ready` never comes: the grace ends first and the stop sends KILL only.
      ready: new Promise<void>(() => undefined),
      groupExists: () => looks.shift() ?? false,
      pause: () => undefined,
    })();
    expect(signals).toEqual(["SIGKILL", "SIGKILL"]);
  });

  test("no signal goes to the group id once the sentinel is reaped", async () => {
    // The reaped leader no longer owns the group id; the id may now belong to
    // an unrelated group, so a group that still looks alive is left alone.
    const signals: (string | number)[] = [];
    let reaped = false;
    await createGroupStop({
      clock: manualClock(),
      killGroup: (_pgid, signal) => {
        signals.push(signal);
        if (signal === "SIGKILL") reaped = true;
        return true;
      },
      pid: () => 4242,
      sentinelExited: () => reaped,
      readySeen: () => true,
      ready: Promise.resolve(),
      groupExists: () => true,
      pause: () => undefined,
    })();
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  test("a SIGKILL that finds no group starts no sweep", async () => {
    // The group vanished before the SIGKILL, so its id may be someone else's.
    for (const readySeen of [true, false]) {
      const signals: (string | number)[] = [];
      await createGroupStop({
        clock: manualClock(),
        killGroup: (_pgid, signal) => {
          signals.push(signal);
          return signal === "SIGTERM";
        },
        pid: () => 4242,
        sentinelExited: () => false,
        readySeen: () => readySeen,
        ready: readySeen ? Promise.resolve() : new Promise<void>(() => undefined),
        groupExists: () => true,
        pause: () => undefined,
      })();
      expect(signals).toEqual(readySeen ? ["SIGTERM", "SIGKILL"] : ["SIGKILL"]);
    }
  });

  test("a group that is gone after the SIGKILL gets no more signals", async () => {
    const signals: (string | number)[] = [];
    await createGroupStop({
      clock: manualClock(),
      killGroup: (_pgid, signal) => {
        signals.push(signal);
        return true;
      },
      pid: () => 4242,
      sentinelExited: () => false,
      readySeen: () => true,
      ready: Promise.resolve(),
      groupExists: () => false,
      pause: () => undefined,
    })();
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  test("a child forked as the group is signaled does not outlive the stop", async () => {
    const root = await tempRoot();
    const marker = join(root, "started");
    const forked = join(root, "forked");
    const childPidFile = join(root, "child.pid");
    const script = join(root, "line.sh");
    writeFileSync(
      script,
      [
        `trap 'sleep 60 >/dev/null 2>&1 & echo $! > "${childPidFile}.next"; mv "${childPidFile}.next" "${childPidFile}"; echo $$ > "${forked}"; wait' TERM`,
        `echo $$ > "${marker}"`,
        holdLine(root),
      ].join("\n") + "\n",
    );
    const controller = new AbortController();
    const clock = gatedClock();
    const running = runLine({
      // On SIGTERM the shell starts a child that missed the group signal.
      // The stop then sends SIGKILL, and its sweep must end that child too.
      line: `sh '${script}'`,
      cwd: root,
      signal: controller.signal,
      clock,
    });
    try {
      await waitForFile(marker);
      controller.abort();
      await waitForFile(forked);
      const childPid = checkedPid(
        readFileSync(childPidFile, "utf8").trim(),
        "the forked child pid",
      );
      clock.release();
      await waitForGone(childPid);
      const outcome = await running;
      expect(outcome.cancelled).toBe(true);
    } finally {
      await cancelLine(controller, () => clock.release(), running);
    }
  }, 60_000);

  test("nothing is signaled after the sentinel exits", async () => {
    const signals: (string | number)[] = [];
    let exited = false;
    const stop = createGroupStop({
      clock: manualClock(),
      killGroup: (_pgid, signal) => {
        signals.push(signal);
        // The sentinel ends right after the first signal (TERM).
        exited = true;
        return true;
      },
      pid: () => 4242,
      sentinelExited: () => exited,
      readySeen: () => true,
      ready: Promise.resolve(),
    });
    await stop();
    // TERM went out; the group's leader then ended, so no SIGKILL follows: its
    // group id may belong to someone else by now.
    expect(signals).toEqual(["SIGTERM"]);

    const quiet: (string | number)[] = [];
    await createGroupStop({
      clock: manualClock(),
      killGroup: (_pgid, signal) => {
        quiet.push(signal);
        return true;
      },
      pid: () => 4242,
      sentinelExited: () => true,
      readySeen: () => true,
      ready: Promise.resolve(),
    })();
    expect(quiet).toEqual([]);
  });
});

describe("the control reader", () => {
  test("destroy resolves a pending read", async () => {
    const stream = new Readable({ read() {} });
    const reader = new ControlReader(stream);
    const pending = reader.next();
    reader.destroy();
    await expect(pending).resolves.toBeNull();
    await expect(reader.next()).resolves.toBeNull();
  });

  test("a close resolves a pending read", async () => {
    const stream = new Readable({ read() {} });
    const reader = new ControlReader(stream);
    const pending = reader.next();
    stream.push(null);
    await expect(pending).resolves.toBeNull();
  });
});

describe("exit status", () => {
  test("a status above 128 keeps its code and names the signal beside it", () => {
    expect(exitFromStatus(130)).toEqual({ code: 130, signal: "SIGINT" });
    expect(exitFromStatus(137)).toEqual({ code: 137, signal: "SIGKILL" });
    expect(exitFromStatus(7)).toEqual({ code: 7, signal: null });
    expect(exitFromStatus(null)).toEqual({ code: null, signal: null });
  });
});

describe("a line's end record", () => {
  test("a status the shell wrote survives the shell's exit arriving first", async () => {
    // The sentinel exits at once and the record is written by a process that
    // outlives it, so the exit event comes before the record is readable.
    const script = [
      "printf 'ready\\n' >&2",
      "( sleep 0.3; printf 'end 130\\n' >&2 ) &",
      "exit 0",
    ].join("\n");
    const root = await tempRoot();
    const outcome = await runLine({
      line: "true",
      cwd: root,
      signal: new AbortController().signal,
      sentinelScript: script,
    });
    expect(outcome.exitCode).toBe(130);
    expect(outcome.signal).toBe("SIGINT");
  });
});

describe("a control pipe that closes early", () => {
  test("the group is stopped instead of waited for", async () => {
    // The sentinel closes its end of the pipe after `ready` and keeps running.
    const script = ["printf 'ready\\n' >&2", "exec 2>&-", "sleep 30"].join("\n");
    const root = await tempRoot();
    const outcome = await runLine({
      line: "true",
      cwd: root,
      signal: new AbortController().signal,
      clock: manualClock(),
      sentinelScript: script,
    });
    expect(outcome.spawnError).toBeUndefined();
    expect(outcome.cancelled).toBe(false);
  }, 10_000);
});

describe("the sentinel's host", () => {
  test("a line still running when its host dies is stopped with its sentinel", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "sentinel.pid");
    const fixture = fileURLToPath(
      new URL("../fixtures/run-line-orphan.ts", import.meta.url),
    );
    // The release file is never written: the line stays blocked.
    const child = Bun.spawn({
      cmd: [process.execPath, fixture, root, pidFile, join(root, "never")],
      env: { ...process.env, [STARTER_VARIABLE]: String(process.pid) },
      stdout: "ignore",
      stderr: "ignore",
    });
    let sentinelPid = 0;
    let linePid = 0;
    try {
      linePid = await waitForPid(`${pidFile}.line`);
      sentinelPid = await waitForPid(pidFile);
      // We started this host, so its death is ours to cause.
      process.kill(checkedPid(child.pid, "the host pid"), "SIGKILL");
      await child.exited;
      await Promise.all([
        waitForGone(sentinelPid, 10_000),
        waitForGone(linePid, 10_000),
      ]);
    } finally {
      try {
        process.kill(checkedPid(child.pid, "the host pid"), "SIGKILL");
      } catch {
        // The host is gone.
      }
      if (signalable(sentinelPid) && alive(sentinelPid)) {
        const pid = checkedPid(sentinelPid, "the sentinel pid");
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // The group ended after all.
        }
      }
    }
  }, 20_000);

  test("a host whose folder is gone ends, and its line with it", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "sentinel.pid");
    const waited = join(root, "waited");
    await makeDirectory(waited);
    const fixture = fileURLToPath(
      new URL("../fixtures/run-line-orphan.ts", import.meta.url),
    );
    const child = Bun.spawn({
      cmd: [process.execPath, fixture, root, pidFile, join(waited, "never")],
      env: { ...process.env, [STARTER_VARIABLE]: String(process.pid) },
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      const linePid = await waitForPid(`${pidFile}.line`);
      const sentinelPid = await waitForPid(pidFile);
      rmSync(waited, { recursive: true, force: true });
      await waitForGone(checkedPid(child.pid, "the host pid"), 10_000);
      await Promise.all([waitForGone(sentinelPid, 10_000), waitForGone(linePid, 10_000)]);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      await killGroupsNaming(root);
    }
  }, 20_000);

  test("a sentinel whose host was killed ends when its line finishes", async () => {
    const root = await tempRoot();
    const pidFile = join(root, "sentinel.pid");
    const release = join(root, "release");
    const fixture = fileURLToPath(
      new URL("../fixtures/run-line-orphan.ts", import.meta.url),
    );
    const child = Bun.spawn({
      cmd: [process.execPath, fixture, root, pidFile, release],
      env: { ...process.env, [STARTER_VARIABLE]: String(process.pid) },
      stdout: "ignore",
      stderr: "ignore",
    });
    let sentinelPid: number | undefined;
    try {
      sentinelPid = await waitForPid(pidFile);
      // We started this host, so its death is ours to cause.
      process.kill(checkedPid(child.pid, "the host pid"), "SIGKILL");
      await child.exited;
      // The line can now finish; the sentinel must not outlive its host.
      writeFileSync(release, "go");
      if (sentinelPid !== undefined) await waitForGone(sentinelPid, 10_000);
    } finally {
      try {
        writeFileSync(release, "go");
      } catch {
        // The path may already be gone.
      }
      try {
        process.kill(checkedPid(child.pid, "the host pid"), "SIGKILL");
      } catch {
        // The host is gone.
      }
      if (signalable(sentinelPid) && alive(sentinelPid)) {
        const pid = checkedPid(sentinelPid, "the sentinel pid");
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // The group ended after all.
        }
      }
    }
  });
});

test("cancelling a running line in a finally leaves no sentinel behind", async () => {
  const root = await tempRoot();
  const sentinelFile = join(root, "sentinel.pid");
  const clock = gatedClock();
  const controller = new AbortController();
  const running = runLine({
    line: `echo $PPID > '${sentinelFile}'; sleep 60`,
    cwd: root,
    signal: controller.signal,
    clock,
  });
  let sentinelPid: number | undefined;
  try {
    sentinelPid = await waitForPid(sentinelFile);
    await cancelLine(controller, () => clock.release(), running);
    await waitForGone(sentinelPid);
  } finally {
    await cancelLine(controller, () => clock.release(), running).catch(() => undefined);
    if (sentinelPid !== undefined && alive(sentinelPid)) {
      try {
        process.kill(-sentinelPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
});

describe("a command's output log", () => {
  test("a cut at 16 KB keeps the newline between two lines", async () => {
    const root = await tempRoot();
    const release = join(root, "release");
    const script = join(root, "print.sh");
    const first = "a".repeat(17_000);
    writeFileSync(
      script,
      [
        `printf '%s\\n' '${first}'`,
        waitLine(release),
        "printf 'second\\n'",
      ].join("\n") + "\n",
    );
    let logged = "";
    let firstWritten: (() => void) | undefined;
    const flushed = new Promise<void>((resolve) => {
      firstWritten = resolve;
    });
    const logger = {
      path: join(root, "run.log"),
      write: async (text: string): Promise<string> => {
        logged += text;
        firstWritten?.();
        return logger.path;
      },
    };
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock: manualClock(),
      logger,
    });
    await flushed;
    writeFileSync(release, "go");
    const outcome = await running;
    expect(outcome.exitCode).toBe(0);
    expect(logged).toBe(`${first}\nsecond\n`);
  });

  function gate(): { readonly promise: Promise<void>; resolve(): void } {
    let release: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, resolve: () => release() };
  }

  test("a waiting line is written after one second and no timer runs before output", async () => {
    const root = await tempRoot();
    const ready = join(root, "ready");
    const print = join(root, "print");
    const release = join(root, "release");
    const script = join(root, "print.sh");
    writeFileSync(
      script,
      [
        `touch '${ready}'`,
        waitLine(print),
        "printf 'first\\n'",
        waitLine(release),
      ].join("\n") + "\n",
    );
    let logged = "";
    const wrote = gate();
    const logger = {
      path: join(root, "run.log"),
      write: async (text: string): Promise<string> => {
        logged += text;
        wrote.resolve();
        return logger.path;
      },
    };
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock,
      logger,
    });
    try {
      await waitForFile(ready);
      expect(clock.pending).toBe(0);
      writeFileSync(print, "go");
      await clock.when(() => clock.scheduled === 1);
      expect(clock.pending).toBe(1);
      expect(clock.timers[0]?.ms).toBe(1000);
      expect(logged).toBe("");
      const flushed = wrote.promise;
      clock.fireTimeoutsOf(1000);
      await flushed;
      expect(logged).toBe("first\n");
      expect(clock.pending).toBe(0);
      writeFileSync(release, "go");
      const outcome = await running;
      expect(outcome.exitCode).toBe(0);
      expect(logged).toBe("first\n");
      expect(clock.pending).toBe(0);
    } finally {
      writeFileSync(print, "go");
      writeFileSync(release, "go");
      await running.catch(() => undefined);
    }
  });

  test("a partial line waits without a timer until more is written", async () => {
    const root = await tempRoot();
    const marker = join(root, "sent");
    const release = join(root, "release");
    const script = join(root, "print.sh");
    writeFileSync(
      script,
      [
        "printf 'line\\npartial'",
        `touch '${marker}'`,
        waitLine(release),
        "printf ' rest\\n'",
      ].join("\n") + "\n",
    );
    let logged = "";
    const wrote = gate();
    const logger = {
      path: join(root, "run.log"),
      write: async (text: string): Promise<string> => {
        logged += text;
        wrote.resolve();
        return logger.path;
      },
    };
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock,
      logger,
    });
    try {
      await waitForFile(marker);
      await clock.when(() => clock.pending === 1);
      const flushed = wrote.promise;
      clock.fireTimeoutsOf(1000);
      await flushed;
      expect(logged).toBe("line\n");
      expect(clock.pending).toBe(0);
      writeFileSync(release, "go");
      const outcome = await running;
      expect(outcome.exitCode).toBe(0);
      expect(logged).toBe("line\npartial rest\n");
      expect(clock.pending).toBe(0);
    } finally {
      writeFileSync(release, "go");
      await running.catch(() => undefined);
    }
  });

  test("a command that ends before the second clears its flush timer", async () => {
    const root = await tempRoot();
    let logged = "";
    const logger = {
      path: join(root, "run.log"),
      write: async (text: string): Promise<string> => {
        logged += text;
        return logger.path;
      },
    };
    const clock = manualClock();
    const outcome = await runLine({
      line: "printf 'only\\n'",
      cwd: root,
      signal: new AbortController().signal,
      clock,
      logger,
    });
    expect(outcome.exitCode).toBe(0);
    expect(logged).toBe("only\n");
    expect(clock.pending).toBe(0);
  });

  test("a fast command's lines are written in chunks, not one write per line", async () => {
    const root = await tempRoot();
    const marker = join(root, "printed");
    const release = join(root, "release");
    const script = join(root, "print.sh");
    const count = 5000;
    writeFileSync(
      script,
      [
        "i=0",
        `while [ "$i" -lt ${count} ]; do`,
        "  printf 'line %s\\n' \"$i\"",
        "  i=$((i + 1))",
        "done",
        `touch '${marker}'`,
        waitLine(release),
      ].join("\n") + "\n",
    );
    const expected = Array.from({ length: count }, (_, i) => `line ${i}\n`).join("");
    const writes: string[] = [];
    const firstWrite = gate();
    const logger = {
      path: join(root, "run.log"),
      write: async (text: string): Promise<string> => {
        writes.push(text);
        firstWrite.resolve();
        return logger.path;
      },
    };
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock,
      logger,
    });
    try {
      await waitForFile(marker);
      await firstWrite.promise;
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.length).toBeLessThan(100);
      writeFileSync(release, "go");
      const outcome = await running;
      expect(outcome.exitCode).toBe(0);
      expect(writes.join("")).toBe(expected);
      expect(writes.length).toBeLessThan(100);
      expect(clock.pending).toBe(0);
    } finally {
      writeFileSync(release, "go");
      await running.catch(() => undefined);
    }
  });

  test("the log is exactly what the command wrote with or without a last newline", async () => {
    for (const text of ["one\ntwo\n", "one\ntwo"]) {
      const root = await tempRoot();
      const data = join(root, "data");
      writeFileSync(data, text);
      let logged = "";
      const logger = {
        path: join(root, "run.log"),
        write: async (chunk: string): Promise<string> => {
          logged += chunk;
          return logger.path;
        },
      };
      const outcome = await runLine({
        line: `cat '${data}'`,
        cwd: root,
        signal: new AbortController().signal,
        clock: manualClock(),
        logger,
      });
      expect(outcome.exitCode).toBe(0);
      expect(logged).toBe(text);
    }
  });

  test("a line longer than the hard limit is logged exactly", async () => {
    const long = "x".repeat(70_000);
    for (const text of [`${long}\ntail\n`, `${long}tail`]) {
      const root = await tempRoot();
      const data = join(root, "data");
      writeFileSync(data, text);
      let logged = "";
      const logger = {
        path: join(root, "run.log"),
        write: async (chunk: string): Promise<string> => {
          logged += chunk;
          return logger.path;
        },
      };
      const outcome = await runLine({
        line: `cat '${data}'`,
        cwd: root,
        signal: new AbortController().signal,
        clock: manualClock(),
        logger,
      });
      expect(outcome.exitCode).toBe(0);
      expect(logged).toBe(text);
    }
  });

  test("a character cut between two chunks is logged whole", async () => {
    const root = await tempRoot();
    const marker = join(root, "sent");
    const release = join(root, "release");
    const script = join(root, "print.sh");
    writeFileSync(
      script,
      [
        "printf 'line\\n\\303'",
        `touch '${marker}'`,
        waitLine(release),
        "printf '\\251\\n'",
      ].join("\n") + "\n",
    );
    let logged = "";
    const logger = {
      path: join(root, "run.log"),
      write: async (text: string): Promise<string> => {
        logged += text;
        return logger.path;
      },
    };
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock,
      logger,
    });
    try {
      await waitForFile(marker);
      await clock.when(() => clock.pending === 1);
      expect(logged).toBe("");
      writeFileSync(release, "go");
      const outcome = await running;
      expect(outcome.exitCode).toBe(0);
      expect(logged).toBe("line\né\n");
      expect(outcome.tail).toEqual(["line", "é"]);
      expect(clock.pending).toBe(0);
    } finally {
      writeFileSync(release, "go");
      await running.catch(() => undefined);
    }
  });

  test("the end waits for every write and keeps their order", async () => {
    const root = await tempRoot();
    const release = join(root, "release");
    const script = join(root, "print.sh");
    const first = "a".repeat(17_000);
    writeFileSync(
      script,
      [
        `printf '%s\\n' '${first}'`,
        waitLine(release),
        "printf 'second\\n'",
      ].join("\n") + "\n",
    );
    const writes: string[] = [];
    const releases: Array<() => void> = [];
    const firstStarted = gate();
    const secondStarted = gate();
    let finished = false;
    const logger = {
      path: join(root, "run.log"),
      write: (text: string): Promise<string> => {
        writes.push(text);
        if (writes.length === 1) firstStarted.resolve();
        if (writes.length === 2) secondStarted.resolve();
        return new Promise<string>((resolve) => {
          releases.push(() => resolve(logger.path));
        });
      },
    };
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      signal: new AbortController().signal,
      clock,
      logger,
    });
    void running.then(() => {
      finished = true;
    });
    try {
      await firstStarted.promise;
      expect(writes).toEqual([`${first}\n`]);
      writeFileSync(release, "go");
      releases[0]?.();
      await secondStarted.promise;
      expect(writes).toEqual([`${first}\n`, "second\n"]);
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      expect(finished).toBe(false);
      releases[1]?.();
      const outcome = await running;
      expect(outcome.exitCode).toBe(0);
      expect(finished).toBe(true);
      expect(writes).toEqual([`${first}\n`, "second\n"]);
      expect(clock.pending).toBe(0);
    } finally {
      writeFileSync(release, "go");
      for (const releaseWrite of releases) releaseWrite();
      await running.catch(() => undefined);
    }
  });

  test("a line given a stdin reads what is written to it, a live log has each line at once, and its own environment is all it sees", async () => {
    const root = await tempRoot();
    process.env.OPERAD_LINE_TEST = "of the server";
    const lines: string[] = [];
    let write: (text: string) => void = () => undefined;
    const first = gate();
    const clock = manualClock();
    const running = runLine({
      line: "echo \"seen:$OPERAD_LINE_TEST:$GIVEN\"; read -r said; echo \"said:$said\"",
      cwd: root,
      env: { PATH: process.env.PATH ?? "", GIVEN: "given" },
      ownEnv: true,
      live: true,
      stdin: (writer) => {
        write = writer;
      },
      signal: new AbortController().signal,
      clock,
      logger: {
        path: join(root, "run.log"),
        write: (text) => {
          lines.push(text);
          first.resolve();
          return Promise.resolve(text);
        },
      },
    });
    try {
      // No clock moved: the line did not wait for the log's flush.
      await first.promise;
      expect(lines).toEqual(["seen::given\n"]);
      write("hello\n");
      expect((await running).exitCode).toBe(0);
      expect(lines.join("")).toBe("seen::given\nsaid:hello\n");
    } finally {
      delete process.env.OPERAD_LINE_TEST;
    }
  });

  test("a line that says it waits for the machine lock spends no timeout while it waits", async () => {
    const root = await tempRoot();
    const ready = join(root, "ready");
    const release = join(root, "release");
    const script = join(root, "wait.sh");
    writeFileSync(
      script,
      [
        `printf '%s\\n' '${CHECK_MACHINE_WAIT_PREFIX} held by another check'`,
        `touch '${ready}'`,
        waitLine(release),
        "printf 'resumed\\n'",
        waitLine(join(root, "never")),
      ].join("\n") + "\n",
    );
    const lines: string[] = [];
    const waiters: (() => void)[] = [];
    const waitForLines = async (count: number): Promise<void> => {
      while (lines.length < count) {
        await new Promise<void>((resolve) => waiters.push(resolve));
      }
    };
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      live: true,
      timeoutMs: 1000,
      clock,
      timeoutHold: (line) => line.startsWith(CHECK_MACHINE_WAIT_PREFIX),
      signal: new AbortController().signal,
      logger: {
        path: join(root, "run.log"),
        write: (text) => {
          for (const line of text.split("\n").filter((item) => item.length > 0)) lines.push(line);
          for (const resolve of waiters.splice(0)) resolve();
          return Promise.resolve(join(root, "run.log"));
        },
      },
    });
    try {
      await waitForFile(ready);
      await waitForLines(1);
      clock.advance(10_000);
      writeFileSync(release, "go\n");
      const next = await Promise.race([
        waitForLines(2).then(() => "line" as const),
        running.then(() => "ended" as const),
      ]);
      expect(next).toBe("line");
      expect(lines).toEqual([`${CHECK_MACHINE_WAIT_PREFIX} held by another check`, "resumed"]);
      clock.advance(1000);
      const outcome = await running;
      expect(outcome.timedOut).toBe(true);
    } finally {
      writeFileSync(release, "go\n");
      await running.catch(() => undefined);
    }
  });

  test("a command line's timeout does not count the time it waits for the machine lock", async () => {
    const root = await tempRoot();
    const release = join(root, "release");
    const script = join(root, "wait.sh");
    writeFileSync(
      script,
      [
        `printf '%s\\n' '${CHECK_MACHINE_WAIT_PREFIX} held by another check'`,
        waitLine(release),
        "printf 'done\\n'",
      ].join("\n") + "\n",
    );
    const clock = manualClock();
    const logger = {
      path: join(root, "command.log"),
      write: (text: string): Promise<string> => Promise.resolve(text),
      cap: (): Promise<number> => Promise.resolve(0),
    };
    const running = runCommandLine({
      line: `sh '${script}'`,
      cwd: root,
      logger,
      timeoutSecs: 10,
      timerClock: clock,
      signal: new AbortController().signal,
    });
    try {
      await clock.when(() => clock.scheduled >= 2);
      clock.advance(20_000);
      writeFileSync(release, "go\n");
      const outcome = await running;
      expect(outcome.passed).toBe(true);
      expect(outcome.timedOut).toBe(false);
    } finally {
      writeFileSync(release, "go\n");
      await running.catch(() => undefined);
    }
  });

  test("a line too long to hold the timeout is treated as a non-match", async () => {
    const root = await tempRoot();
    const release = join(root, "release");
    const script = join(root, "long.sh");
    const long = "x".repeat(20_000);
    writeFileSync(
      script,
      [
        `printf '%s\\n' '${CHECK_MACHINE_WAIT_PREFIX} held by another check'`,
        `printf '%s' '${long}'`,
        waitLine(release),
      ].join("\n") + "\n",
    );
    const clock = manualClock();
    const running = runLine({
      line: `sh '${script}'`,
      cwd: root,
      timeoutMs: 1000,
      clock,
      timeoutHold: (line) => line.startsWith(CHECK_MACHINE_WAIT_PREFIX),
      signal: new AbortController().signal,
    });
    try {
      await clock.when(() => clock.scheduled >= 2);
      clock.advance(1000);
      const outcome = await running;
      expect(outcome.timedOut).toBe(true);
    } finally {
      writeFileSync(release, "go\n");
      await running.catch(() => undefined);
    }
  });
});
