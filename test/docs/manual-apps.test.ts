/**
 * What the manual says of the apps and of theme files is held to the apps by
 * two tests in desktop/, which are of another TypeScript project. A change of a
 * page alone runs the server's tests, so they run from here too.
 */

import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("the manual names what the apps have, and theme files as the app reads them", () => {
  const done = Bun.spawnSync({
    cmd: [process.execPath, "test", "test/logic/manual-views.test.ts", "test/logic/manual-themes.test.ts"],
    cwd: resolve(import.meta.dir, "../../desktop"),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(done.exitCode === 0 ? "" : done.stderr.toString()).toBe("");
});
