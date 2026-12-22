/**
 * A server process a test kills while two task checks wait for one place in
 * the project's checks queue: the first check runs and the second waits.
 */

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { waitForFile, waitUntil } from "../support.ts";
import { commitFile, openWorld } from "./runner-world.ts";
import { waitLine } from "./wait-line.ts";
import { initialParent, waitingEnded } from "./waiting.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const script = (name: string): string =>
  [
    `echo ${name} >> '${join(root, "runs")}'`,
    `touch '${join(root, `started-${name}`)}'`,
    // Watches the test, not this process: a restart must find the killed server's command still running.
    waitLine(join(root, `release-${name}`), initialParent),
  ].join("; ");

// Ends with the test's folder or the test itself, at whatever this is waiting for.
setInterval(() => {
  if (waitingEnded(join(root, "ready"))) process.exit(0);
}, 100);

const world = openWorld({ root });
const one = world.open("one", { checks: [script("a")], doneBy: "accept" });
const first = await world.adapter.session();
commitFile(first.request.cwd, "one.txt");
first.end("done");
await waitForFile(join(root, "started-a"));

const two = world.open("two", { checks: [script("b")], doneBy: "accept" });
const second = await world.adapter.session();
commitFile(second.request.cwd, "two.txt");
second.end("done");
await waitUntil(() => {
  const task = world.runner.tasks.get(two.id);
  return (
    task?.reason === 'queue "checks" is full' ||
    existsSync(join(root, "started-b"))
  );
}, 5000);
writeFileSync(join(root, "ready"), "ready\n");
