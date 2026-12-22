// Which light tests `bash scripts/verify.sh quick` runs for a change.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { importsIn, testsReaching } from "../../scripts/quick.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const IMPORTS: Readonly<Record<string, readonly string[]>> = {
  "test/a.test.ts": ["src/a.ts"],
  "test/b.test.ts": ["test/support.ts"],
  "test/support.ts": ["src/b.ts"],
  "src/a.ts": ["src/shared.ts"],
  "src/b.ts": ["src/shared.ts", "src/c.ts"],
  "src/c.ts": ["src/b.ts"],
};
const TESTS = ["test/a.test.ts", "test/b.test.ts"];

const CASES: readonly (readonly [name: string, changed: readonly string[], run: readonly string[]])[] = [
  ["a file one test imports", ["src/a.ts"], ["test/a.test.ts"]],
  ["a file reached through other files and a cycle", ["src/c.ts"], ["test/b.test.ts"]],
  ["a file both reach", ["src/shared.ts"], TESTS],
  ["a changed test file", ["test/b.test.ts"], ["test/b.test.ts"]],
  ["a file no test imports", ["docs/a.md"], []],
  ["a file every test depends on", ["bunfig.toml"], TESTS],
  ["nothing changed", [], []],
];

describe("the light tests a change reaches", () => {
  for (const [name, changed, run] of CASES) test(name, () => {
    expect(testsReaching(changed, TESTS, (file) => IMPORTS[file] ?? [])).toEqual([...run]);
  });

  test("are found from relative imports, a deleted file included", async () => {
    const root = await tempRoot();
    mkdirSync(join(root, "src", "mod"), { recursive: true });
    writeFileSync(join(root, "src", "mod", "index.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "src", "schema.json"), "{}\n");
    writeFileSync(
      join(root, "src", "a.ts"),
      'import { a } from "./mod";\nimport schema from "./schema.json";\nimport { b } from "./gone.ts";\nimport { c } from "bun";\nexport const all = [a, schema, b, c];\n',
    );
    expect(importsIn(root, "src/a.ts")).toEqual(["src/mod/index.ts", "src/schema.json", "src/gone.ts"]);
  });
});
