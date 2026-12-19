/**
 * Stopping a worker-node run ends its process group, including when the
 * server is killed and when the connection drops. A real child stands in for
 * the server, as the other crash tests do.
 */
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { placeResetScript, placeRunScript } from "../../src/projects/node-session.ts";
import {
  alive,
  checkedPid,
  cleanupTempRoots,
  tempRoot,
  waitForGone,
  waitForPid,
} from "../support.ts";

afterAll(cleanupTempRoots);

const SERVER = join(import.meta.dir, "..", "fixtures", "worker-node-server.ts");
const DROP = join(import.meta.dir, "..", "fixtures", "worker-node-drop.ts");

test("killing the server ends the watched command", async () => {
  const root = await tempRoot();
  const pidFile = join(root, "command.pid");
  const marker = join(root, "ended");
  const child = Bun.spawn([process.execPath, SERVER], {
    cwd: root,
    env: { ...process.env, OPERAD_NODE_PID: pidFile, OPERAD_NODE_MARKER: marker },
    stdout: "ignore",
    stderr: "pipe",
  });
  const childPid = checkedPid(child.pid, "the server child");
  let commandPid: number | undefined;
  try {
    commandPid = await waitForPid(pidFile);
    process.kill(childPid, "SIGKILL");
    await child.exited;
    await waitForGone(commandPid, 8_000);
  } finally {
    if (commandPid !== undefined && alive(commandPid)) {
      try {
        process.kill(commandPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    try {
      process.kill(childPid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

test("the connection dropping ends the command group on the node", async () => {
  const root = await tempRoot();
  const tree = join(root, "tree");
  const pgid = join(root, "place.pgid");
  mkdirSync(tree);
  writeFileSync(
    join(root, "run.sh"),
    placeRunScript({ tree, pgid, line: "sleep 300" }),
  );
  const parent = Bun.spawn([process.execPath, DROP], {
    env: { ...process.env, OPERAD_NODE_SCRIPT: join(root, "run.sh") },
    stdout: "ignore",
    stderr: "pipe",
  });
  const parentPid = checkedPid(parent.pid, "the session parent");
  let commandPid: number | undefined;
  try {
    commandPid = await waitForPid(pgid);
    process.kill(parentPid, "SIGKILL");
    await parent.exited;
    await waitForGone(commandPid, 8_000);
  } finally {
    if (commandPid !== undefined && alive(commandPid)) {
      try {
        process.kill(commandPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    try {
      process.kill(parentPid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
});

test("a later run kills a leftover of that place before it resets the tree", async () => {
  const root = await tempRoot();
  const folder = join(root, "folder");
  const bare = join(folder, "repo.git");
  const pgid = join(folder, "place-0.pgid");
  mkdirSync(folder);
  const leftover = spawn("sleep", ["300"], {
    stdio: "ignore",
    detached: true,
  });
  leftover.unref();
  const leftoverPid = checkedPid(leftover.pid, "the leftover");
  writeFileSync(pgid, `${leftoverPid}\n`);
  const script = join(root, "reset.sh");
  writeFileSync(script, placeResetScript(folder, bare, pgid));
  try {
    const reset = Bun.spawn(["bash", script], { stdout: "pipe", stderr: "pipe" });
    const code = await reset.exited;
    const out = await new Response(reset.stdout).text();
    const err = await new Response(reset.stderr).text();
    expect({ code, out, err }).toEqual({ code: 0, out: "ready\n", err: "" });
    await waitForGone(leftoverPid, 8_000);
  } finally {
    if (alive(leftoverPid)) {
      try {
        process.kill(leftoverPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
});
