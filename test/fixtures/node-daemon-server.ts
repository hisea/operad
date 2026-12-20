/**
 * A server with only the worker node endpoint, as a child a test can kill.
 * Its home, port, version and heartbeat come from the environment; it prints
 * `ready <port>`, a join code when `NODE_JOIN` names a node, and every line it
 * logs, one per line on stdout.
 */

import { join } from "node:path";
import { createJoinCode, loadServerKey } from "../../src/connection/node-keys.ts";
import { startNodeLink } from "../../src/connection/node-link.ts";
import { systemClock } from "../../src/platform/process-group.ts";
import { openStore } from "../../src/store/index.ts";

const home = process.env.NODE_TEST_HOME ?? "";
const commit = process.env.NODE_TEST_COMMIT ?? "";
const root = process.env.NODE_TEST_SOURCE ?? "";
const say = (line: string): void => void process.stdout.write(`${line}\n`);
const store = openStore({ path: join(home, "store.sqlite") });
const link = startNodeLink({
  store,
  key: loadServerKey(home),
  version: { commit, root },
  clock: systemClock,
  now: Date.now,
  log: say,
  heartbeatMs: Number(process.env.NODE_TEST_HEARTBEAT_MS ?? "5000"),
});
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.NODE_TEST_PORT ?? "0"),
  idleTimeout: 0,
  fetch: (request) => link.answer(request, () => server.timeout(request, 0)),
});
const node = process.env.NODE_JOIN;
if (node !== undefined) say(`code ${createJoinCode(store, node, Date.now()).code}`);
say(`ready ${server.port}`);
