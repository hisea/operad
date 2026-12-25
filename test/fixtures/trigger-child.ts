/**
 * Runs a trigger and is killed by itself at the write that opens a task:
 * `before` it, or `after` it. Argv: the test's root folder, then either word.
 */

import { openWorld } from "./runner-world.ts";

const [root, when] = process.argv.slice(2);
if (root === undefined || (when !== "before" && when !== "after")) throw new Error("usage: <root> before|after");

const world = openWorld({ root, follow: false });
const putMany = world.store.putMany.bind(world.store);
world.store.putMany = (writes, cause) => {
  if (cause !== "tasks:open") return putMany(writes, cause);
  if (when === "before") process.kill(process.pid, "SIGKILL");
  const stored = putMany(writes, cause);
  process.kill(process.pid, "SIGKILL");
  return stored;
};
world.runner.tick();
await world.runner.triggersSettled();
throw new Error("no task was opened");
