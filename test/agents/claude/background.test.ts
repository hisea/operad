import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAdapter } from "../../../src/agents/claude/index.ts";
import { runWorker, type WorkerHooks, type WorkerIo } from "../../../src/agents/claude/worker.ts";
import type { AccessProfile } from "../../../src/agents/access/index.ts";
import type { AgentEvent, AgentQuestion, AgentSession } from "../../../src/agents/index.ts";
import { defaultProjectSettings } from "../../../src/tasks/project-settings.ts";
import { taskAccess } from "../../../src/tasks/runner.ts";
import { assistant, fakeSpawn, result, SESSION, systemInit } from "./fake-claude.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "operad-claude-background-"));
  roots.push(dir);
  return dir;
}

const autoInit = (): Record<string, unknown> => systemInit(SESSION, undefined, "auto");

function initWithoutMode(): Record<string, unknown> {
  const init = { ...systemInit(SESSION, undefined, "default") };
  Reflect.deleteProperty(init, "permissionMode");
  return init;
}

function systemStatus(permissionMode?: string): Record<string, unknown> {
  return {
    type: "system",
    subtype: "status",
    status: null,
    ...(permissionMode === undefined ? {} : { permissionMode }),
    uuid: "00000000-0000-4000-8000-000000000002",
    session_id: SESSION,
  };
}

async function runWithMessages(
  messages: readonly Record<string, unknown>[],
): Promise<{ readonly code: number; readonly logs: string[] }> {
  const logs: string[] = [];
  const query = ((params: { readonly options?: Options }) => {
    void params;
    const stream = (async function* () {
      for (const message of messages) yield message as unknown as SDKMessage;
      yield result() as unknown as SDKMessage;
    })();
    return Object.assign(stream, {
      initializationResult: async () => ({ account: {} }),
      streamInput: async () => undefined,
      close: () => undefined,
    });
  }) as unknown as NonNullable<WorkerHooks["query"]>;
  const code = await runWorker(
    { prompt: "hello", cwd: tempDir(), access: { background: true } },
    { line: () => undefined, log: (text) => logs.push(text) },
    new AbortController().signal,
    {
      query,
      spawnClaudeCodeProcess: (() => {
        throw new Error("the fake query must not spawn claude");
      }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
    },
  );
  return { code, logs };
}

function fakeQuery(captured: Options[]): NonNullable<WorkerHooks["query"]> {
  const fake = (params: { readonly options?: Options }) => {
    if (params.options !== undefined) captured.push(params.options);
    const final = {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "done",
      session_id: SESSION,
      uuid: "00000000-0000-4000-8000-0000000000bb",
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      modelUsage: {},
      permission_denials: [],
    } as unknown as SDKMessage;
    const stream = (async function* () {
      yield final;
    })();
    return Object.assign(stream, {
      initializationResult: async () => ({ account: {} }),
      streamInput: async () => undefined,
      close: () => undefined,
    }) as unknown as ReturnType<NonNullable<WorkerHooks["query"]>>;
  };
  return fake as unknown as NonNullable<WorkerHooks["query"]>;
}

function harness(
  root: string,
  script: Parameters<typeof fakeSpawn>[0],
  options: { readonly useGrant?: (waitId: string) => boolean | Promise<boolean> } = {},
) {
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  const record = join(root, "record.jsonl");
  const adapter = new ClaudeAdapter({
    env: { ...process.env },
    spawnClaudeCodeProcess: fakeSpawn(script, record, () => undefined),
    ...(options.useGrant === undefined ? {} : { useGrant: options.useGrant }),
  });
  const lines = (): Array<Record<string, unknown>> =>
    existsSync(record)
      ? readFileSync(record, "utf8")
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];
  return { adapter, work, lines };
}

function decisionOfReply(reply: Record<string, unknown> | undefined): {
  readonly decision?: unknown;
  readonly reason?: unknown;
} {
  const response = reply?.["response"];
  const output =
    typeof response === "object" && response !== null
      ? (response as Record<string, unknown>)["hookSpecificOutput"]
      : undefined;
  if (typeof output !== "object" || output === null) return {};
  const record = output as Record<string, unknown>;
  return {
    ...(record["permissionDecision"] === undefined ? {} : { decision: record["permissionDecision"] }),
    ...(record["permissionDecisionReason"] === undefined
      ? {}
      : { reason: record["permissionDecisionReason"] }),
  };
}

function hookDecision(lines: Array<Record<string, unknown>>): {
  readonly decision?: unknown;
  readonly reason?: unknown;
} {
  return decisionOfReply(lines.find((entry) => entry["hookReply"] === "PreToolUse"));
}

function preToolUseEvent(toolInput: unknown): HookInput {
  return {
    hook_event_name: "PreToolUse",
    session_id: "fake",
    transcript_path: "/dev/null",
    cwd: "/work",
    tool_name: "Bash",
    tool_input: toolInput,
    tool_use_id: "t-1",
  };
}

