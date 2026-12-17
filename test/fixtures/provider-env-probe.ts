// Run by test/preload.test.ts: prints what a test and its child still see.

import { test } from "bun:test";
import { spawnSync } from "node:child_process";
import { isRecord } from "../../src/platform/support.ts";

test("probe", () => {
  const names = ["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "AZURE_CLIENT_SECRET"];
  const child = spawnSync(process.execPath, ["-e", "console.log(JSON.stringify(process.env))"]);
  const inherited: unknown = JSON.parse(child.stdout.toString());
  const seen = names.filter(
    (name) => process.env[name] !== undefined || (isRecord(inherited) && name in inherited),
  );
  console.log(`provider names seen: [${seen.join(",")}]`);
});
