import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeAdapter, type ClaudeAdapterOptions } from "../../../src/agents/claude/index.ts";
import type { AccessProfile } from "../../../src/agents/access/index.ts";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { runWorker, type WorkerHooks } from "../../../src/agents/claude/worker.ts";
import type { AgentEvent, AgentQuestion, AgentSession } from "../../../src/agents/index.ts";
import {
  fakeSpawn,
  SESSION,
  assistant,
  rateLimit,
  result,
  systemInit,
  streamBlock,
  type FakeScript,
  type FakeStep,
} from "./fake-claude.ts";
import { runSession } from "../support.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "operad-claude-adapter-"));
  roots.push(dir);
  return dir;
}

/** The log of one test: what a fake claude says about itself, awaited. */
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

/** An adapter over a fake claude that plays `script`, working in `work`. */
function setup(
  script: FakeScript,
  options: Partial<Omit<ClaudeAdapterOptions, "env" | "spawnClaudeCodeProcess">> = {},
) {
  const root = tempDir();
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const record = join(root, "record.jsonl");
  const { log, waitFor } = logWaiter();
  const adapter = new ClaudeAdapter({
    env: { ...process.env },
    spawnClaudeCodeProcess: fakeSpawn(script, record, log),
    ...options,
  });
  const lines = (): Array<Record<string, unknown>> =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  /** What the spawn of claude was given. */
  const spawned = () =>
    lines().find((entry) => "spawn" in entry)?.["spawn"] as {
      args: string[];
      plugins: Array<{ dir: string; manifest: Record<string, unknown>; skills: string[] }>;
      env: Record<string, string>;
    };
  /** What `canUseTool` answered, one entry per question of claude's. */
  const replies = () => lines().filter((entry) => "askReply" in entry) as Array<{ answer: Record<string, unknown> }>;
  return { root, work, record, adapter, lines, spawned, replies, waitFor };
}

function request(cwd: string, access: AccessProfile = {}) {
  return { cwd, prompt: "hello", access };
}

const signedOut = (id: string, fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...assistant(id, "Not logged in · Please run /login"),
  error: "authentication_failed",
  ...fields,
});

