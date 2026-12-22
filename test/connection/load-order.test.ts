/**
 * Each module of the bots' sessions and tools loads when it is the first one
 * imported, in a process of its own: a list one of them reads from a module
 * that is still loading fails only in some import orders, and the server has
 * just one of them. This file imports none of them itself, or a fault would
 * stop it from loading and no test would name it.
 */

import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const CONNECTION = join(import.meta.dir, "..", "..", "src", "connection");

describe("loaded first, alone", () => {
  test.concurrent.each([
    "offered.ts",
    "bot-files.ts",
    "bot-own-tools.ts",
    "bot-memory-tools.ts",
    "bot-apart.ts",
    "bot-review.ts",
    "bot-dreaming.ts",
    "bot-session.ts",
    "project-tools.ts",
    "resources.ts",
  ])("%s", async (name) => {
    const child = Bun.spawn(["bun", "-e", `await import(${JSON.stringify(join(CONNECTION, name))})`], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    const said = await new Response(child.stderr).text();
    expect([await child.exited, said]).toEqual([0, ""]);
  });
});
