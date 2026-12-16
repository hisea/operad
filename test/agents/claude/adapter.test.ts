import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter } from "../../../src/agents/claude/index.ts";
import type { AgentEvent, AgentQuestion, AgentSession } from "../../../src/agents/index.ts";
import { fakeSpawn, SESSION, assistant, result, systemInit, streamBlock, type FakeScript, type FakeStep } from "./fake-claude.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "operad-claude-adapter-"));
  roots.push(dir);
  return dir;
}

interface Harness {
  readonly root: string;
  readonly record: string;
  readonly log: (text: string) => void;
  readonly adapter: ClaudeAdapter;
  lines(): Array<Record<string, unknown>>;
}

function setup(
  script: FakeScript,
  options: { readonly env?: Record<string, string | undefined> } = {},
): Harness {
  const root = tempDir();
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const record = join(root, "record.jsonl");
  const logs: string[] = [];
  const log = (text: string): void => {
    logs.push(text);
  };
  const extraEnv = options.env ?? {};
  const adapter = new ClaudeAdapter({
    env: { ...process.env, ...extraEnv },
    spawnClaudeCodeProcess: fakeSpawn(script, record, log),
  });
  return {
    root,
    record,
    log,
    adapter,
    lines: () =>
      existsSync(record)
        ? readFileSync(record, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : [],
  };
}

async function runSession(
  session: AgentSession,
  onEvent?: (event: AgentEvent) => void | Promise<void>,
): Promise<{ readonly events: AgentEvent[]; readonly end: Extract<AgentEvent, { type: "end" }> }> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    await onEvent?.(event);
    if (event.type === "end") end = event;
  }
  if (end === undefined) throw new Error("the session ended without an end event");
  return { events, end };
}

function request(cwd: string, access = {}) {
  return { cwd, prompt: "hello", access };
}

function logWaiter(): {
  readonly log: (text: string) => void;
  waitFor(needle: string): Promise<void>;
} {
  const logs: string[] = [];
  const waiters: Array<() => void> = [];
  const log = (text: string): void => {
    logs.push(text);
    for (const wake of waiters.splice(0)) wake();
  };
  const waitFor = (needle: string): Promise<void> => {
    const check = (): boolean => logs.some((text) => text.includes(needle));
    if (check()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const wake = (): void => {
        if (check()) resolve();
        else waiters.push(wake);
      };
      waiters.push(wake);
    });
  };
  return { log, waitFor };
}

