/** Where a worker node finds claude, and what it says it has when it says hello. */

import { afterAll, describe, expect, test } from "bun:test";
import { realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { claudePath, findNodeClaude } from "../../src/cli/node-agents.ts";
import { installScriptedClaude } from "../fixtures/scripted-claude-install.ts";
import { cleanupTempRoots, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

describe("claude on a worker node", () => {
  test("is looked for on the daemon's PATH and then in the usual folders of the person's home, which a service's has none of", () => {
    const there = new Set(["/home/n/.local/bin", "/home/n/.bun/bin"]);
    const path = claudePath("/usr/bin:/bin", "/home/n", "linux", (folder) => there.has(folder));
    expect(path).toBe("/usr/bin:/bin:/home/n/.local/bin:/home/n/.bun/bin");
  });

  test("is the real file behind what is found, and none when no folder has one", async () => {
    const root = await tempRoot("operad-claude-");
    installScriptedClaude(join(root, "versions"));
    installScriptedClaude(join(root, "empty-bin-made-below"));
    symlinkSync(join(root, "versions", "claude"), join(root, "claude"));
    expect(findNodeClaude(root)).toBe(realpathSync(join(root, "versions", "claude")));
    expect(findNodeClaude(join(root, "nothing"))).toBeUndefined();
  });
});
