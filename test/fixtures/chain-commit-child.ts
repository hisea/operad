/**
 * A server process a test kills between the commit it makes of a link's work
 * and the store write that ends the link: `own` at the chain's own link, `link`
 * at a link with a task of its own. It stands still inside that write.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeMarker } from "../marker.ts";
import { openChainWorld, says } from "./chain-world.ts";

const root = process.argv[2];
const stage = process.argv[3];
if (root === undefined || stage === undefined) throw new Error("give the test's folder and the point");

const world = openChainWorld(root);
const standsAt = stage === "own" ? "tasks:work-finished" : "tasks:agent-link-finished";
let wanted = "";
const putMany = world.store.putMany.bind(world.store);
world.store.putMany = (writes, cause) => {
  if (writes.some((write) => write.type === "task" && write.id === wanted) && cause === standsAt) {
    writeMarker(join(root, "reached"), wanted);
    // Nothing after this point happens: the test kills the process here.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  return putMany(writes, cause);
};
const task = world.open("restart");
wanted = task.id;
for (const name of stage === "own" ? ["image.txt"] : ["image.txt", "code.txt"]) {
  const session = await world.adapter.session();
  writeFileSync(join(session.request.cwd, name), "work\n");
  says(session, `Left ${name}.`);
}
// Keep the process alive until the test kills it.
setInterval(() => undefined, 1000);
