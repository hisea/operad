import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { archiveFacts, type ArchiveStep } from "../../src/store/archive.ts";
import { openStore } from "../../src/store/sqlite.ts";
import { archivedRows, storeRows, type RawRow } from "../fixtures/archived-rows.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const CHILD = join(import.meta.dir, "..", "fixtures", "archive-crash-child.ts");
const DAY = 86_400_000;

const STEPS: ArchiveStep[][] = [["written"], ["moved"], ["checked"], ["emptying"], ["emptied"]];

test.each(STEPS)("killed once a batch is %s, every content is in the store, a file or both", async (step) => {
  const root = await tempRoot();
  const path = join(root, "store.sqlite");
  const folder = join(root, "archive", "store");
  const made = openStore({ path, clock: () => 0 });
  for (let n = 0; n < 12; n += 1) made.put("note", "a", { n }, "test");
  made.close();
  const original = storeRows(path);
  const due = original.slice(0, -1);

  // The second batch, so that one is done, one is cut and one is not begun.
  const child = Bun.spawn([process.execPath, CHILD, path, folder, step, "2", String(4 * DAY)], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  await child.exited;
  expect(child.signalCode).toBe("SIGKILL");

  /** The content of each due fact, wherever it is now. */
  const found = (): readonly RawRow[] => {
    const files = new Map(archivedRows(folder).map((row) => [row.seq, row]));
    const stored = storeRows(path);
    return due.map((row) => {
      const now = stored.find((other) => other.seq === row.seq);
      const held = now?.payload === null ? files.get(row.seq) : now;
      if (held === undefined) throw new Error(`fact ${row.seq} is in neither`);
      return held;
    });
  };
  expect(found()).toEqual([...due]);
  const emptiedByThen = storeRows(path).filter((row) => row.payload === null).length;
  expect(emptiedByThen).toBe(step === "emptied" ? 8 : 4);

  // The next pass finishes, and takes away what was half written.
  const store = openStore({ path });
  await archiveFacts({ store, folder, now: () => 4 * DAY });
  store.close();
  expect(found()).toEqual([...due]);
  expect(storeRows(path).filter((row) => row.payload === null)).toHaveLength(11);
  expect(existsSync(folder) && readdirSync(folder).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});
