import { describe, expect, test } from "bun:test";
import { parseProcessTable, readProcessTable } from "../../src/platform/step-reap.ts";
import { processTree, stopTargets } from "../../src/platform/process-tree.ts";

/**
 * Linux `ps` (procps) form, assumed from the procps manual and its source:
 * `-U <uid> -ww` and one `-o` per column (`pid`, `ppid`, `pgid`, `stat`,
 * `lstart`, `command`). The manual says a single `-o pid=X,comm=Y` varies by
 * personality, so the flags are separate `-o` options. `stat` is `S` for
 * interruptible sleep plus `s` for a session leader (and `l` when threaded),
 * left-aligned in a 4-wide column. `lstart` is the manual's "DDD mmm HH:MM:SS
 * YYY", which drops the day (troff); the assumed form is procps'
 * `%a %b %e %H:%M:%S %Y`, day space-padded (`Sat Dec  9 01:55:58 2026`).
 * macOS `ps` with the same flags prints the day unpadded when it is two digits
 * and pads the command column further; its `sess` column is always 0 and is
 * not requested.
 */
const LINUX_BEFORE = [
  "   100       1    100 Ssl  Sat Dec  9 01:55:58 2026 bun worker",
  "  1200     100   1200 Ss   Sat Dec  9 01:55:58 2026 /bin/sh -c echo $$ > /tmp/tree.pid; sleep 5",
  "  1201    1200   1200 S    Sat Dec  9 01:55:59 2026 sleep 5",
].join("\n");

const LINUX_AFTER = [
  "  1200       1   1200 Ss   Sat Dec  9 01:55:58 2026 /bin/sh -c echo $$ > /tmp/tree.pid; sleep 5",
  "  1201       1   1200 S    Sat Dec  9 01:55:59 2026 sleep 5",
].join("\n");

const MACOS_BEFORE = [
  "   100     1   100 Ss   Sat Dec  9 01:55:58 2026     bun worker",
  "  1200   100  1200 Ss   Sat Dec  9 01:55:58 2026     /bin/sh -c echo $$ > /tmp/tree.pid; sleep 5",
  "  1201  1200  1200 S    Sat Dec  9 01:55:59 2026     sleep 5",
].join("\n");

const MACOS_AFTER = [
  "  1200     1  1200 Ss   Sat Dec  9 01:55:58 2026     /bin/sh -c echo $$ > /tmp/tree.pid; sleep 5",
  "  1201     1  1200 S    Sat Dec  9 01:55:59 2026     sleep 5",
].join("\n");

const WORKER = 100;
const SHELL = 1200;
const SLEEP = 1201;

describe("the process table", () => {
  test("a detached session leader is a descendant on the Linux form and the macOS form while its parent lives", () => {
    for (const text of [LINUX_BEFORE, MACOS_BEFORE]) {
      const rows = parseProcessTable(text);
      const shell = rows.find((row) => row.pid === SHELL);
      expect(shell?.sessionLeader).toBe(true);
      expect(shell?.pgid).toBe(SHELL);
      expect(processTree(rows, WORKER).map((row) => row.pid).sort((a, b) => a - b)).toEqual([
        WORKER,
        SHELL,
        SLEEP,
      ]);
    }
  });

  test("a session leader reparented to init is still a stop target if the table before the signal named it", () => {
    for (const [beforeText, afterText] of [
      [LINUX_BEFORE, LINUX_AFTER],
      [MACOS_BEFORE, MACOS_AFTER],
    ] as const) {
      const before = parseProcessTable(beforeText);
      const after = parseProcessTable(afterText);
      expect(processTree(after, WORKER).map((row) => row.pid)).toEqual([]);
      expect(stopTargets(before, after, WORKER).map((row) => row.pid).sort((a, b) => a - b)).toEqual([
        SHELL,
        SLEEP,
      ]);
    }
  });

  test("the live table parses and includes this process", async () => {
    const rows = await readProcessTable();
    expect(rows.some((row) => row.pid === process.pid)).toBe(true);
    expect(rows.every((row) => row.pid > 1 && !Number.isNaN(row.startSec))).toBe(true);
  });
});
