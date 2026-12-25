import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { reclaimStoreSpace, worthReclaiming } from "../../src/store/index.ts";
import { openStore } from "../../src/store/sqlite.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const MB = 1024 * 1024;

test("a store is rewritten when 30% and 100 MB of it are free and the disk has room for twice the rest", () => {
  const cases: readonly (readonly [number, number, number, boolean])[] = [
    [500, 200, 600, true],
    [500, 200, 599, false],
    [334, 101, 10_000, true],
    [330, 98, 10_000, false],
    [1000, 300, 10_000, true],
    [1000, 299, 10_000, false],
  ];
  for (const [file, free, disk, expected] of cases) {
    const use = { fileBytes: file * MB, freeBytes: free * MB, diskFreeBytes: disk * MB };
    expect([file, free, disk, worthReclaiming(use)]).toEqual([file, free, disk, expected]);
  }
});

describe("giving the free pages back", () => {
  /** A store with `megabytes` of pages that are free. */
  async function bloated(megabytes: number): Promise<string> {
    const path = join(await tempRoot(), "store.sqlite");
    const store = openStore({ path });
    store.put("note", "a", { n: 1 }, "test");
    store.close();
    const database = new Database(path);
    database.run("CREATE TABLE junk (x BLOB)");
    database.run(`INSERT INTO junk VALUES (zeroblob(${megabytes * MB}))`);
    database.run("DROP TABLE junk");
    database.close();
    return path;
  }

  test("the file gets smaller, the log says both sizes, and nothing is lost", async () => {
    const path = await bloated(3);
    const lines: string[] = [];
    reclaimStoreSpace({ path, log: (line) => lines.push(line), minimumBytes: MB });
    expect(statSync(path).size).toBeLessThan(MB);
    expect(lines).toEqual(["store.sqlite was 3 MB and is 0 MB after giving back its free space"]);
    const store = openStore({ path });
    expect(store.get("note", "a")?.data).toEqual({ n: 1 });
    store.close();
  });

  test("a disk without room leaves the file as it is", async () => {
    const path = await bloated(3);
    const size = statSync(path).size;
    const lines: string[] = [];
    reclaimStoreSpace({ path, log: (line) => lines.push(line), minimumBytes: MB, diskFreeBytes: () => 0 });
    expect([statSync(path).size, lines]).toEqual([size, []]);
  });

  test("a failure is told, not thrown, and leaves the file as it is", async () => {
    const path = await bloated(3);
    const before = readFileSync(path);
    const lines: string[] = [];
    const unreadable = (): number => {
      throw new Error("no such disk");
    };
    reclaimStoreSpace({ path, log: (line) => lines.push(line), minimumBytes: MB, diskFreeBytes: unreadable });
    expect(lines).toEqual(["store.sqlite could not give back its free space: no such disk"]);
    expect(readFileSync(path)).toEqual(before);
  });
});