function flagValue(args: readonly string[], flag: string): string | undefined {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

const doneSteps: FakeStep[] = [
  { say: systemInit() },
  ...streamBlock("text", "the answer"),
  { say: assistant("m1", "the answer") },
  { say: result() },
];

describe("the claude adapter session", () => {
  test("starts a session, streams text once, reports tools, usage, cost, context and ends done", async () => {
    const h = setup({ steps: doneSteps });
    const session = await h.adapter.start(request(join(h.root, "work")));
    const { events, end } = await runSession(session);

    const text = events
      .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toBe("the answer");
    const firstText = events.findIndex((event) => event.type === "text");
    const firstUsage = events.findIndex((event) => event.type === "usage");
    expect(firstText).toBeGreaterThanOrEqual(0);
    expect(firstText).toBeLessThan(firstUsage);

    const usage = events.filter((event) => event.type === "usage");
    expect(usage.length).toBeGreaterThan(0);
    expect(end).toEqual({
      type: "end",
      reason: "done",
      sessionId: SESSION,
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        cacheReadTokens: 30,
        cacheWriteTokens: 40,
        costMicros: 12346,
        contextUsed: 1,
      },
    });
  });

  test("reports tool start and end, with a refused call denied and the run going on", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } } },
        { say: assistant("m1", "kept going") },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(request(join(h.root, "work"), { denyCommands: ["rm"] }));
    const { events, end } = await runSession(session);

    const start = events.find((event) => event.type === "tool-start");
    expect(start).toMatchObject({ type: "tool-start", id: "tool-1", name: "Bash" });
    expect(start?.type === "tool-start" ? start.summary : "").toContain("denied by the access profile");
    const toolEnd = events.find((event) => event.type === "tool-end");
    expect(toolEnd).toMatchObject({ type: "tool-end", id: "tool-1", name: "Bash", error: "refused by the access profile" });
    expect(end.reason).toBe("done");
    const reply = h.lines().find((entry) => "askReply" in entry);
    expect(reply).toMatchObject({ askReply: "Bash", answer: { behavior: "deny" } });
    expect(String((reply?.["answer"] as { message?: unknown } | undefined)?.message)).toContain('denyCommands rule "rm"');
  });

  test("an allowed call is let through without a blocked line", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "ls -la" } } },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(request(join(h.root, "work"), { denyCommands: ["rm"] }));
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(h.lines().find((entry) => "askReply" in entry)).toMatchObject({
      askReply: "Bash",
      answer: { behavior: "allow", updatedInput: { command: "ls -la" } },
    });
  });

  test("an askCommands call emits a question and the answer lets the call run once", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push origin main" } } },
        { say: assistant("m1", "pushed") },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(
      request(join(h.root, "work"), { askCommands: ["git push"] }),
    );
    let question: AgentQuestion | undefined;
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question" || question !== undefined) return;
      question = event.question;
      expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
    });
    expect(question?.prompt).toContain("git push origin main");
    expect(question?.choices?.map((choice) => choice.label)).toEqual(["allow_once", "reject_once"]);
    expect(end.reason).toBe("done");
    expect(h.lines().find((entry) => "askReply" in entry)).toMatchObject({
      askReply: "Bash",
      answer: { behavior: "allow" },
    });
  });

  test("a refused askCommands question denies the call and the run goes on", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push origin main" } } },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(
      request(join(h.root, "work"), { askCommands: ["git push"] }),
    );
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      expect(
        await session.answerQuestion(event.question.id, { choices: ["reject_once"], text: "no thanks" }),
      ).toBe(true);
    });
    expect(end.reason).toBe("done");
    const reply = h.lines().find((entry) => "askReply" in entry);
    expect(reply).toMatchObject({ askReply: "Bash", answer: { behavior: "deny" } });
    expect(String((reply?.["answer"] as { message?: unknown } | undefined)?.message)).toContain("no thanks");
  });

  test("a grant in the profile is used once and lets the matching call run", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } } },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(
      request(join(h.root, "work"), {
        denyCommands: ["rm"],
        grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
      }),
    );
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(h.lines().find((entry) => "askReply" in entry)).toMatchObject({
      askReply: "Bash",
      answer: { behavior: "allow" },
    });
  });

  test("resume passes the session id to claude; an unknown one ends failed", async () => {
    const h = setup({
      steps: [{ say: result({ is_error: true, result: `No conversation found with session ID: ${SESSION}` }) }],
    });
    const session = await h.adapter.resume({
      ...request(join(h.root, "work")),
      sessionId: SESSION,
    });
    const { end } = await runSession(session);
    const spawned = h.lines().find((entry) => "spawn" in entry);
    const args = (spawned?.["spawn"] as { args?: string[] } | undefined)?.args ?? [];
    expect(flagValue(args, "--resume")).toBe(SESSION);
    expect(end.reason).toBe("failed");
    expect(end.sessionId).toBe(SESSION);
    expect(end.message).toContain("No conversation found");
  });

  test("a failed result is reported as failed with its message", async () => {
    const h = setup({
      steps: [{ say: systemInit() }, { say: result({ is_error: true, result: "the model fell over" }) }],
    });
    const session = await h.adapter.start(request(join(h.root, "work")));
    const { end } = await runSession(session);
    expect(end).toMatchObject({
      type: "end",
      reason: "failed",
      sessionId: SESSION,
      message: "the model fell over",
    });
  });

  test("a claude that exits with no result ends failed", async () => {
    const h = setup({ steps: [{ say: systemInit() }, { exit: 1 }] });
    const session = await h.adapter.start(request(join(h.root, "work")));
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toBeTruthy();
  });

  test("a resumed session reports this turn's cost, not the saved total", async () => {
    const h = setup(
      {
        steps: [
          { say: systemInit() },
          { say: assistant("m1", "the answer") },
          { say: result({ total_cost_usd: 0.25 }) },
        ],
      },
      { env: { CLAUDE_CONFIG_DIR: "" } },
    );
    const config = join(h.root, "claude");
    const project = join(config, "projects", "-work");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, `${SESSION}.jsonl`),
      `${JSON.stringify({ type: "cost-state", sessionId: SESSION, totalCostUSD: 0.1 })}\n`,
    );
    const adapter = new ClaudeAdapter({
      env: { ...process.env, CLAUDE_CONFIG_DIR: config },
      spawnClaudeCodeProcess: fakeSpawn(
        {
          steps: [
            { say: systemInit() },
            { say: assistant("m1", "the answer") },
            { say: result({ total_cost_usd: 0.25 }) },
          ],
        },
        h.record,
      ),
    });
    const session = await adapter.resume({ ...request(join(h.root, "work")), sessionId: SESSION });
    const { end } = await runSession(session);
    expect(end.usage?.costMicros).toBe(150_000);
  });

  test("a mid-run message reaches claude as a user turn while it runs", async () => {
    const waiter = logWaiter();
    const root = tempDir();
    const work = join(root, "work");
    mkdirSync(work, { recursive: true });
    const record = join(root, "record.jsonl");
    const adapter = new ClaudeAdapter({
      env: { ...process.env },
      spawnClaudeCodeProcess: fakeSpawn(
        { steps: [{ say: systemInit() }, { hang: true }] },
        record,
        waiter.log,
      ),
    });
    const session = await adapter.start(request(work));
    const seen: AgentEvent[] = [];
    const running = (async () => {
      for await (const event of session.events) seen.push(event);
    })();
    await waiter.waitFor("fake-claude-hanging");
    expect(await session.sendMessage("wrap up now")).toBe(true);
    await waiter.waitFor("fake-claude-user-later");
    await session.stop();
    await running;
    const lines = readFileSync(record, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines.find((entry) => "userLater" in entry)).toMatchObject({
      userLater: { role: "user", content: "wrap up now" },
    });
    expect(seen.at(-1)).toMatchObject({ type: "end", reason: "cancelled" });
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("stop ends a hung session once with cancelled and is safe to call again", async () => {
    const waiter = logWaiter();
    const root = tempDir();
    const work = join(root, "work");
    mkdirSync(work, { recursive: true });
    const adapter = new ClaudeAdapter({
      env: { ...process.env },
      spawnClaudeCodeProcess: fakeSpawn(
        { steps: [{ say: systemInit() }, { hang: true }] },
        undefined,
        waiter.log,
      ),
    });
    const session = await adapter.start(request(work));
    const seen: AgentEvent[] = [];
    const running = (async () => {
      for await (const event of session.events) seen.push(event);
    })();
    await waiter.waitFor("fake-claude-hanging");
    await session.stop();
    await session.stop();
    await running;
    expect(seen).toEqual([
      { type: "end", reason: "cancelled", sessionId: SESSION, usage: { costMicros: null } },
    ]);
  });
});
