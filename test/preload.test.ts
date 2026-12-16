import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("a test run and its children start without the machine's provider keys", () => {
  const run = Bun.spawnSync([process.execPath, "test", "./test/fixtures/provider-env-probe.ts"], {
    cwd: ROOT,
    env: {
      ...process.env,
      GEMINI_API_KEY: "a-real-looking-key",
      ANTHROPIC_API_KEY: "a-real-looking-key",
      AZURE_CLIENT_SECRET: "a-real-looking-secret",
    },
  });
  expect(`${run.stdout.toString()}${run.stderr.toString()}`).toContain("provider names seen: []");
  expect(run.exitCode).toBe(0);
});
