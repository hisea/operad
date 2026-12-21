import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../../../src/agents/claude/index.ts";
import { claudeContextWindow } from "../../../src/agents/claude/protocol.ts";
import type { AgentEvent, AgentSession } from "../../../src/agents/index.ts";
import { assistant, fakeSpawn, result, SESSION, streamBlock, systemInit, type FakeStep } from "./fake-claude.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function endOf(session: AgentSession): Promise<Extract<AgentEvent, { type: "end" }>> {
  for await (const event of session.events) if (event.type === "end") return event;
  throw new Error("the session ended without an end event");
}

async function runWith(modelUsage: Record<string, unknown>, model?: string, before: FakeStep[] = []) {
  const root = mkdtempSync(join(tmpdir(), "operad-claude-window-"));
  roots.push(root);
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const steps: FakeStep[] = [
    { say: systemInit() },
    ...before,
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

function boundary(trigger: "auto" | "manual", pre: number, post?: number): FakeStep {
  return {
    say: {
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger, pre_tokens: pre, ...(post === undefined ? {} : { post_tokens: post }) },
      uuid: "00000000-0000-4000-8000-00000000000c",
      session_id: SESSION,
    },
  };
}

describe("a compaction claude does on its own", () => {
  test("its compact_boundary ends the turn with a compaction that had no save turn", async () => {
    const end = await runWith({}, undefined, [boundary("auto", 180_000, 20_000)]);
    expect(end.compaction).toEqual({ reason: "threshold", before: 180_000, after: 20_000, flushed: false });
  });

  test("one the person asked for is manual, and a turn without one has no compaction", async () => {
    const manual = await runWith({}, undefined, [boundary("manual", 50_000)]);
    expect(manual.compaction).toEqual({ reason: "manual", before: 50_000, flushed: false });
    const none = await runWith({});
    expect(none.compaction).toBeUndefined();
  });
});

describe("a turn that reported a compaction and then did not finish", () => {
  async function start(steps: FakeStep[]): Promise<AgentSession> {
    const root = mkdtempSync(join(tmpdir(), "operad-claude-window-"));
    roots.push(root);
    const work = join(root, "work");
    mkdirSync(work, { recursive: true });
    const adapter = new ClaudeAdapter({
      env: { ...process.env },
      spawnClaudeCodeProcess: fakeSpawn({ steps }, join(root, "record.jsonl"), () => undefined),
    });
    return adapter.start({ cwd: work, prompt: "go", access: { level: "edits" } });
  }

  test("a claude that ends without a result still carries the compaction in its failure", async () => {
    const session = await start([{ say: systemInit() }, boundary("auto", 180_000, 20_000), { exit: 1 }]);
    const end = await endOf(session);
    expect(end.reason).toBe("failed");
    expect(end.compaction).toEqual({ reason: "threshold", before: 180_000, after: 20_000, flushed: false });
  });

  test("a turn stopped after the compaction still carries it", async () => {
    const session = await start([{ say: systemInit() }, boundary("auto", 180_000, 20_000), ...streamBlock("text", "after"), { hang: true }]);
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    for await (const event of session.events) {
      if (event.type === "text") void session.stop();
      if (event.type === "end") end = event;
    }
    expect(end?.reason).toBe("cancelled");
    expect(end?.compaction).toEqual({ reason: "threshold", before: 180_000, after: 20_000, flushed: false });
  });
});
