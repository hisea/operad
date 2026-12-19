import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../../../src/agents/claude/index.ts";
import { claudeContextWindow } from "../../../src/agents/claude/protocol.ts";
import type { AgentEvent, AgentSession } from "../../../src/agents/index.ts";
import { assistant, fakeSpawn, result, streamBlock, systemInit, type FakeStep } from "./fake-claude.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function endOf(session: AgentSession): Promise<Extract<AgentEvent, { type: "end" }>> {
  for await (const event of session.events) if (event.type === "end") return event;
  throw new Error("the session ended without an end event");
}

async function runWith(modelUsage: Record<string, unknown>, model?: string) {
  const root = mkdtempSync(join(tmpdir(), "operad-claude-window-"));
  roots.push(root);
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const steps: FakeStep[] = [
    { say: systemInit() },
    ...streamBlock("text", "the answer"),
    { say: assistant("m1", "the answer") },
    { say: result({ modelUsage }) },
  ];
  const adapter = new ClaudeAdapter({
    env: { ...process.env },
    spawnClaudeCodeProcess: fakeSpawn({ steps }, join(root, "record.jsonl"), () => undefined),
  });
  const session = await adapter.start({
    cwd: work,
    prompt: "go",
    access: { level: "edits" },
    ...(model === undefined ? {} : { model }),
  });
  return endOf(session);
}

describe("the context window of a claude session", () => {
  test("the window is the one claude reports for the model in its result", async () => {
    const end = await runWith({ "claude-fake-1": { contextWindow: 777_000 } });
    expect(end.usage?.contextUsed).toBe(1);
    expect(end.usage?.contextWindow).toBe(777_000);
  });

  test("a result that reports no window leaves the window out, whatever the model's name", async () => {
    const end = await runWith({ "claude-fake-1": {} }, "opus[1m]");
    expect(end.usage?.contextUsed).toBe(1);
    expect(end.usage?.contextWindow).toBeUndefined();
  });

  test("a window of zero is not a window", () => {
    expect(claudeContextWindow({ a: { contextWindow: 0 } }, [])).toBeUndefined();
    expect(claudeContextWindow({ a: { contextWindow: "200000" } }, [])).toBeUndefined();
    expect(claudeContextWindow(undefined, ["a"])).toBeUndefined();
  });

  test("with several models the window is the session model's, and with none named it is left out", () => {
    const usage = { main: { contextWindow: 1_000 }, helper: { contextWindow: 200 } };
    expect(claudeContextWindow(usage, [undefined, "main"])).toBe(1_000);
    expect(claudeContextWindow(usage, ["helper", "main"])).toBe(200);
    expect(claudeContextWindow(usage, ["opus"])).toBeUndefined();
  });
});
