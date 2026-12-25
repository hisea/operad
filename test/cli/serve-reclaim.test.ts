import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { startServe } from "../../src/cli/serve.ts";
import { openStore } from "../../src/store/index.ts";
import { cleanupTempRoots, manualClock, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const MB = 1024 * 1024;

test("a start of the server gives the store's free space back before it serves", async () => {
  const home = join(await tempRoot(), "home");
  mkdirSync(home, { recursive: true });
  const path = join(home, "store.sqlite");
  openStore({ path }).close();
  const database = new Database(path);
  database.run("CREATE TABLE junk (x BLOB)");
  database.run(`INSERT INTO junk VALUES (zeroblob(${110 * MB}))`);
  database.run("DROP TABLE junk");
  database.close();

  const lines: string[] = [];
  const serve = await startServe({ home, port: 0, log: (line) => lines.push(line), clock: manualClock() });
  try {
    expect(statSync(path).size).toBeLessThan(10 * MB);
    expect(lines.filter((line) => line.startsWith("store.sqlite was "))).toHaveLength(1);
  } finally {
    await serve.stop();
  }
});
