/**
 * A server process killed while an automatic review works: it finishes the
 * task's work, waits for the server's review session and writes a marker.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitFile, openWorld } from "./runner-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const world = openWorld({ root });
const task = world.open("one");
const work = await world.adapter.session();
commitFile(work.request.cwd, "one.txt");
work.end("done");
const reviewer = await world.adapter.session();
writeFileSync(join(root, "reviewing"), reviewer.request.cwd);
// The server would be listening; keep the process until the test kills it.
setInterval(() => undefined, 1000);
void task;