function flagValue(args: readonly string[], flag: string): string | undefined {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

/** A skill folder for claude to be given. */
function skill(root: string, folder: string, name: string): string {
  const path = join(root, folder);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "SKILL.md"), `---\nname: ${name}\ndescription: x\n---\n\nSay hi.\n`);
  return path;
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
    const session = await h.adapter.start(request(h.work));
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

  test("two text blocks with a tool call between them are paragraphs, and streamed pieces of one block join", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        ...streamBlock("text", "First block."),
        { say: assistant("m1", "First block.") },
        { hook: "PreToolUse", toolName: "Bash", toolUseId: "tool-1", input: { command: "ls" } },
        { hook: "PostToolUse", toolName: "Bash", toolUseId: "tool-1", output: "ok" },
        ...streamBlock("text", "Second block."),
        { say: assistant("m2", "Second block.") },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(request(h.work));
    const { events } = await runSession(session);
    expect(events.some((event) => event.type === "tool-start")).toBe(true);
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("First block.\n\nSecond block.");
  });

  test("a task's model reaches claude's SDK options", async () => {
    const h = setup({ steps: doneSteps });
    const session = await h.adapter.start({ ...request(h.work), model: "task-model" });
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    const spawned = h.lines().find((entry) => "spawn" in entry)?.["spawn"] as
      | { args?: string[] }
      | undefined;
    expect(flagValue(spawned?.args ?? [], "--model")).toBe("task-model");
  });

  test("a request's effort and skills win over the adapter's own", async () => {
    const root = tempDir();
    const own = skill(root, "own", "own-skill");
    const given = skill(root, "given", "given-skill");
    const h = setup({ steps: doneSteps }, { effort: "low", skills: [own] });
    const session = await h.adapter.start({ ...request(h.work), effort: "max", skills: [given] });
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(flagValue(h.spawned().args, "--effort")).toBe("max");
    expect(h.spawned().plugins[0]?.skills).toEqual(["given-skill"]);
  });

  test("an effort the adapter does not know is left to the adapter's own", async () => {
    const h = setup({ steps: doneSteps }, { effort: "low" });
    const { end } = await runSession(await h.adapter.start({ ...request(h.work), effort: "maximum" }));
    expect(end.reason).toBe("done");
    expect(flagValue(h.spawned().args, "--effort")).toBe("low");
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
    const session = await h.adapter.start(request(h.work, { denyCommands: ["rm"] }));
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

  test.each<[string, string, AccessProfile, Record<string, unknown>]>([
    ["an allowed call is let through without a blocked line", "ls -la", { denyCommands: ["rm"] }, {
      behavior: "allow",
      updatedInput: { command: "ls -la" },
    }],
    ["a grant in the profile is used once and lets the matching call run", "rm -rf build", {
      denyCommands: ["rm"],
      grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
    }, { behavior: "allow" }],
  ])("%s", async (_name, command, access, answer) => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command } } },
        { say: result() },
      ],
    });
    const { events, end } = await runSession(await h.adapter.start(request(h.work, access)));
    expect(end.reason).toBe("done");
    expect(events.some((event) => event.type === "question")).toBe(false);
    expect(h.replies()[0]).toMatchObject({ askReply: "Bash", answer });
  });

  test.each<[string, string, string | undefined, Record<string, unknown>]>([
    ["an askCommands call emits a question and the answer lets the call run once", "allow_once", undefined, {
      behavior: "allow",
    }],
    ["a refused askCommands question denies the call and the run goes on", "reject_once", "no thanks", {
      behavior: "deny",
      message: expect.stringContaining("no thanks"),
    }],
  ])("%s", async (_name, choice, text, answer) => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "git push origin main" } } },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(request(h.work, { askCommands: ["git push"] }));
    const questions: AgentQuestion[] = [];
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      questions.push(event.question);
      const given = { choices: [choice], ...(text === undefined ? {} : { text }) };
      expect(await session.answerQuestion(event.question.id, given)).toBe(true);
    });
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("git push origin main");
    expect(questions[0]?.choices?.map((item) => item.label)).toEqual(["allow_once", "reject_once"]);
    expect(end.reason).toBe("done");
    expect(h.replies()[0]).toMatchObject({ askReply: "Bash", answer });
  });

  test("resume passes the session id to claude; an unknown one ends failed", async () => {
    const h = setup({
      steps: [{ say: result({ is_error: true, result: `No conversation found with session ID: ${SESSION}` }) }],
    });
    const session = await h.adapter.resume({
      ...request(h.work),
      sessionId: SESSION,
    });
    const { end } = await runSession(session);
    expect(flagValue(h.spawned().args, "--resume")).toBe(SESSION);
    expect(end.reason).toBe("failed");
    expect(end.sessionId).toBe(SESSION);
    expect(end.message).toContain("No conversation found");
  });

  test("a failed result is reported as failed with its message", async () => {
    const h = setup({
      steps: [{ say: systemInit() }, { say: result({ is_error: true, result: "the model fell over" }) }],
    });
    const session = await h.adapter.start(request(h.work));
    const { end } = await runSession(session);
    expect(end).toMatchObject({
      type: "end",
      reason: "failed",
      sessionId: SESSION,
      message: "the model fell over",
    });
    expect(end.retryable).toBeUndefined();
  });

  test("a passing network or service failure is retryable", async () => {
    for (const message of [
      "ECONNRESET: The socket connection was closed unexpectedly",
      "API Error: 529 overloaded",
    ]) {
      const h = setup({
        steps: [{ say: systemInit() }, { say: result({ is_error: true, result: message }) }],
      });
      const { end } = await runSession(
        await h.adapter.start(request(h.work)),
      );
      expect(end.reason).toBe("failed");
      expect(end.message).toBe(message);
      expect(end.retryable).toBe(true);
    }
  });

  test("a claude that exits with no result ends failed", async () => {
    const h = setup({ steps: [{ say: systemInit() }, { exit: 1 }] });
    const session = await h.adapter.start(request(h.work));
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toBeTruthy();
  });

  test("a resumed session reports this turn's cost, not the saved total", async () => {
    const script: FakeScript = {
      steps: [
        { say: systemInit() },
        { say: assistant("m1", "the answer") },
        { say: result({ total_cost_usd: 0.25 }) },
      ],
    };
    const h = setup(script);
    const config = join(h.root, "claude");
    const project = join(config, "projects", "-work");
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, `${SESSION}.jsonl`),
      `${JSON.stringify({ type: "cost-state", sessionId: SESSION, totalCostUSD: 0.1 })}\n`,
    );
    const adapter = new ClaudeAdapter({
      env: { ...process.env, CLAUDE_CONFIG_DIR: config },
      spawnClaudeCodeProcess: fakeSpawn(script, h.record),
    });
    const session = await adapter.resume({ ...request(h.work), sessionId: SESSION });
    const { end } = await runSession(session);
    expect(end.usage?.costMicros).toBe(150_000);
  });

  test("an invalid access profile refuses the run before claude starts", async () => {
    const h = setup({ steps: doneSteps });
    const session = await h.adapter.start(
      request(h.work, { denyPaths: ["/etc"], level: "x" } as unknown as AccessProfile),
    );
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("access.level");
    expect(h.lines()).toEqual([]);
  });

  test.each([
    ["a mid-run message reaches claude as a user turn while it runs", "claude works"],
    ["a message sent right after start is queued and sent as a user turn once claude starts", "it starts"],
  ])("%s", async (_name, when) => {
    const h = setup({ steps: [{ say: systemInit() }, { hang: true }] });
    const session = await h.adapter.start(request(h.work));
    const early = when === "it starts" ? session.sendMessage("wrap up now") : undefined;
    const running = runSession(session);
    if (early === undefined) await h.waitFor("fake-claude-hanging");
    expect(await (early ?? session.sendMessage("wrap up now"))).toBe(true);
    await h.waitFor("fake-claude-user-later");
    await session.stop();
    expect((await running).end.reason).toBe("cancelled");
    expect(h.lines().find((entry) => "userLater" in entry)).toMatchObject({
      userLater: { role: "user", content: "wrap up now" },
    });
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("a grant is used once across sessions and the host callback is told", async () => {
    const used: string[] = [];
    const h = setup(
      {
        steps: [
          { say: systemInit() },
          { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "rm -rf build" } } },
          { say: result() },
        ],
      },
      {
        useGrant: (waitId) => {
          used.push(waitId);
          return true;
        },
      },
    );
    const profile: AccessProfile = {
      denyCommands: ["rm"],
      grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
    };
    const first = await runSession(await h.adapter.start(request(h.work, profile)));
    expect(first.end.reason).toBe("done");
    const second = await runSession(await h.adapter.start(request(h.work, profile)));
    expect(second.end.reason).toBe("done");
    expect(used).toEqual(["w1"]);
    expect(h.replies()).toHaveLength(2);
    expect(h.replies()[0]?.answer).toMatchObject({ behavior: "allow" });
    expect(h.replies()[1]?.answer).toMatchObject({ behavior: "deny" });
  });

  test("a claude that could not authenticate failed with its sign-in command", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        { say: signedOut("m1") },
        { say: result({ is_error: true, result: "Not logged in · Please run /login" }) },
      ],
    });
    const { end } = await runSession(await h.adapter.start(request(h.work)));
    expect(end).toMatchObject({
      reason: "failed",
      message: "Not logged in · Please run /login",
      signInCommand: "claude auth login",
    });
  });

  test("rate limit events and a rejected limit survive as events and the end modelError", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const h = setup({
      steps: [
        { say: systemInit() },
        { say: rateLimit({ status: "allowed_warning", rateLimitType: "five_hour", resetsAt: 1 }) },
        { say: rateLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt }) },
        { say: result({ is_error: true, result: "limit" }) },
      ],
    });
    const { events, end } = await runSession(await h.adapter.start(request(h.work)));
    expect(events.filter((event) => event.type === "rate-limit")).toEqual([
      { type: "rate-limit", status: "allowed_warning", rateLimitType: "five_hour", resetsAt: 1 },
      { type: "rate-limit", status: "rejected", rateLimitType: "five_hour", resetsAt },
    ]);
    expect(end).toMatchObject({
      reason: "failed",
      message: "usage limit reached (five_hour)",
      modelError: {
        kind: "usage_limit",
        message: "usage limit reached (five_hour)",
        rateLimitType: "five_hour",
        resetsAt,
      },
    });
    const modelError = end.modelError;
    expect(typeof modelError?.retry_after_secs).toBe("number");
    expect(typeof modelError?.reported_at).toBe("number");
    expect(modelError?.retry_after_secs).toBeGreaterThan(3590);
    expect(modelError?.retry_after_secs).toBeLessThanOrEqual(3600);
  });

  test("claude's retry report becomes a retry-start event and a successful run stays done", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        {
          say: {
            type: "system",
            subtype: "api_retry",
            attempt: 1,
            max_retries: 3,
            retry_delay_ms: 2000,
            error_status: 529,
            error: "overloaded",
            uuid: "retry-1",
            session_id: SESSION,
          },
        },
        { say: assistant("m1", "the answer") },
        { say: result() },
      ],
    });
    const { events, end } = await runSession(await h.adapter.start(request(h.work)));
    expect(events.find((event) => event.type === "retry-start")).toEqual({
      type: "retry-start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 2000,
      reason: "the model request failed: overloaded (HTTP 529)",
    });
    expect(end.reason).toBe("done");
  });

  test("AskUserQuestion becomes a question and its answer goes back to claude", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        {
          ask: {
            toolName: "AskUserQuestion",
            toolUseId: "q-1",
            input: {
              questions: [
                {
                  question: "How should it load?",
                  header: "Loader",
                  options: [{ label: "Built-in" }, { label: "Dynamic" }],
                  multiSelect: false,
                },
              ],
            },
          },
        },
        { say: assistant("m1", "done") },
        { say: result() },
      ],
    });
    const session = await h.adapter.start(request(h.work));
    let asked = false;
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question" || asked) return;
      asked = true;
      expect(event.question.prompt).toBe("How should it load?");
      expect(event.question.choices?.map((choice) => choice.label)).toEqual(["Built-in", "Dynamic"]);
      expect(await session.answerQuestion(event.question.id, { choices: ["Dynamic"] })).toBe(true);
    });
    expect(asked).toBe(true);
    expect(end.reason).toBe("done");
    expect(h.replies()[0]).toMatchObject({
      askReply: "AskUserQuestion",
      answer: {
        behavior: "allow",
        updatedInput: { answers: { "How should it load?": "Dynamic" } },
      },
    });
  });

  test("ExitPlanMode becomes a plan review; Approve lets the tool run and changes refuse with the note", async () => {
    const plan = "# Change the loader\n\n1. Edit src/a.ts.";
    for (const answer of [
      { choices: ["Approve"], note: undefined, behavior: "allow" },
      { choices: ["Request changes"], note: "Use the old loader.", behavior: "deny" },
    ] as const) {
      const h = setup({
        steps: [
          { say: systemInit() },
          { ask: { toolName: "ExitPlanMode", toolUseId: "p-1", input: { plan } } },
          { say: assistant("m1", "done") },
          { say: result() },
        ],
      });
      const session = await h.adapter.start(request(h.work));
      let question: AgentQuestion | undefined;
      const { end } = await runSession(session, async (event) => {
        if (event.type !== "question" || question !== undefined) return;
        question = event.question;
        expect(event.question.prompt).toContain("Change the loader");
        expect(event.question.prompt).toContain("Edit src/a.ts");
        expect(event.question.choices?.map((choice) => choice.label)).toEqual([
          "Approve",
          "Request changes",
        ]);
        expect(
          await session.answerQuestion(event.question.id, {
            choices: [...answer.choices],
            ...(answer.note === undefined ? {} : { text: answer.note }),
          }),
        ).toBe(true);
      });
      expect(question).toBeDefined();
      expect(end.reason).toBe("done");
      const reply = h.replies()[0];
      expect(reply?.answer).toMatchObject({ behavior: answer.behavior });
      if (answer.note !== undefined) {
        expect(reply?.answer).toMatchObject({ message: answer.note, interrupt: true });
      } else {
        expect(reply?.answer).toMatchObject({ updatedInput: { plan } });
      }
    }
  });

  test("own settings and skills reach claude's spawn options", async () => {
    const given = skill(tempDir(), "given", "given-skill");
    const h = setup({ steps: doneSteps }, { useOwnSettings: true, skills: [given] });
    const { end } = await runSession(await h.adapter.start(request(h.work)));
    expect(end.reason).toBe("done");
    const spawn = h.spawned();
    expect(flagValue(spawn.args, "--setting-sources")).toBe("user,project,local");
    expect(spawn.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBeUndefined();
    expect(spawn.env["DISABLE_TELEMETRY"]).toBe("1");
    const pluginDir = flagValue(spawn.args, "--plugin-dir");
    expect(spawn.plugins[0]).toMatchObject({
      dir: pluginDir,
      manifest: { name: "operad-skills", skills: ["./skills"] },
      skills: ["given-skill"],
    });
    expect(existsSync(String(pluginDir))).toBe(false);
  });

  test("a first prompt that starts with a slash goes to claude as text it must not dispatch", async () => {
    const h = setup({ steps: doneSteps });
    const { end } = await runSession(await h.adapter.start({ ...request(h.work), prompt: "/clear it" }));
    expect(end.reason).toBe("done");
    expect(h.lines().find((entry) => "user" in entry)).toEqual({
      user: { role: "user", content: [{ type: "text", text: "/clear it" }] },
      clientComposed: true,
    });
  });

  test("isolation is the default: no own setting sources and isolation environment set", async () => {
    const h = setup({ steps: doneSteps });
    const { end } = await runSession(await h.adapter.start(request(h.work)));
    expect(end.reason).toBe("done");
    const spawn = h.spawned();
    expect(flagValue(spawn.args, "--setting-sources")).toBe("");
    expect(spawn.env["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]).toBe("1");
    expect(spawn.env["CLAUDE_CODE_DISABLE_CLAUDE_MDS"]).toBe("1");
    expect(spawn.env["DISABLE_TELEMETRY"]).toBe("1");
    expect(spawn.env["DISABLE_ERROR_REPORTING"]).toBe("1");
    expect(spawn.env["CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"]).toBe("1");
  });

  test("stop ends a hung session once with cancelled and is safe to call again", async () => {
    const h = setup({ steps: [{ say: systemInit() }, { hang: true }] });
    const session = await h.adapter.start(request(h.work));
    const running = runSession(session);
    await h.waitFor("fake-claude-hanging");
    await session.stop();
    await session.stop();
    const { events: seen } = await running;
    expect(seen).toEqual([
      { type: "end", reason: "cancelled", sessionId: SESSION, usage: { costMicros: null } },
    ]);
  });

  test("a stopped session keeps the session id and usage it had already reported", async () => {
    const h = setup({
      steps: [
        { say: systemInit() },
        {
          say: assistant("m1", "partial", {
            input_tokens: 4,
            output_tokens: 5,
            cache_read_input_tokens: 6,
            cache_creation_input_tokens: 7,
          }),
        },
        { hang: true },
      ],
    });
    const session = await h.adapter.start(request(h.work));
    const usage = Promise.withResolvers<void>();
    const running = runSession(session, (event) => {
      if (event.type === "usage") usage.resolve();
    });
    await usage.promise;
    await session.stop();
    const { events, end } = await running;
    expect(end).toMatchObject({
      type: "end",
      reason: "cancelled",
      sessionId: SESSION,
      usage: {
        inputTokens: 4,
        outputTokens: 5,
        cacheReadTokens: 6,
        cacheWriteTokens: 7,
      },
    });
    expect(events.filter((event) => event.type === "end")).toHaveLength(1);
  });

  test("stopping removes the temporary skill plugin directory", async () => {
    const given = skill(tempDir(), "given", "given-skill");
    const h = setup({ steps: [{ say: systemInit() }, { hang: true }] }, { skills: [given] });
    const session = await h.adapter.start(request(h.work));
    const running = runSession(session);
    await h.waitFor("fake-claude-hanging");
    const dir = h.spawned().plugins[0]?.dir ?? "";
    expect(dir.length).toBeGreaterThan(0);
    expect(existsSync(dir)).toBe(true);
    await session.stop();
    await running;
    expect(existsSync(dir)).toBe(false);
  });
});

describe("the MCP servers of a request", () => {
  const forms = [
    { form: "named list", mcpServers: [{ name: "notes", command: "/bin/guard", args: ["--bot"], env: { A: "1" } }] },
    { form: "name-to-command map", mcpServers: { notes: { command: "/bin/guard", args: ["--bot"], env: { A: "1" } } } },
  ];

  for (const { form, mcpServers } of forms) {
    test(`reach claude from a ${form}`, async () => {
      const h = setup({ steps: [{ say: systemInit() }, { say: result() }] });
      await runSession(await h.adapter.start({ ...request(h.work), mcpServers }));
      expect(JSON.parse(flagValue(h.spawned().args, "--mcp-config") ?? "null")).toEqual({
        mcpServers: { notes: { type: "stdio", command: "/bin/guard", args: ["--bot"], env: { A: "1" } } },
      });
    });
  }

  test("the server's own tools reach claude as the server named operad, with the credential in a file the command names", async () => {
    const h = setup({ steps: [{ say: systemInit() }, { say: result() }] });
    const operad = { command: "/bin/operad", args: ["mcp", "--url", "http://127.0.0.1:1/mcp", "--token-file", "/run/credential"], tools: ["list_tasks"] };
    await runSession(await h.adapter.start({ ...request(h.work), operad }));
    expect(JSON.parse(flagValue(h.spawned().args, "--mcp-config") ?? "null")).toEqual({
      mcpServers: { operad: { type: "stdio", command: "/bin/operad", args: operad.args } },
    });
  });

  test("are refused when one is named operad, and claude is not started", async () => {
    // Every spelling of the name is in runtime/mcp.test.ts.
    const h = setup({ steps: [{ say: systemInit() }, { say: result() }] });
    const mcpServers = [{ name: "operad", command: "/bin/x", args: [] }];
    const resumed = { ...request(h.work), sessionId: SESSION, mcpServers };
    const { end } = await runSession(await h.adapter.resume(resumed));
    expect(end).toMatchObject({ reason: "failed", sessionId: SESSION, message: 'the MCP server name "operad" is reserved' });
    expect(h.lines()).toEqual([]);
  });
});

describe("a message claude is given mid-run", () => {
  async function send(script: FakeScript, at: "hanging" | "start" = "hanging") {
    const h = setup(script);
    const session = await h.adapter.start(request(h.work));
    const early = at === "start" ? session.sendMessage("do not commit yet") : undefined;
    const running = runSession(session);
    if (early === undefined) await h.waitFor("fake-claude-hanging");
    return { h, session, running, taken: early ?? session.sendMessage("do not commit yet") };
  }
  const hanging: FakeStep[] = [{ say: systemInit() }, { hang: true }];

  // What claude does with the message, when it was sent, and how the run ends.
  test.each([
    ["is not taken when claude cancels it, also when it was sent early", "cancel", "hanging", "cancelled"],
    ["is not taken when claude cancels it, also when it was sent early: sent early", "cancel", "start", "cancelled"],
    ["is not taken when the result comes first, and claude's own turn for it does not fail the reply", "late", "hanging", "done"],
    ["is not taken when the turn ends without claude starting on it", "unread", "hanging", "done"],
    ["is not taken when claude exits before it answers", "exit", "hanging", "failed"],
  ] as const)("%s", async (_name, message, at, reason) => {
    const { session, running, taken } = await send({ steps: hanging, message }, at);
    expect(await taken).toBe(false);
    if (reason === "cancelled") await session.stop();
    expect((await running).end.reason).toBe(reason);
  });

  test("is not given to a claude that cannot say it read it", async () => {
    const { h, session, running, taken } = await send({ steps: [{ say: systemInit(undefined, []) }, { hang: true }] });
    expect(await taken).toBe(false);
    await session.stop();
    await running;
    expect(h.lines().filter((entry) => "userLater" in entry)).toEqual([]);
  });

  test("is not taken when the SDK refuses it", async () => {
    let end: () => void = () => undefined;
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    const query = (() => {
      const stream = (async function* () {
        yield systemInit() as unknown as SDKMessage;
        await ended;
        yield result() as unknown as SDKMessage;
      })();
      return Object.assign(stream, {
        initializationResult: async () => ({ account: {} }),
        streamInput: () => Promise.reject(new Error("claude takes no more input")),
        close: () => undefined,
      });
    }) as unknown as NonNullable<WorkerHooks["query"]>;
    let give: ((text: string) => Promise<boolean>) | undefined;
    const logs: string[] = [];
    const running = runWorker(
      { prompt: "hello", cwd: tempDir() },
      {
        line: () => undefined,
        log: (text) => logs.push(text),
        onMessage: (handler) => {
          give = handler;
        },
      },
      new AbortController().signal,
      { query, spawnClaudeCodeProcess: fakeSpawn({ steps: [] }, join(tempDir(), "record"), () => undefined) },
    );
    expect(await give?.("do not commit yet")).toBe(false);
    end();
    await running;
    expect(logs.join("\n")).toContain("claude takes no more input");
  });
});
