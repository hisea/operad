/**
 * A server process that a test kills while two messages are offered to a
 * working agent. With `taken` the agent took both and the chat holds them, but
 * the task was not told before the kill.
 */

import { join } from "node:path";
import { writeMarker } from "../marker.ts";
import { holdMessages } from "./held-session.ts";
import { openWorld } from "./runner-world.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");
const taken = process.argv[3] === "taken";

const world = openWorld({ root });
const task = world.open("one", { checks: ["true"] });
const agent = holdMessages(await world.adapter.session());
await world.runner.reply(task.id, "first message");
await world.runner.reply(task.id, "second message");
await agent.offered(2);
if (taken) {
  const told = Promise.withResolvers<void>();
  let left = 2;
  world.runner.tasks.settleOffer = () => {
    left -= 1;
    if (left === 0) told.resolve();
  };
  agent.answer(0, true);
  agent.answer(1, true);
  await told.promise;
}
writeMarker(join(root, "offered"), "1");
// The server would be listening; keep the process until the test kills it.
setInterval(() => undefined, 1000);
