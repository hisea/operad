import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

describe("projects git helper", () => {
  test("every git run goes through the module's git helper", () => {
    const directory = join(import.meta.dir, "..", "..", "src", "projects");
    const offenders: string[] = [];
    for (const name of readdirSync(directory)) {
      if (!name.endsWith(".ts") || name === "git.ts") continue;
      const text = readFileSync(join(directory, name), "utf8");
      if (/\bBun\.spawn|\bexecFile|\bchild_process\b|\bspawnSync\b/.test(text)) {
        offenders.push(name);
      }
    }
    expect(offenders).toEqual([]);
  });
});
