// Runs only through bun run test:real; a plain bun test skips this file.
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { CodexAdapter } from "../../../src/agents/codex/index.ts";
import { cleanupTempRoots, runSession, tempRoot } from "../support.ts";
import { ASK_FOR_THE_WORD, SKILL_WORD, wordSkillIn } from "../skill-folder.ts";

afterAll(cleanupTempRoots);

const present = Bun.which("codex", { PATH: process.env.PATH ?? "" }) !== null;
const enabled =
  process.env.OPERAD_TEST_REAL === "1" &&
  process.env.OPERAD_CODEX_ACCEPTANCE !== undefined &&
  present;

describe("the real codex app-server", () => {
  test.skipIf(!enabled)(
    "a prompt runs to the end with the default command and an unknown cost",
    async () => {
      const root = await tempRoot();
      const adapter = new CodexAdapter();
      const { events, end } = await runSession(
        await adapter.start({ cwd: root, prompt: "Reply with the single word pong.", access: {} }),
      );
      expect(end.reason).toBe("done");
      expect(end.usage?.costMicros).toBeNull();
      expect(end.usage?.outputTokens ?? 0).toBeGreaterThan(0);
      const text = events
        .filter((event): event is Extract<typeof event, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join("");
      expect(text.toLowerCase()).toContain("pong");
      expect(typeof end.sessionId).toBe("string");
    },
    300_000,
  );

  test.skipIf(!enabled)(
    "a skill asked for by its description is read from its file",
    async () => {
      const root = await tempRoot();
      const skill = wordSkillIn(await tempRoot());
      const { events, end } = await runSession(
        await new CodexAdapter().start({ cwd: root, prompt: ASK_FOR_THE_WORD, access: { denyPaths: [skill], readPaths: [skill] }, skills: [skill] }),
      );
      expect(end.reason).toBe("done");
      expect(events.some((event) => event.type === "question")).toBe(false);
      expect(events.map((event) => (event.type === "text" ? event.text : "")).join("")).toContain(SKILL_WORD);
    },
    300_000,
  );
});
