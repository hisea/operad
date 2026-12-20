import { join } from "node:path";
import { writeMarker } from "../marker.ts";
import { openWorld } from "./runner-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");
const world = openWorld({ root });
const task = world.open("restart");
await world.adapter.session();
writeMarker(join(root, "plan-started"), task.id);
process.stdin.resume();
await new Promise<void>((resolve) => process.stdin.once("end", resolve));
