/**
 * Archives a store and kills its own process at one step of one batch:
 * `bun archive-crash-child.ts <store> <folder> <step> <batch> <now>`.
 */

import { archiveFacts, type ArchiveStep } from "../../src/store/archive.ts";
import { openStore } from "../../src/store/sqlite.ts";

const [path, folder, step, batch, now] = process.argv.slice(2);
if (path === undefined || folder === undefined) throw new Error("the store and the folder are needed");

const store = openStore({ path });
let seen = 0;
await archiveFacts({
  store,
  folder,
  now: () => Number(now),
  batchRows: 4,
  onStep: (at: ArchiveStep) => {
    if (at === step && (seen += 1) === Number(batch)) process.kill(process.pid, "SIGKILL");
  },
});
store.close();
