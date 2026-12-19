// A server process a test kills while a task's check runs: it opens the task,
// commits work and ends the work round, leaving the check link open.

import { commitFile, openWorld } from "./runner-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const world = openWorld({ root });
const task = world.open("one");
const session = await world.adapter.session();
commitFile(session.request.cwd, "feature.txt");
session.end("done");
void task;
// Keep the process alive until the test kills it while the check runs.
setInterval(() => undefined, 1000);
