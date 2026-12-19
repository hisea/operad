/**
 * A server process a test kills between the commit it makes of a link's work
 * and the store write that ends the link: `own` at the chain's own link, `link`
 * at a link with a task of its own. It stands still inside that write.
 */

import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openChainWorld, says } from "./chain-world.ts";

const root = process.argv[2];
const stage = process.argv[3];
if (root === undefined || stage === undefined) throw new Error("give the test's folder and the point");

const world = openChainWorld(root);
const standsAt = stage === "own" ? "tasks:work-finished" : "tasks:agent-link-finished";
let wanted = "";
const put = world.store.put.bind(world.store);
world.store.put = (type, id, data, cause) => {
  if (type === "task" && id === wanted && cause === standsAt) {
    writeFileSync(join(root, "reached.part"), id);
    renameSync(join(root, "reached.part"), join(root, "reached"));
    // Nothing after this point happens: the test kills the process here.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  return put(type, id, data, cause);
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
