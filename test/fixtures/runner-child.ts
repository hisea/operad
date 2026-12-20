/**
 * A server process that a test kills in the middle of a task: it opens the
 * task, lets `rounds - 1` rounds end with work the check refuses, and in the
 * last one writes a marker and waits to be killed.
 */

import { join } from "node:path";
import { writeMarker } from "../marker.ts";
import { commitFile, openWorld } from "./runner-world.ts";

const root = process.argv[2];
const rounds = Number(process.argv[3]);
if (root === undefined) throw new Error("give the test's folder");

const world = openWorld({ root });
const task = world.open("one", { checks: ["test -f feature.txt"] });
const extra = process.argv[4];
if (extra !== undefined) world.runner.tasks.reply(task.id, extra);
for (let round = 1; round < rounds; round += 1) {
  const earlier = await world.adapter.session();
  // The work changes a file, so the check runs and refuses it.
  commitFile(earlier.request.cwd, `round-${round}.txt`);
  earlier.end("done");
}
const session = await world.adapter.session();
writeMarker(join(root, "working"), session.request.cwd);
// The server would be listening; keep the process until the test kills it.
setInterval(() => undefined, 1000);