async function callHookWhileRunning(
  input: Parameters<typeof runWorker>[0],
  call: (hook: HookCallback) => Promise<unknown>,
): Promise<{ readonly reply: unknown; readonly code: number; readonly logs: string[] }> {
  const captured: Options[] = [];
  const logs: string[] = [];
  let markReady: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  let releaseGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const query = ((params: { readonly options?: Options }) => {
    if (params.options !== undefined) captured.push(params.options);
    const stream = (async function* () {
      await gate;
      yield result() as unknown as SDKMessage;
    })();
    const wrapped = Object.assign(stream, {
      initializationResult: async () => ({ account: {} }),
      streamInput: async () => undefined,
      close: () => undefined,
    });
    markReady();
    return wrapped;
  }) as unknown as NonNullable<WorkerHooks["query"]>;
  const io: WorkerIo = {
    line: () => undefined,
    log: (text) => {
      logs.push(text);
    },
  };
  const running = runWorker(input, io, new AbortController().signal, {
    query,
    spawnClaudeCodeProcess: (() => {
      throw new Error("the fake query must not spawn claude");
    }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
  });
  await ready;
  const hook = captured[0]?.hooks?.PreToolUse?.[0]?.hooks[0];
  if (hook === undefined) throw new Error("the PreToolUse hook was not registered");
  const reply = await call(hook);
  releaseGate();
  const code = await running;
  return { reply, code, logs };
}

function askAnswer(lines: Array<Record<string, unknown>>): {
  readonly behavior?: unknown;
  readonly message?: unknown;
} {
  const reply = lines.find((entry) => "askReply" in entry);
  const answer = reply?.["answer"];
  return typeof answer === "object" && answer !== null
    ? (answer as Record<string, unknown>)
    : {};
}

describe("claude background runs", () => {
  test("a background worker passes auto permission mode and a chat passes default", async () => {
    const seen: Options[] = [];
    const io: WorkerIo = { line: () => undefined, log: () => undefined };
    const hooks: WorkerHooks = {
      query: fakeQuery(seen),
      spawnClaudeCodeProcess: (() => {
        throw new Error("the fake query must not spawn claude");
      }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
    };
    const cancelled = new AbortController();
    await runWorker(
      { prompt: "hello", cwd: tempDir(), access: { background: true } },
      io,
      cancelled.signal,
      hooks,
    );
    await runWorker(
      { prompt: "hello", cwd: tempDir(), access: {} },
      io,
      cancelled.signal,
      hooks,
    );
    expect(seen.map((options) => options.permissionMode)).toEqual(["auto", "default"]);
    expect(seen.map((options) => options.permissionPrompts)).toEqual(["host", "host"]);
  });

  test("denied paths, denied commands and read-only writes refuse before any question", async () => {
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly tool: string;
      readonly input: (work: string) => Record<string, unknown>;
      readonly access: (work: string) => AccessProfile;
    }> = [
      {
        name: "denied path",
        tool: "Read",
        input: () => ({ file_path: "/etc/passwd" }),
        access: () => ({ background: true, denyPaths: ["/etc"] }),
      },
      {
        name: "denied command",
        tool: "Bash",
        input: () => ({ command: "rm -rf build" }),
        access: () => ({ background: true, denyCommands: ["rm"] }),
      },
      {
        name: "read-only write",
        tool: "Write",
        input: (work) => ({ file_path: join(work, "a.ts"), content: "x" }),
        access: () => ({ background: true, readOnly: true }),
      },
    ];
    for (const mode of ["auto", "default"] as const) {
      for (const item of cases) {
        const id = `${item.name.replace(/\s+/g, "-")}-${mode}`;
        const root = tempDir();
        const work = join(root, "work");
        const input = item.input(work);
        const script = {
          steps: [
            { say: systemInit(SESSION, undefined, mode) },
            { hook: "PreToolUse" as const, toolName: item.tool, toolUseId: id, input },
            { ask: { toolName: item.tool, toolUseId: id, input } },
            { say: assistant("m1", "went on") },
            { say: result() },
          ],
        };
        const second = harness(root, script);
        const questions: AgentQuestion[] = [];
        const session = await second.adapter.start({
          cwd: second.work,
          prompt: "hello",
          access: item.access(second.work),
        });
        const { events, end } = await runSessionWith(session, questions);
        const lines = second.lines();
        expect(hookDecision(lines)).toMatchObject({ decision: "deny" });
        expect(String(hookDecision(lines).reason)).not.toContain("\n");
        const answer = askAnswer(lines);
        expect(answer.behavior).toBe("deny");
        expect(String(answer.message)).not.toContain("\n");
        expect(questions).toEqual([]);
        expect(events.some((event) => event.type === "question")).toBe(false);
        expect(end.reason).toBe("done");
      }
    }
  });

  test("a refused path is still refused without a question when auto mode did not engage", async () => {
    const h = harness(tempDir(), {
      steps: [
        { say: systemInit(SESSION, undefined, "default") },
        { hook: "PreToolUse", toolName: "Read", toolUseId: "p-1", input: { file_path: "/etc/passwd" } },
        { ask: { toolName: "Read", toolUseId: "p-1", input: { file_path: "/etc/passwd" } } },
        { say: result() },
      ],
    });
    const questions: AgentQuestion[] = [];
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true, denyPaths: ["/etc"] },
    });
    const { end } = await runSessionWith(session, questions);
    const lines = h.lines();
    expect(hookDecision(lines)).toMatchObject({ decision: "deny" });
    expect(String(hookDecision(lines).reason)).toContain('denyPaths entry "/etc"');
    expect(askAnswer(lines).behavior).toBe("deny");
    expect(String(askAnswer(lines).message)).toContain('denyPaths entry "/etc"');
    expect(questions).toEqual([]);
    expect(end.reason).toBe("done");
  });

  test("a call that would ask becomes a question when auto mode did not engage", async () => {
    for (const choice of ["allow_once", "reject_once"] as const) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, "default") },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: [choice] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines())).toMatchObject({ decision: "ask" });
      expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
      expect(questions).toHaveLength(1);
      expect(questions[0]?.prompt).toContain("git push origin main");
      expect(questions[0]?.choices?.map((item) => item.label)).toEqual(["allow_once", "reject_once"]);
      expect(askAnswer(h.lines()).behavior).toBe(choice === "allow_once" ? "allow" : "deny");
      expect(end?.reason).toBe("done");
    }
  });

  test("the hook tells the SDK to ask when canUseTool could be skipped", async () => {
    const h = harness(tempDir(), {
      steps: [
        { say: systemInit(SESSION, undefined, "default") },
        {
          hook: "PreToolUse",
          toolName: "Bash",
          toolUseId: "tool-1",
          input: { command: "git push origin main" },
        },
        { say: assistant("m1", "continued") },
        { say: result() },
      ],
    });
    const questions: AgentQuestion[] = [];
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true, askCommands: ["git push"] },
    });
    const { end } = await runSessionWith(session, questions);
    expect(hookDecision(h.lines())).toMatchObject({ decision: "ask" });
    expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
    expect(questions).toEqual([]);
    expect(end.reason).toBe("done");
  });

  test("bypassPermissions and acceptEdits log their mode and refuse asks as auto mode does", async () => {
    for (const mode of ["bypassPermissions", "acceptEdits"]) {
      const logs: string[] = [];
      const query = ((params: { readonly options?: Options }) => {
        void params;
        const stream = (async function* () {
          yield systemInit(SESSION, undefined, mode) as unknown as SDKMessage;
          yield result() as unknown as SDKMessage;
        })();
        return Object.assign(stream, {
          initializationResult: async () => ({ account: {} }),
          streamInput: async () => undefined,
          close: () => undefined,
        });
      }) as unknown as NonNullable<WorkerHooks["query"]>;
      const code = await runWorker(
        { prompt: "hello", cwd: tempDir(), access: { background: true } },
        { line: () => undefined, log: (text) => logs.push(text) },
        new AbortController().signal,
        {
          query,
          spawnClaudeCodeProcess: (() => {
            throw new Error("the fake query must not spawn claude");
          }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
        },
      );
      expect(code).toBe(0);
      const warnings = logs.filter((line) => line.includes("auto"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(mode);
      expect(warnings[0]).toContain("refuses");

      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, mode) },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines()).decision).toBe("deny");
      expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
      expect(askAnswer(h.lines()).behavior).toBe("deny");
      expect(questions).toEqual([]);
      expect(end?.reason).toBe("done");
    }
  });

  test("a call that would ask is refused with one line and no question", async () => {
    const root = tempDir();
    const h = harness(root, {
      steps: [
        { say: autoInit() },
        {
          hook: "PreToolUse",
          toolName: "Bash",
          toolUseId: "tool-1",
          input: { command: "git push origin main" },
        },
        {
          ask: {
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
        },
        { say: result() },
      ],
    });
    const questions: AgentQuestion[] = [];
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true, askCommands: ["git push"] },
    });
    await runSessionWith(session, questions);
    const lines = h.lines();
    const hook = hookDecision(lines);
    expect(hook.decision).toBe("deny");
    expect(String(hook.reason)).toContain('askCommands rule "git push"');
    expect(String(hook.reason)).not.toContain("\n");
    const answer = askAnswer(lines);
    expect(answer.behavior).toBe("deny");
    expect(String(answer.message)).toContain('askCommands rule "git push"');
    expect(String(answer.message)).not.toContain("\n");
    expect(questions).toEqual([]);
  });

  test("a call auto mode would not settle is refused with a one-line reason", async () => {
    const h = harness(tempDir(), {
      steps: [
        { say: autoInit() },
        { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "ls -la" } } },
        { say: result() },
      ],
    });
    const questions: AgentQuestion[] = [];
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true },
    });
    await runSessionWith(session, questions);
    const answer = askAnswer(h.lines());
    expect(answer.behavior).toBe("deny");
    expect(String(answer.message)).toContain("auto mode did not allow");
    expect(String(answer.message)).not.toContain("\n");
    expect(questions).toEqual([]);
  });

  test("a call auto mode would not settle becomes a question when auto mode did not engage", async () => {
    for (const choice of ["allow_once", "reject_once"] as const) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, "default") },
          { ask: { toolName: "Bash", toolUseId: "tool-1", input: { command: "ls -la" } } },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: [choice] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(questions).toHaveLength(1);
      expect(questions[0]?.prompt).toContain("ls -la");
      expect(questions[0]?.choices?.map((item) => item.label)).toEqual(["allow_once", "reject_once"]);
      expect(askAnswer(h.lines()).behavior).toBe(choice === "allow_once" ? "allow" : "deny");
      expect(end?.reason).toBe("done");
    }
  });

  test("dontAsk, plan, an unknown mode and no mode refuse asks and log the reported mode", async () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly init: () => Record<string, unknown>;
      readonly expectedInLog: string;
    }> = [
      { label: "dontAsk", init: () => systemInit(SESSION, undefined, "dontAsk"), expectedInLog: "dontAsk" },
      { label: "plan", init: () => systemInit(SESSION, undefined, "plan"), expectedInLog: "plan" },
      {
        label: "unknown mode",
        init: () => systemInit(SESSION, undefined, "mysteryMode"),
        expectedInLog: "mysteryMode",
      },
      { label: "no mode", init: initWithoutMode, expectedInLog: "no mode" },
    ];
    for (const item of cases) {
      const { code, logs } = await runWithMessages([item.init()]);
      expect(code).toBe(0);
      const warnings = logs.filter((line) => line.startsWith("claude reported"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(item.expectedInLog);
      expect(warnings[0]).toContain("refuses");

      const h = harness(tempDir(), {
        steps: [
          { say: item.init() },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines()).decision).toBe("deny");
      expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
      expect(askAnswer(h.lines()).behavior).toBe("deny");
      expect(questions).toEqual([]);
      expect(end?.reason).toBe("done");
    }
  });

  test("a reported mode is capped at 40 characters and control characters are dropped from the log", async () => {
    const mode = "\u001b" + "m".repeat(39) + "\u0007" + "n".repeat(10);
    const { code, logs } = await runWithMessages([
      systemInit(SESSION, undefined, "default"),
      systemStatus(mode),
    ]);
    expect(code).toBe(0);
    const warnings = logs.filter((line) => line.startsWith("claude reported"));
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toBe(`claude reported ${"m".repeat(39)}n; this task now refuses calls that would ask`);
    expect(warnings[1]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  test("a first init reported mode is capped and control characters are dropped from the log", async () => {
    const mode = "\u001b" + "m".repeat(39) + "\u0007" + "n".repeat(10);
    const { code, logs } = await runWithMessages([systemInit(SESSION, undefined, mode)]);
    expect(code).toBe(0);
    const warnings = logs.filter((line) => line.startsWith("claude reported"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toBe(
      `claude reported ${"m".repeat(39)}n instead of auto mode; the task refuses calls that need an answer`,
    );
    expect(warnings[0]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });

  test("a call before the first init is refused, not asked", async () => {
    const h = harness(tempDir(), {
      steps: [
        {
          hook: "PreToolUse",
          toolName: "Bash",
          toolUseId: "tool-1",
          input: { command: "git push origin main" },
        },
        {
          ask: {
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
        },
        { say: result() },
      ],
    });
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true, askCommands: ["git push"] },
    });
    const questions: AgentQuestion[] = [];
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    for await (const event of session.events) {
      if (event.type === "question") {
        questions.push(event.question);
        expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
      }
      if (event.type === "end") end = event;
    }
    expect(hookDecision(h.lines()).decision).toBe("deny");
    expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
    expect(askAnswer(h.lines()).behavior).toBe("deny");
    expect(questions).toEqual([]);
    expect(end?.reason).toBe("done");
  });

  test("a later bypassPermissions report makes the next profile ask refused", async () => {
    const { code, logs } = await runWithMessages([
      systemInit(SESSION, undefined, "default"),
      systemStatus("bypassPermissions"),
    ]);
    expect(code).toBe(0);
    const warnings = logs.filter((line) => line.startsWith("claude reported"));
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain("bypassPermissions");
    expect(warnings[1]).toContain("refuses");
    expect(warnings[1]).toContain("this task now refuses calls that would ask");

    for (const report of [systemStatus("bypassPermissions"), systemInit(SESSION, undefined, "bypassPermissions")]) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, "default") },
          { say: report },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines()).decision).toBe("deny");
      expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
      expect(askAnswer(h.lines()).behavior).toBe("deny");
      expect(questions).toEqual([]);
      expect(end?.reason).toBe("done");
    }
  });

  test("a later status or init with no mode or default leaves a default task asking", async () => {
    const reports: ReadonlyArray<Record<string, unknown>> = [
      systemStatus(),
      initWithoutMode(),
      systemStatus("default"),
      systemInit(SESSION, undefined, "default"),
      { ...systemStatus(), permissionMode: "" },
      { ...systemInit(SESSION, undefined, "default"), permissionMode: "" },
      { ...systemStatus(), permissionMode: 7 },
      { ...systemInit(SESSION, undefined, "default"), permissionMode: 7 },
    ];
    for (const report of reports) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, "default") },
          { say: report },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines())).toMatchObject({ decision: "ask" });
      expect(questions).toHaveLength(1);
      expect(askAnswer(h.lines()).behavior).toBe("allow");
      expect(end?.reason).toBe("done");
    }
  });

  test("a later auto report makes the next profile ask refused", async () => {
    for (const report of [systemStatus("auto"), systemInit(SESSION, undefined, "auto")]) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, "default") },
          { say: report },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines()).decision).toBe("deny");
      expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
      expect(askAnswer(h.lines()).behavior).toBe("deny");
      expect(questions).toEqual([]);
      expect(end?.reason).toBe("done");
    }
  });

  test("a later plan, acceptEdits or unknown report makes the next profile ask refused", async () => {
    const reports: ReadonlyArray<Record<string, unknown>> = [
      systemStatus("plan"),
      systemInit(SESSION, undefined, "plan"),
      systemStatus("acceptEdits"),
      systemInit(SESSION, undefined, "acceptEdits"),
      systemStatus("unknownMode"),
      systemInit(SESSION, undefined, "unknownMode"),
    ];
    for (const report of reports) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, "default") },
          { say: report },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(hookDecision(h.lines()).decision).toBe("deny");
      expect(String(hookDecision(h.lines()).reason)).toContain('askCommands rule "git push"');
      expect(askAnswer(h.lines()).behavior).toBe("deny");
      expect(questions).toEqual([]);
      expect(end?.reason).toBe("done");
    }
  });

  test("only the first init message latches the task's mode", async () => {
    const cases = [
      { first: "auto", second: "default", expectedQuestions: 0, expectedBehavior: "deny" },
      { first: "bypassPermissions", second: "default", expectedQuestions: 0, expectedBehavior: "deny" },
    ] as const;
    for (const item of cases) {
      const h = harness(tempDir(), {
        steps: [
          { say: systemInit(SESSION, undefined, item.first) },
          { say: systemInit(SESSION, undefined, item.second) },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
          {
            ask: {
              toolName: "Bash",
              toolUseId: "tool-1",
              input: { command: "git push origin main" },
            },
          },
          { say: result() },
        ],
      });
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: { background: true, askCommands: ["git push"] },
      });
      const questions: AgentQuestion[] = [];
      let end: Extract<AgentEvent, { type: "end" }> | undefined;
      for await (const event of session.events) {
        if (event.type === "question") {
          questions.push(event.question);
          expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
        }
        if (event.type === "end") end = event;
      }
      expect(questions).toHaveLength(item.expectedQuestions);
      expect(askAnswer(h.lines()).behavior).toBe(item.expectedBehavior);
      expect(end?.reason).toBe("done");
    }
  });

  test("with claude reported default, AskUserQuestion reaches askQuestion", async () => {
    const input = {
      questions: [
        {
          question: "How should it load?",
          header: "Loader",
          options: [{ label: "Built-in" }, { label: "Dynamic" }],
        },
      ],
    };
    const h = harness(tempDir(), {
      steps: [
        { say: systemInit(SESSION, undefined, "default") },
        { hook: "PreToolUse", toolName: "AskUserQuestion", toolUseId: "q-1", input },
        { ask: { toolName: "AskUserQuestion", toolUseId: "q-1", input } },
        { say: result() },
      ],
    });
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true },
    });
    const questions: AgentQuestion[] = [];
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    for await (const event of session.events) {
      if (event.type === "question") {
        questions.push(event.question);
        expect(await session.answerQuestion(event.question.id, { choices: ["Dynamic"] })).toBe(true);
      }
      if (event.type === "end") end = event;
    }
    expect(hookDecision(h.lines())).toMatchObject({ decision: "ask" });
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toBe("How should it load?");
    expect(questions[0]?.choices?.map((choice) => choice.label)).toEqual(["Built-in", "Dynamic"]);
    expect(askAnswer(h.lines())).toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { "How should it load?": "Dynamic" } },
    });
    expect(end?.reason).toBe("done");
  });

  test("with claude reported default, ExitPlanMode reaches reviewPlan", async () => {
    const plan = "# Change the loader\n\n1. Edit src/a.ts.";
    const h = harness(tempDir(), {
      steps: [
        { say: systemInit(SESSION, undefined, "default") },
        { hook: "PreToolUse", toolName: "ExitPlanMode", toolUseId: "p-1", input: { plan } },
        { ask: { toolName: "ExitPlanMode", toolUseId: "p-1", input: { plan } } },
        { say: result() },
      ],
    });
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true },
    });
    const questions: AgentQuestion[] = [];
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    for await (const event of session.events) {
      if (event.type === "question") {
        questions.push(event.question);
        expect(await session.answerQuestion(event.question.id, { choices: ["Approve"] })).toBe(true);
      }
      if (event.type === "end") end = event;
    }
    expect(hookDecision(h.lines())).toMatchObject({ decision: "ask" });
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("Change the loader");
    expect(questions[0]?.prompt).toContain("Edit src/a.ts.");
    expect(questions[0]?.choices?.map((choice) => choice.label)).toEqual(["Approve", "Request changes"]);
    expect(askAnswer(h.lines())).toMatchObject({ behavior: "allow", updatedInput: { plan } });
    expect(end?.reason).toBe("done");
  });

  test("a background question tool is refused without putting a question to a person", async () => {
    const input = {
      questions: [
        {
          question: "How should it load?",
          header: "Loader",
          options: [{ label: "Built-in" }, { label: "Dynamic" }],
        },
      ],
    };
    const h = harness(tempDir(), {
      steps: [
        { say: autoInit() },
        {
          hook: "PreToolUse",
          toolName: "AskUserQuestion",
          toolUseId: "q-1",
          input,
        },
        { ask: { toolName: "AskUserQuestion", toolUseId: "q-1", input } },
        { say: result() },
      ],
    });
    const questions: AgentQuestion[] = [];
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { background: true },
    });
    await runSessionWith(session, questions);
    expect(hookDecision(h.lines()).decision).toBe("deny");
    expect(askAnswer(h.lines()).behavior).toBe("deny");
    expect(questions).toEqual([]);
  });

  test("operad's own MCP server rules stay unchanged in a background run", async () => {
    const loop: Array<{ readonly tool: string; readonly access: AccessProfile; readonly denied: boolean }> = [
      { tool: "mcp__operad__list", access: { background: true, allowMcp: [] }, denied: false },
      { tool: "mcp__notes__write", access: { background: true, allowMcp: [] }, denied: true },
    ];
    for (const mode of ["auto", "default"] as const) {
      for (const item of loop) {
        const h = harness(tempDir(), {
          steps: [
            { say: systemInit(SESSION, undefined, mode) },
            {
              hook: "PreToolUse",
              toolName: item.tool,
              toolUseId: "m-1",
              input: {},
            },
            { say: result() },
          ],
        });
        const session = await h.adapter.start({
          cwd: h.work,
          prompt: "hello",
          access: item.access,
          operad: { command: "/bin/operad", args: ["mcp"], tools: ["list"] },
        });
        await runSessionWith(session, []);
        expect(hookDecision(h.lines()).decision === "deny").toBe(item.denied);
      }
    }
  });

  test("a chat's call that would ask still asks a person", async () => {
    const h = harness(tempDir(), {
      steps: [
        { say: autoInit() },
        {
          hook: "PreToolUse",
          toolName: "Bash",
          toolUseId: "tool-1",
          input: { command: "git push origin main" },
        },
        {
          ask: {
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command: "git push origin main" },
          },
        },
        { say: result() },
      ],
    });
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: { askCommands: ["git push"] },
    });
    const questions: AgentQuestion[] = [];
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    for await (const event of session.events) {
      if (event.type === "question") {
        questions.push(event.question);
        expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
      }
      if (event.type === "end") end = event;
    }
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("git push origin main");
    expect(askAnswer(h.lines()).behavior).toBe("allow");
    expect(end?.reason).toBe("done");
  });

  test("a read-only link runs grep, git show and git log without a question", async () => {
    const command =
      "grep -n need src/a.ts | head -20; git show 0123456789abcdef -- src/a.ts; git log --oneline -3";
    const h = harness(tempDir(), {
      steps: [
        { say: autoInit() },
        {
          hook: "PreToolUse",
          toolName: "Bash",
          toolUseId: "tool-1",
          input: { command },
        },
        { say: assistant("m1", "no findings") },
        { say: result() },
      ],
    });
    const questions: AgentQuestion[] = [];
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "review",
      access: { background: true, readOnly: true },
    });
    const { end } = await runSessionWith(session, questions);
    expect(hookDecision(h.lines()).decision).not.toBe("deny");
    expect(questions).toEqual([]);
    expect(end.reason).toBe("done");
  });

  test("a background grant is spent in the hook once whatever auto mode does", async () => {
    const used: string[] = [];
    const h = harness(
      tempDir(),
      {
        steps: [
          { say: autoInit() },
          { hook: "PreToolUse", toolName: "Bash", toolUseId: "g-1", input: { command: "rm -rf build" } },
          { hook: "PreToolUse", toolName: "Bash", toolUseId: "g-2", input: { command: "rm -rf build" } },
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
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: {
        background: true,
        denyCommands: ["rm"],
        grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
      },
    });
    const { end } = await runSessionWith(session, []);
    const replies = h.lines().filter((entry) => entry["hookReply"] === "PreToolUse");
    expect(replies).toHaveLength(2);
    expect(decisionOfReply(replies[0]).decision).toBe("allow");
    expect(decisionOfReply(replies[1]).decision).toBe("deny");
    expect(String(decisionOfReply(replies[1]).reason)).toContain('denyCommands rule "rm"');
    expect(String(decisionOfReply(replies[1]).reason)).not.toContain("\n");
    expect(used).toEqual(["w1"]);
    expect(end.reason).toBe("done");
  });

  test("a background grant the host does not use is refused with the reason", async () => {
    const used: string[] = [];
    const h = harness(
      tempDir(),
      {
        steps: [
          { say: autoInit() },
          { hook: "PreToolUse", toolName: "Bash", toolUseId: "g-1", input: { command: "rm -rf build" } },
          { say: result() },
        ],
      },
      {
        useGrant: (waitId) => {
          used.push(waitId);
          return false;
        },
      },
    );
    const session = await h.adapter.start({
      cwd: h.work,
      prompt: "hello",
      access: {
        background: true,
        denyCommands: ["rm"],
        grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
      },
    });
    await runSessionWith(session, []);
    const hook = hookDecision(h.lines());
    expect(hook.decision).toBe("deny");
    expect(String(hook.reason)).toContain('denyCommands rule "rm"');
    expect(String(hook.reason)).not.toContain("\n");
    expect(used).toEqual(["w1"]);
  });

  test("a background grant is spent once when auto mode did not engage, even if the host refuses it", async () => {
    for (const hostUses of [true, false]) {
      const used: string[] = [];
      const h = harness(
        tempDir(),
        {
          steps: [
            { say: systemInit(SESSION, undefined, "default") },
            { hook: "PreToolUse", toolName: "Bash", toolUseId: "g-1", input: { command: "rm -rf build" } },
            { ask: { toolName: "Bash", toolUseId: "g-1", input: { command: "rm -rf build" } } },
            { say: result() },
          ],
        },
        {
          useGrant: (waitId) => {
            used.push(waitId);
            return hostUses;
          },
        },
      );
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "hello",
        access: {
          background: true,
          denyCommands: ["rm"],
          grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
        },
      });
      const { end } = await runSessionWith(session, []);
      const lines = h.lines();
      expect(hookDecision(lines).decision).toBe(hostUses ? "allow" : "deny");
      expect(askAnswer(lines).behavior).toBe(hostUses ? "allow" : "deny");
      expect(used).toEqual(["w1"]);
      expect(end.reason).toBe("done");
    }
  });

  test("the hook fails closed where operad judges the call and keeps a plain chat's behaviour", async () => {
    const seen: Options[] = [];
    const io: WorkerIo = { line: () => undefined, log: () => undefined };
    const hooks: WorkerHooks = {
      query: fakeQuery(seen),
      spawnClaudeCodeProcess: (() => {
        throw new Error("the fake query must not spawn claude");
      }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
    };
    const cancelled = new AbortController();
    await runWorker(
      { prompt: "hello", cwd: tempDir(), access: { background: true } },
      io,
      cancelled.signal,
      hooks,
    );
    await runWorker(
      { prompt: "hello", cwd: tempDir(), access: {}, useOwnSettings: true },
      io,
      cancelled.signal,
      hooks,
    );
    await runWorker({ prompt: "hello", cwd: tempDir(), access: {} }, io, cancelled.signal, hooks);
    expect(seen.map((options) => options.hooks?.PreToolUse?.[0]?.onFailure)).toEqual([
      "block",
      "block",
      undefined,
    ]);

    const throwingInput = (): Record<string, unknown> => {
      let reads = 0;
      return Object.defineProperty({}, "command", {
        enumerable: true,
        get() {
          reads += 1;
          if (reads >= 6) throw new Error("the check broke\nsecond line");
          return "ls";
        },
      });
    };
    for (const input of [
      { prompt: "hello", cwd: tempDir(), access: { background: true } },
      { prompt: "hello", cwd: tempDir(), access: {}, useOwnSettings: true },
    ]) {
      const { reply, code } = await callHookWhileRunning(input, (hook) =>
        hook(preToolUseEvent(throwingInput()), undefined, { signal: new AbortController().signal }),
      );
      expect(code).toBe(0);
      const output = (reply as { readonly hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput;
      expect(output?.["permissionDecision"]).toBe("deny");
      expect(String(output?.["permissionDecisionReason"])).toContain("the check broke");
      expect(String(output?.["permissionDecisionReason"])).not.toContain("\n");
    }
    const plain = await callHookWhileRunning(
      { prompt: "hello", cwd: tempDir(), access: {} },
      (hook) => hook(preToolUseEvent(throwingInput()), undefined, { signal: new AbortController().signal }),
    );
    expect(plain.code).toBe(0);
    expect(plain.reply).toEqual({});
  });

  test("a background init in a mode other than auto logs once and the run goes on", async () => {
    const logs: string[] = [];
    const query = ((params: { readonly options?: Options }) => {
      void params;
      const stream = (async function* () {
        yield systemInit(SESSION, undefined, "default") as unknown as SDKMessage;
        yield result() as unknown as SDKMessage;
      })();
      return Object.assign(stream, {
        initializationResult: async () => ({ account: {} }),
        streamInput: async () => undefined,
        close: () => undefined,
      });
    }) as unknown as NonNullable<WorkerHooks["query"]>;
    const output: Array<Record<string, unknown>> = [];
    const io: WorkerIo = {
      line: (line) => {
        output.push(line as unknown as Record<string, unknown>);
      },
      log: (text) => {
        logs.push(text);
      },
    };
    const code = await runWorker(
      { prompt: "hello", cwd: tempDir(), access: { background: true } },
      io,
      new AbortController().signal,
      {
        query,
        spawnClaudeCodeProcess: (() => {
          throw new Error("the fake query must not spawn claude");
        }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
      },
    );
    expect(code).toBe(0);
    const warnings = logs.filter((line) => line.includes("auto"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("default");
    expect(warnings[0]).toContain("ask the person");
    expect(warnings[0]).not.toContain("\n");
    const logLines = output.filter((line) => line["type"] === "log");
    expect(logLines).toHaveLength(1);
    const done = output.find((line) => line["type"] === "result");
    expect(done).toMatchObject({ result: "done" });
    expect(output.some((line) => line["type"] === "result" && line["result"] === "failed")).toBe(false);
  });

  test("a read-only link runs grep, git show and git log without a question", async () => {
    const command =
      "grep -n need src/a.ts | head -20; git show 0123456789abcdef -- src/a.ts; git log --oneline -3";
    const reviewAccess = taskAccess(defaultProjectSettings(), true);
    expect(reviewAccess.denyPaths).toContain("~/.ssh");
    expect(reviewAccess.denyCommands).toContain("sudo");
    const cases: readonly { readonly name: string; readonly access: AccessProfile }[] = [
      { name: "read-only background", access: { background: true, readOnly: true } },
      { name: "task read-only link profile", access: reviewAccess },
    ];
    for (const item of cases) {
      const h = harness(tempDir(), {
        steps: [
          { say: autoInit() },
          {
            hook: "PreToolUse",
            toolName: "Bash",
            toolUseId: "tool-1",
            input: { command },
          },
          { say: assistant("m1", "no findings") },
          { say: result() },
        ],
      });
      const questions: AgentQuestion[] = [];
      const session = await h.adapter.start({
        cwd: h.work,
        prompt: "review",
        access: item.access,
      });
      const { end } = await runSessionWith(session, questions);
      const lines = h.lines();
      const reply = lines.find((entry) => entry["hookReply"] === "PreToolUse");
      expect(reply).toBeDefined();
      expect(reply?.["subtype"]).toBe("success");
      expect(typeof reply?.["response"]).toBe("object");
      expect(reply?.["response"]).not.toBeNull();
      expect(hookDecision(lines).decision).not.toBe("deny");
      expect(questions).toEqual([]);
      expect(end.reason).toBe("done");
    }
  });
});

async function runSessionWith(
  session: AgentSession,
  questions: AgentQuestion[],
): Promise<{
  readonly events: AgentEvent[];
  readonly end: Extract<AgentEvent, { type: "end" }>;
}> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    if (event.type === "question") questions.push(event.question);
    if (event.type === "end") end = event;
  }
  if (end === undefined) throw new Error("the session ended without an end event");
  return { events, end };
}
