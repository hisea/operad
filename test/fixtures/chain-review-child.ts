/** A server process a test kills while the review of a chain code, check, review runs. */

import { join } from "node:path";
import { writeMarker } from "../marker.ts";
import { commits, openChainWorld } from "./chain-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const world = openChainWorld(root);
const task = world.open("restart");
commits(await world.adapter.session(), "a.txt", "Written.");
await world.adapter.session();
writeMarker(join(root, "reached"), task.id);
// Keep the process alive until the test kills it.
setInterval(() => undefined, 1000);
