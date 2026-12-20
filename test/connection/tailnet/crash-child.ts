/** Starts the node runtime and leaves its loopback proxy listening until it is killed. */

import { join } from "node:path";
import { openStore, TailscaleRuntime } from "../../../src/index.ts";
import { writeMarker } from "../../marker.ts";
import { FakeBinding } from "./support.ts";

const ready = process.argv[2];
const home = process.argv[3];
if (ready === undefined || home === undefined) throw new Error("the crash child needs a ready file and a home");

const runtime = new TailscaleRuntime(
  {
    home,
    store: openStore({ path: join(home, "store.sqlite") }),
    logger: { write: async () => undefined },
    binding: new FakeBinding(),
    target: async () => ({ target: { host: "127.0.0.1", port: 1 } }),
    readAuthKey: async () => undefined,
  },
  { enabled: true, hostname: "operad-crash", controlUrl: undefined, allowUsers: [] },
);
await runtime.start();
const proxy = runtime.proxyUrl();
if (proxy === undefined) throw new Error("the crash child has no proxy");
writeMarker(ready, `${JSON.stringify({ pid: process.pid, proxy })}\n`);
setInterval(() => undefined, 1_000);
