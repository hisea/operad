// Runs only through bun run test:real; a plain bun test skips this file.
import { afterAll, describe, expect, test } from "bun:test";
import { RadianAdapter } from "../../../src/agents/radian/index.ts";
import { cleanupTempRoots, runSession, tempRoot } from "../support.ts";

afterAll(cleanupTempRoots);

const present = Bun.which("radian", { PATH: process.env.PATH ?? "" }) !== null;
const enabled =
  process.env.OPERAD_TEST_REAL === "1" && process.env.OPERAD_TEST_RADIAN === "1" && present;

describe("the real radian", () => {
  test.skipIf(!enabled)(
    "a prompt runs to the end and names its session",
    async () => {
      const root = await tempRoot();
      const adapter = new RadianAdapter();
      const { end } = await runSession(
        await adapter.start({
          cwd: root,
          prompt: "Reply with exactly the word pong.",
          access: {},
        }),
      );
      expect(end.reason).toBe("done");
      expect(typeof end.sessionId).toBe("string");
      expect((end.sessionId ?? "").length).toBeGreaterThan(0);
    },
    300_000,
  );
});
