/** A server process killed during the wait after a passing failure. */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { manualClock } from "../manual-clock.ts";
import { openWorld } from "./runner-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const clock = manualClock();
const world = openWorld({ root, clock, follow: false });
world.open("one", { checks: ["test -f feature.txt"], doneBy: "accept" });
const first = await world.adapter.session();
first.end("failed", {
  message: "ECONNRESET: The socket connection was closed unexpectedly",
  retryable: true,
});
await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms === 10_000));
clock.advance(10_000);
const second = await world.adapter.session();
second.end("failed", {
  message: "ECONNRESET: The socket connection was closed unexpectedly",
  retryable: true,
});
await clock.when(() => clock.pending > 0);
writeFileSync(join(root, "waiting"), "1");
setInterval(() => undefined, 1000);
