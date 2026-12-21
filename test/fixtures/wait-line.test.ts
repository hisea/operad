import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  checkedPid,
  cleanupTempRoots,
  killGroupsNaming,
  makeDirectory,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";
import { holdLine, waitLine } from "./wait-line.ts";

afterAll(cleanupTempRoots);

// How a shell ended: its exit code, or the signal that killed it.
interface Shell {
  readonly ended: Promise<number | NodeJS.Signals | null>;
}

// Runs a shell line in a group of its own, once it has written `ready`.
async function shell(line: string, ready: string): Promise<Shell> {
  const child = spawn("sh", ["-c", `: > '${ready}'; ${line}`], { detached: true, stdio: "ignore" });
  const ended = new Promise<number | NodeJS.Signals | null>((resolve) =>
    child.once("exit", (code, signal) => resolve(signal ?? code)),
  );
  await waitForFile(ready);
  return { ended };
}

/** A process that only lives to be the starter a line watches. */
function starter(): ReturnType<typeof Bun.spawn> {
  return Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
}

for (const [name, line] of [
  ["a wait for a file", (folder: string, pid: number) => waitLine(join(folder, "release"), pid)],
  ["a held command", holdLine],
] as const) {
  test(`${name} ends when its folder is gone`, async () => {
    const root = await tempRoot();
    const folder = join(root, "waited");
    await makeDirectory(folder);
    const child = await shell(line(folder, process.pid), join(root, "ready"));
    try {
      rmSync(folder, { recursive: true, force: true });
      expect(await child.ended).toBe(0);
    } finally {
      await killGroupsNaming(root);
    }
  });

  test(`${name} ends when its starter is gone`, async () => {
    const root = await tempRoot();
    const parent = starter();
    const pid = checkedPid(parent.pid, "the starter pid");
    try {
      const child = await shell(line(root, pid), join(root, "ready"));
      parent.kill("SIGKILL");
      await parent.exited;
      expect(await child.ended).toBe(0);
    } finally {
      parent.kill("SIGKILL");
      await killGroupsNaming(root);
    }
  });
}

test("killing by folder ends a shell and its child though both ignore TERM", async () => {
  const root = await tempRoot();
  const childFile = join(root, "child.pid");
  const child = await shell(
    `trap '' TERM; (trap '' TERM; ${holdLine(root)}) & echo $! > '${childFile}'; wait`,
    join(root, "ready"),
  );
  try {
    const inner = await waitForPid(childFile);
    await killGroupsNaming(root);
    expect(await child.ended).toBe("SIGKILL");
    await waitForGone(inner);
  } finally {
    await killGroupsNaming(root);
  }
});
