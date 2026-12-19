/**
 * A server process a test kills at a named point of a chain image, code, check:
 * `working` while the second changing link runs, `returned` while that link runs
 * again after a failed check, `check` while the check itself runs.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { commits, openChainWorld } from "./chain-world.ts";
import { commitFile } from "./runner-world.ts";

const root = process.argv[2];
const stage = process.argv[3];
if (root === undefined || stage === undefined) throw new Error("give the test's folder and the point");

const world = openChainWorld(root);
const task = world.open("restart");
writeFileSync(join(root, "task"), task.id);
commits(await world.adapter.session(), "image.txt", "Drawn.");
const code = await world.adapter.session();
if (stage === "working") {
  commitFile(code.request.cwd, "half.txt");
  writeFileSync(join(root, "reached"), task.id);
} else {
  commits(code, stage === "returned" ? "bad.txt" : "code.txt", "Written.");
  if (stage === "returned") {
    await world.adapter.session();
    writeFileSync(join(root, "reached"), task.id);
  }
}
// Keep the process alive until the test kills it.
setInterval(() => undefined, 1000);
