/**
 * A server process that a test kills in the middle of a task: it opens the
 * task, lets `rounds - 1` rounds end with work the check refuses, and in the
 * last one writes a marker and waits to be killed.
 *
 * With `merges` in place of the rounds, one task merges and another waits for
 * it. With `before <cause> <n>` or `after <cause> <n>`, the round of a task is
 * cut off with a file not committed, it goes on by a reply, and the process
 * stands still right before or after its nth task write of that cause.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeMarker } from "../marker.ts";
import { commitFile, openWorld } from "./runner-world.ts";

const [root, mode, extra, nth] = process.argv.slice(2);
if (root === undefined) throw new Error("give the test's folder");

const world = openWorld({ root });
const marker = join(root, "working");

async function merges(): Promise<void> {
  const ids: string[] = [];
  for (const name of ["one", "two"]) {
    ids.push(world.open(name).id);
    const session = await world.adapter.session();
    commitFile(session.request.cwd, `${name}.txt`);
    session.end("done");
    await world.reach(ids.at(-1) ?? "", (task) => task.accepted);
  }
  writeMarker(marker, ids.join(" "));
}

async function cutOff(before: boolean): Promise<void> {
  let left = Number(nth);
  const putMany = world.store.putMany.bind(world.store);
  world.store.putMany = (writes, cause) => {
    const here = cause === extra && --left === 0;
    const standStill = (): void => {
      writeMarker(marker, "here");
      // Nothing after this point happens: the test kills the process here.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    };
    if (here && before) standStill();
    const result = putMany(writes, cause);
    if (here) standStill();
    return result;
  };
  const task = world.open("one");
  const session = await world.adapter.session();
  writeFileSync(join(session.request.cwd, "left.txt"), "left\n");
  session.end("wall");
  await world.reach(task.id, (item) => item.state === "pending");
  commitFile(join(root ?? "", "p"), "moved.txt");
  world.runner.tasks.reply(task.id, "Go on.");
}

async function rounds(count: number): Promise<void> {
  const task = world.open("one", { checks: ["test -f feature.txt"] });
  if (extra !== undefined) world.runner.tasks.reply(task.id, extra);
  for (let round = 1; round < count; round += 1) {
    const earlier = await world.adapter.session();
    // The work changes a file, so the check runs and refuses it.
    commitFile(earlier.request.cwd, `round-${round}.txt`);
    earlier.end("done");
  }
  const session = await world.adapter.session();
  writeMarker(marker, session.request.cwd);
}

if (mode === "merges") await merges();
else if (mode === "before" || mode === "after") await cutOff(mode === "before");
else await rounds(Number(mode));
// The server would be listening; keep the process until the test kills it.
setInterval(() => undefined, 1000);
