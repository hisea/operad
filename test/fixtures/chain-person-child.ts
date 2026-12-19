/** A server process a test kills while a chain code, look, check waits for the person. */

import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commits, openChainWorld } from "./chain-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const world = openChainWorld(root);
const task = world.open("restart");
commits(await world.adapter.session(), "a.txt", "Written.");
await world.asked(task.id);
// Renamed into place, so that the test never reads it half written.
writeFileSync(join(root, "reached.part"), task.id);
renameSync(join(root, "reached.part"), join(root, "reached"));
// Keep the process alive until the test kills it.
setInterval(() => undefined, 1000);
