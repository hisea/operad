/**
 * What codex, grok and agy share: they cannot be held to a level below full, so
 * a run that asks for one is refused, and a run whose level is lowered stops.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgyAdapter } from "../../src/agents/agy/index.ts";
import { CodexAdapter, type CodexAdapterOptions } from "../../src/agents/codex/index.ts";
import { GrokAdapter } from "../../src/agents/grok/index.ts";
import type { AccessProfile, AgentAdapter } from "../../src/agents/index.ts";
import { cleanStandInRoots, standIn } from "./stand-in-root.ts";
import { cleanupTempRoots, manualClock, runSession, waitForGone, waitForPid } from "./support.ts";

afterAll(cleanupTempRoots);
afterEach(cleanStandInRoots);

type Agent = "codex" | "grok" | "agy";
type Clocked = Pick<CodexAdapterOptions, "clock" | "watchLevel">;

function program(path: string): readonly [string, string] {
  return [process.execPath, fileURLToPath(new URL(path, import.meta.url))];
}

/** The agent over its stand-in; `working` is the mode in which it waits, a call still to be asked about. */
const AGENTS: Record<Agent, { prefix: string; working: string; adapter: (root: string, options: Clocked) => AgentAdapter }> = {
  codex: {
    prefix: "FAKE_CODEX",
    working: "permission-gate",
    adapter: (_root, options) => new CodexAdapter({ command: program("./codex/fake-codex-app-server.ts"), ...options }),
  },
  grok: {
    prefix: "FAKE_GROK",
    working: "gated",
    adapter: (_root, options) => new GrokAdapter({ command: program("./grok/fake-grok-acp-server.ts"), ...options }),
  },
  agy: {
    prefix: "FAKE_AGY",
    working: "gated",
    adapter: (root) => new AgyAdapter({ command: program("./agy/fake-agy-acp-server.ts"), geminiDir: join(root, "gemini-home") }),
  },
};

async function run(agent: Agent, mode: string, options: Clocked = {}) {
  const env = await standIn(AGENTS[agent].prefix, mode, { FAKE_CODEX_COMMAND: "touch hi" });
  return { env, adapter: AGENTS[agent].adapter(env.root, options) };
}

/** A chat's directory with a live level file, and the profile that reads it. */
function live(root: string, level: string): { readonly access: AccessProfile; write(level: string): void } {
  const directory = join(root, "chat");
  mkdirSync(directory, { recursive: true });
  const levelFile = join(directory, "access.json");
  const write = (next: string): void => writeFileSync(levelFile, JSON.stringify({ access: { denyPaths: [directory] }, level: next }));
  write(level);
  return { access: { level: "full", levelFile, denyPaths: [directory] }, write };
}

describe("a run held below full access is refused before the agent starts", () => {
  test.each<{ agent: Agent; asked: string; access: AccessProfile; message: string }>([
    { agent: "codex", asked: "a read-only directory", access: { readOnly: true }, message: "full access level" },
    { agent: "codex", asked: "the level plan", access: { level: "plan" }, message: "full access level" },
    { agent: "codex", asked: "the level ask", access: { level: "ask" }, message: "full access level" },
    { agent: "codex", asked: "the level edits", access: { level: "edits" }, message: "full access level" },
    { agent: "grok", asked: "the level edits", access: { level: "edits" }, message: "full access level" },
    { agent: "grok", asked: "a read-only directory", access: { readOnly: true }, message: "read-only" },
    { agent: "agy", asked: "the level edits", access: { level: "edits" }, message: "full access level" },
  ])("$agent asked for $asked", async ({ agent, access, message }) => {
    const { env, adapter } = await run(agent, "done");
    const { end } = await runSession(await adapter.start({ cwd: env.root, prompt: "hello", access }));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain(message);
    expect(env.sent()).toEqual([]);
  });

  test.each<{ agent: Agent; level: string }>([
    { agent: "codex", level: "plan" },
    { agent: "grok", level: "ask" },
    { agent: "grok", level: "plan" },
  ])("$agent when the live level is already $level", async ({ agent, level }) => {
    const { env, adapter } = await run(agent, "done");
    const { access } = live(env.root, level);
    const { end } = await runSession(await adapter.start({ cwd: env.root, prompt: "hello", access }));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("full access level");
    expect(env.sent()).toEqual([]);
  });
});

describe.each<Agent>(["codex", "grok"])("a %s run whose live level is lowered below full", (agent) => {
  /** The run failed for the level, and the agent was ended: not answered, not asked to stop its turn. */
  async function stopped(env: Awaited<ReturnType<typeof run>>["env"], pid: number, running: ReturnType<typeof runSession>) {
    const { end } = await running;
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("lowered to ask");
    expect(env.sent().filter((line) => "permissionResponse" in line || line["method"] === "session/cancel")).toEqual([]);
    await waitForGone(pid);
  }

  test("stops at once", async () => {
    const { env, adapter } = await run(agent, AGENTS[agent].working);
    const level = live(env.root, "full");
    const running = runSession(await adapter.start({ cwd: env.root, prompt: "x", access: level.access }));
    const pid = await waitForPid(env.marker);
    level.write("ask");
    await stopped(env, pid, running);
  });

  test("is stopped by the timer when the directory watch misses it", async () => {
    const clock = manualClock();
    const { env, adapter } = await run(agent, AGENTS[agent].working, { clock, watchLevel: () => () => undefined });
    const level = live(env.root, "full");
    const running = runSession(await adapter.start({ cwd: env.root, prompt: "x", access: level.access }));
    const pid = await waitForPid(env.marker);
    const tick = async (): Promise<void> => {
      await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms === 500));
      clock.fireTimeoutsOf(500);
    };
    // The check by the timer finds nothing while the level is full.
    await tick();
    level.write("ask");
    await tick();
    await stopped(env, pid, running);
  });
});
