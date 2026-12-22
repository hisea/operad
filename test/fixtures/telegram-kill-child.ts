// A server process a test kills while a reply runs: it has read a second message
// from Telegram and marked its update handled, and its agent has not answered
// whether it takes it.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openStore } from "../../src/index.ts";
import { TelegramSource } from "../../src/connection/telegram/index.ts";
import { FakeApi, openTelegramChats, update } from "../connection/telegram/support.ts";

const root = process.argv[2];
if (root === undefined) throw new Error("give the test's folder");

const home = join(root, "home");
const store = openStore({ path: join(root, "store.sqlite"), clock: () => 1_700_000_000_000 });
const { adapter, chats } = openTelegramChats(store, home);
const api = new FakeApi();
const source = new TelegramSource({
  api,
  store,
  chats,
  home,
  allowed: [42],
  defaultBot: "default",
  clock: () => 1_700_000_000_000,
  wait: async () => undefined,
});
api.updates = [update(100, 42, 42, "start")];
await source.poll();
const session = await adapter.session();
const asked = Promise.withResolvers<void>();
session.sendMessage = () => {
  asked.resolve();
  return new Promise<boolean>(() => undefined);
};
api.updates = [update(101, 42, 42, "do not commit yet")];
await source.poll();
await asked.promise;
writeFileSync(join(root, "taken-update"), "yes");
// Keep the process alive until the test kills it.
setInterval(() => undefined, 1000);
