#!/usr/bin/env bun
// A child process for the Dreaming restart test. Its server is up over the
// night, starts the bot's Dreaming, and is killed while that session runs,
// with the store still open.
import { join } from "node:path";
import { FakeAdapter, openBotDreaming, openBots, openChats, openStore, type AgentSession, type AgentStartRequest } from "../../src/index.ts";

const [home, folder, evening, night] = process.argv.slice(2);
if (home === undefined || folder === undefined || evening === undefined || night === undefined) {
  process.stderr.write("usage: dreaming-kill-child <home> <folder> <evening> <night>\n");
  process.exit(2);
}

let now = Number(evening);
const store = openStore({ path: join(home, "store.sqlite"), follow: false, clock: () => now });
const bots = openBots({ store, home });
bots.apply({ id: "helper", name: "Helper", folder, agent: "fake", skillPaths: [], dreaming: true });
/** The session of Dreaming begins, and the server is killed. */
class KillingAdapter extends FakeAdapter {
  override start(request: AgentStartRequest): Promise<AgentSession> {
    process.kill(process.pid, "SIGKILL");
    return super.start(request);
  }
}
const chats = openChats({ store, adapters: [new KillingAdapter("fake")] });
const dreaming = openBotDreaming({
  store,
  chats,
  home,
  bots: () => bots.list(),
  log: (line) => process.stderr.write(`${line}\n`),
  clock: () => now,
  reviewing: () => false,
  canPropose: () => true,
});
dreaming.check();
now = Number(night);
dreaming.check();
await dreaming.running("helper");
process.stderr.write("no session of Dreaming started\n");
process.exit(1);
