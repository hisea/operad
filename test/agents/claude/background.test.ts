import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeAdapter, type ClaudeAdapterOptions } from "../../../src/agents/claude/index.ts";
import { runWorker, type WorkerHooks, type WorkerIo } from "../../../src/agents/claude/worker.ts";
import type { AccessProfile } from "../../../src/agents/access/index.ts";
import type { AgentEvent, AgentQuestion } from "../../../src/agents/index.ts";
import { defaultProjectSettings } from "../../../src/tasks/project-settings.ts";
import { taskAccess } from "../../../src/tasks/runner.ts";
import { assistant, fakeSpawn, result, SESSION, systemInit, type FakeStep } from "./fake-claude.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workDir(): string {
  const root = mkdtempSync(join(tmpdir(), "operad-claude-background-"));
  roots.push(root);
  const work = join(root, "work");
  mkdirSync(work);
  return work;
}

/** A report of the permission mode: the first of a run is its `init`, later ones may be either. */
const init = (mode: string): Record<string, unknown> => systemInit(SESSION, undefined, mode);

function status(permissionMode?: unknown): Record<string, unknown> {
  return {
    type: "system",
    subtype: "status",
    status: null,
    ...(permissionMode === undefined ? {} : { permissionMode }),
    uuid: "00000000-0000-4000-8000-000000000002",
    session_id: SESSION,
  };
}

function initWithoutMode(): Record<string, unknown> {
  const without = { ...init("default") };
  Reflect.deleteProperty(without, "permissionMode");
  return without;
}

/** A tool call as claude makes it: the hook first, then `canUseTool`. */
function call(toolName: string, input: Record<string, unknown>, toolUseId = "tool-1"): readonly [FakeStep, FakeStep] {
  return [{ hook: "PreToolUse", toolName, toolUseId, input }, { ask: { toolName, toolUseId, input } }];
}

const PUSH = call("Bash", { command: "git push origin main" });
const ASKS_TO_PUSH: AccessProfile = { background: true, askCommands: ["git push"] };
const PUSH_RULE = 'askCommands rule "git push"';

function decisionOfReply(reply: Record<string, unknown> | undefined): {
  readonly decision?: unknown;
  readonly reason?: unknown;
} {
  const response = reply?.["response"] as { hookSpecificOutput?: Record<string, unknown> } | null | undefined;
  const output = response?.hookSpecificOutput;
  return { decision: output?.["permissionDecision"], reason: output?.["permissionDecisionReason"] };
}

/**
 * Runs the fake claude through `steps` to its result, answering any question
 * with `answer`, and reads back what the hook and `canUseTool` were told.
 */
async function play(
  steps: readonly FakeStep[],
  access: AccessProfile,
  given: {
    readonly answer?: string;
    readonly work?: string;
    readonly useGrant?: NonNullable<ClaudeAdapterOptions["useGrant"]>;
    readonly operad?: Parameters<ClaudeAdapter["start"]>[0]["operad"];
  } = {},
) {
  const work = given.work ?? workDir();
  const record = join(work, "..", "record.jsonl");
  const adapter = new ClaudeAdapter({
    env: { ...process.env },
    spawnClaudeCodeProcess: fakeSpawn({ steps: [...steps, { say: result() }] }, record, () => undefined),
    ...(given.useGrant === undefined ? {} : { useGrant: given.useGrant }),
  });
  const session = await adapter.start({
    cwd: work,
    prompt: "hello",
    access,
    ...(given.operad === undefined ? {} : { operad: given.operad }),
  });
  const questions: AgentQuestion[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    if (event.type === "question") {
      questions.push(event.question);
      expect(await session.answerQuestion(event.question.id, { choices: [given.answer ?? "allow_once"] })).toBe(true);
    }
    if (event.type === "end") end = event;
  }
  const lines = existsSync(record)
    ? readFileSync(record, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    : [];
  const replies = lines.filter((entry) => entry["hookReply"] === "PreToolUse");
  const answered = lines.find((entry) => "askReply" in entry)?.["answer"] as
    | { behavior?: unknown; message?: unknown; updatedInput?: unknown }
    | undefined;
  return { questions, end, replies, hook: decisionOfReply(replies[0]), canUse: answered };
}

type Played = Awaited<ReturnType<typeof play>>;

/** Both the hook and `canUseTool` refused, each with one line naming why, and nobody was asked. */
function expectRefused(played: Played, why: RegExp): void {
  expect(played.hook.decision).toBe("deny");
  expect(String(played.hook.reason)).toMatch(why);
  expect(String(played.hook.reason)).not.toContain("\n");
  expect(played.canUse?.behavior).toBe("deny");
  expect(String(played.canUse?.message)).toMatch(why);
  expect(String(played.canUse?.message)).not.toContain("\n");
  expect(played.questions).toEqual([]);
  expect(played.end?.reason).toBe("done");
}

/** A query that says `messages` in place of the SDK, and keeps the options it was given. */
function scripted(messages: () => AsyncGenerator<unknown>, seen: Options[] = []): WorkerHooks {
  const query = (params: { readonly options?: Options }) => {
    if (params.options !== undefined) seen.push(params.options);
    return Object.assign(messages() as AsyncGenerator<SDKMessage>, {
      initializationResult: async () => ({ account: {} }),
      streamInput: async () => undefined,
      close: () => undefined,
    });
  };
  return {
    query: query as unknown as NonNullable<WorkerHooks["query"]>,
    spawnClaudeCodeProcess: (() => {
      throw new Error("the fake query must not spawn claude");
    }) as unknown as WorkerHooks["spawnClaudeCodeProcess"],
  };
}

async function* saying(...messages: readonly Record<string, unknown>[]): AsyncGenerator<unknown> {
  for (const message of messages) yield message;
  yield result();
}

/** A background worker whose claude says `messages` and then its result. */
async function workerSaying(messages: readonly Record<string, unknown>[]) {
  const logs: string[] = [];
  const output: Array<Record<string, unknown>> = [];
  const code = await runWorker(
    { prompt: "hello", cwd: workDir(), access: { background: true } },
    {
      line: (line) => void output.push(line as unknown as Record<string, unknown>),
      log: (text) => void logs.push(text),
    },
    new AbortController().signal,
    scripted(() => saying(...messages)),
  );
  const warnings = logs.filter((line) => line.startsWith("claude reported") || line.includes("auto"));
  return { code, warnings, output };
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
): Promise<{ readonly reply: unknown; readonly code: number }> {
  const seen: Options[] = [];
  const ready = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const hooks = scripted(async function* () {
    ready.resolve();
    await gate.promise;
    yield result();
  }, seen);
  const running = runWorker(input, { line: () => undefined, log: () => undefined }, new AbortController().signal, hooks);
  await ready.promise;
  const hook = seen[0]?.hooks?.PreToolUse?.[0]?.hooks[0];
  if (hook === undefined) throw new Error("the PreToolUse hook was not registered");
  const reply = await call(hook);
  gate.resolve();
  return { reply, code: await running };
}

/** The permission options the worker gives the SDK for each request in turn. */
async function optionsFor(...inputs: readonly Omit<Parameters<typeof runWorker>[0], "prompt" | "cwd">[]): Promise<Options[]> {
  const seen: Options[] = [];
  const hooks = scripted(() => saying(), seen);
  for (const input of inputs) {
    await runWorker(
      { prompt: "hello", cwd: workDir(), ...input },
      { line: () => undefined, log: () => undefined },
      new AbortController().signal,
      hooks,
    );
  }
  return seen;
}

const QUESTION = {
  questions: [{ question: "How should it load?", header: "Loader", options: [{ label: "Built-in" }, { label: "Dynamic" }] }],
};
const LONG_MODE = "\u001b" + "m".repeat(39) + "\u0007" + "n".repeat(10);

describe("claude background runs", () => {
  test("a background worker passes auto permission mode and a chat passes default", async () => {
    const seen = await optionsFor({ access: { background: true } }, { access: {} });
    expect(seen.map((options) => options.permissionMode)).toEqual(["auto", "default"]);
    expect(seen.map((options) => options.permissionPrompts)).toEqual(["host", "host"]);
  });

  describe("denied paths, denied commands and read-only writes refuse before any question", () => {
    const read = () => ({ file_path: "/etc/passwd" });
    const remove = () => ({ command: "rm -rf build" });
    const write = (work: string) => ({ file_path: join(work, "a.ts"), content: "x" });
    const noEtc: AccessProfile = { background: true, denyPaths: ["/etc"] };
    const noRm: AccessProfile = { background: true, denyCommands: ["rm"] };
    const readOnly: AccessProfile = { background: true, readOnly: true };
    test.each<[string, string, (work: string) => Record<string, unknown>, AccessProfile, RegExp]>([
      ["auto", "Read", read, noEtc, /denyPaths entry "\/etc"/],
      ["default", "Read", read, noEtc, /denyPaths entry "\/etc"/],
      ["auto", "Bash", remove, noRm, /denyCommands rule "rm"/],
      ["default", "Bash", remove, noRm, /denyCommands rule "rm"/],
      ["auto", "Write", write, readOnly, /under askPaths entry/],
      ["default", "Write", write, readOnly, /under askPaths entry/],
    ])("claude reports %s: %s", async (mode, tool, input, access, why) => {
      const work = workDir();
      expectRefused(await play([{ say: init(mode) }, ...call(tool, input(work))], access, { work }), why);
    });
  });

  describe("a call that would ask is refused with one line and no question", () => {
    test.each<[string, readonly Record<string, unknown>[]]>([
      ["a first init of auto", [init("auto")]],
      ["a first init of bypassPermissions", [init("bypassPermissions")]],
      ["a first init of acceptEdits", [init("acceptEdits")]],
      ["a first init of dontAsk", [init("dontAsk")]],
      ["a first init of plan", [init("plan")]],
      ["a first init of an unknown mode", [init("mysteryMode")]],
      ["a first init with no mode", [initWithoutMode()]],
      ["no init yet", []],
      ["a later status of bypassPermissions", [init("default"), status("bypassPermissions")]],
      ["a later init of bypassPermissions", [init("default"), init("bypassPermissions")]],
      ["a later status of auto", [init("default"), status("auto")]],
      ["a later init of auto", [init("default"), init("auto")]],
      ["a later status of plan", [init("default"), status("plan")]],
      ["a later init of plan", [init("default"), init("plan")]],
      ["a later status of acceptEdits", [init("default"), status("acceptEdits")]],
      ["a later init of acceptEdits", [init("default"), init("acceptEdits")]],
      ["a later status of an unknown mode", [init("default"), status("unknownMode")]],
      ["a later init of an unknown mode", [init("default"), init("unknownMode")]],
      ["only the first init latches: auto, then default", [init("auto"), init("default")]],
      ["only the first init latches: bypassPermissions, then default", [init("bypassPermissions"), init("default")]],
    ])("%s", async (_name, reports) => {
      expectRefused(await play([...reports.map((say) => ({ say })), ...PUSH], ASKS_TO_PUSH), new RegExp(PUSH_RULE));
    });
  });

  describe("a later status or init with no mode or default leaves a default task asking", () => {
    test.each<[string, Record<string, unknown>]>([
      ["a status with no mode", status()],
      ["an init with no mode", initWithoutMode()],
      ["a status of default", status("default")],
      ["an init of default", init("default")],
      ["a status with an empty mode", status("")],
      ["an init with an empty mode", init("")],
      ["a status with a mode that is no text", status(7)],
      ["an init with a mode that is no text", { ...init("default"), permissionMode: 7 }],
    ])("%s", async (_name, report) => {
      const played = await play([{ say: init("default") }, { say: report }, ...PUSH], ASKS_TO_PUSH);
      expect(played.hook.decision).toBe("ask");
      expect(played.questions).toHaveLength(1);
      expect(played.canUse?.behavior).toBe("allow");
      expect(played.end?.reason).toBe("done");
    });
  });

  test.each([
    ["allow_once", "allow"],
    ["reject_once", "deny"],
  ])("a call that would ask becomes a question when auto mode did not engage: %s", async (answer, behavior) => {
    const played = await play([{ say: init("default") }, ...PUSH], ASKS_TO_PUSH, { answer });
    expect(played.hook.decision).toBe("ask");
    expect(String(played.hook.reason)).toContain(PUSH_RULE);
    expect(played.questions).toHaveLength(1);
    expect(played.questions[0]?.prompt).toContain("git push origin main");
    expect(played.questions[0]?.choices?.map((item) => item.label)).toEqual(["allow_once", "reject_once"]);
    expect(played.canUse?.behavior).toBe(behavior);
    expect(played.end?.reason).toBe("done");
  });

  test("the hook tells the SDK to ask when canUseTool could be skipped", async () => {
    const played = await play([{ say: init("default") }, PUSH[0], { say: assistant("m1", "continued") }], ASKS_TO_PUSH);
    expect(played.hook.decision).toBe("ask");
    expect(String(played.hook.reason)).toContain(PUSH_RULE);
    expect(played.questions).toEqual([]);
    expect(played.end?.reason).toBe("done");
  });

  test("a call auto mode would not settle is refused with a one-line reason", async () => {
    const played = await play([{ say: init("auto") }, call("Bash", { command: "ls -la" })[1]], { background: true });
    expect(played.canUse?.behavior).toBe("deny");
    expect(String(played.canUse?.message)).toContain("auto mode did not allow");
    expect(String(played.canUse?.message)).not.toContain("\n");
    expect(played.questions).toEqual([]);
  });

  test.each([
    ["allow_once", "allow"],
    ["reject_once", "deny"],
  ])("a call auto mode would not settle becomes a question when auto mode did not engage: %s", async (answer, behavior) => {
    const steps = [{ say: init("default") }, call("Bash", { command: "ls -la" })[1]];
    const played = await play(steps, { background: true }, { answer });
    expect(played.questions).toHaveLength(1);
    expect(played.questions[0]?.prompt).toContain("ls -la");
    expect(played.questions[0]?.choices?.map((item) => item.label)).toEqual(["allow_once", "reject_once"]);
    expect(played.canUse?.behavior).toBe(behavior);
    expect(played.end?.reason).toBe("done");
  });

  describe("another reported mode is logged, capped and without control characters", () => {
    test.each<[string, readonly Record<string, unknown>[], number, RegExp]>([
      ["a first init of bypassPermissions", [init("bypassPermissions")], 1, /bypassPermissions.*refuses/],
      ["a first init of acceptEdits", [init("acceptEdits")], 1, /acceptEdits.*refuses/],
      ["a first init of dontAsk", [init("dontAsk")], 1, /dontAsk.*refuses/],
      ["a first init of plan", [init("plan")], 1, /plan.*refuses/],
      ["a first init of an unknown mode", [init("mysteryMode")], 1, /mysteryMode.*refuses/],
      ["a first init with no mode", [initWithoutMode()], 1, /no mode.*refuses/],
      [
        "a later bypassPermissions report",
        [init("default"), status("bypassPermissions")],
        2,
        /bypassPermissions.*this task now refuses calls that would ask/,
      ],
      [
        "a later report of a long mode",
        [init("default"), status(LONG_MODE)],
        2,
        new RegExp(`^claude reported ${"m".repeat(39)}n; this task now refuses calls that would ask$`),
      ],
      [
        "a first init of a long mode",
        [init(LONG_MODE)],
        1,
        new RegExp(`^claude reported ${"m".repeat(39)}n instead of auto mode; the task refuses calls that need an answer$`),
      ],
    ])("%s", async (_name, reports, count, last) => {
      const { code, warnings } = await workerSaying(reports);
      expect(code).toBe(0);
      expect(warnings).toHaveLength(count);
      expect(warnings.at(-1)).toMatch(last);
      expect(warnings.at(-1)).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    });
  });

  test("a background init in a mode other than auto logs once and the run goes on", async () => {
    const { code, warnings, output } = await workerSaying([init("default")]);
    expect(code).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("default");
    expect(warnings[0]).toContain("ask the person");
    expect(warnings[0]).not.toContain("\n");
    expect(output.filter((line) => line["type"] === "log")).toHaveLength(1);
    expect(output.find((line) => line["type"] === "result")).toMatchObject({ result: "done" });
    expect(output.some((line) => line["type"] === "result" && line["result"] === "failed")).toBe(false);
  });

  test("with claude reported default, AskUserQuestion reaches askQuestion", async () => {
    const played = await play(
      [{ say: init("default") }, ...call("AskUserQuestion", QUESTION)],
      { background: true },
      { answer: "Dynamic" },
    );
    expect(played.hook.decision).toBe("ask");
    expect(played.questions).toHaveLength(1);
    expect(played.questions[0]?.prompt).toBe("How should it load?");
    expect(played.questions[0]?.choices?.map((choice) => choice.label)).toEqual(["Built-in", "Dynamic"]);
    expect(played.canUse).toMatchObject({
      behavior: "allow",
      updatedInput: { answers: { "How should it load?": "Dynamic" } },
    });
    expect(played.end?.reason).toBe("done");
  });

  test("with claude reported default, ExitPlanMode reaches reviewPlan", async () => {
    const plan = "# Change the loader\n\n1. Edit src/a.ts.";
    const played = await play(
      [{ say: init("default") }, ...call("ExitPlanMode", { plan })],
      { background: true },
      { answer: "Approve" },
    );
    expect(played.hook.decision).toBe("ask");
    expect(played.questions).toHaveLength(1);
    expect(played.questions[0]?.prompt).toContain("Change the loader");
    expect(played.questions[0]?.prompt).toContain("Edit src/a.ts.");
    expect(played.questions[0]?.choices?.map((choice) => choice.label)).toEqual(["Approve", "Request changes"]);
    expect(played.canUse).toMatchObject({ behavior: "allow", updatedInput: { plan } });
    expect(played.end?.reason).toBe("done");
  });

  test("a background question tool is refused without putting a question to a person", async () => {
    const played = await play([{ say: init("auto") }, ...call("AskUserQuestion", QUESTION)], { background: true });
    expect(played.hook.decision).toBe("deny");
    expect(played.canUse?.behavior).toBe("deny");
    expect(played.questions).toEqual([]);
  });

  test.each([
    ["auto", "mcp__operad__list", false],
    ["auto", "mcp__notes__write", true],
    ["default", "mcp__operad__list", false],
    ["default", "mcp__notes__write", true],
  ])("operad's own MCP server rules stay unchanged in a background run: %s, %s", async (mode, tool, denied) => {
    const played = await play(
      [{ say: init(mode) }, call(tool, {})[0]],
      { background: true, allowMcp: [] },
      { operad: { command: "/bin/operad", args: ["mcp"], tools: ["list"] } },
    );
    expect(played.hook.decision === "deny").toBe(denied);
  });

  test("a chat's call that would ask still asks a person", async () => {
    const played = await play([{ say: init("auto") }, ...PUSH], { askCommands: ["git push"] });
    expect(played.questions).toHaveLength(1);
    expect(played.questions[0]?.prompt).toContain("git push origin main");
    expect(played.canUse?.behavior).toBe("allow");
    expect(played.end?.reason).toBe("done");
  });

  describe("a read-only link runs grep, git show and git log without a question", () => {
    const command = "grep -n need src/a.ts | head -20; git show 0123456789abcdef -- src/a.ts; git log --oneline -3";
    const reviewAccess = taskAccess(defaultProjectSettings(), true);

    test("the review profile keeps the default denies", () => {
      expect(reviewAccess.denyPaths).toContain("~/.ssh");
      expect(reviewAccess.denyCommands).toContain("sudo");
    });

    test.each<[string, AccessProfile]>([
      ["read-only background", { background: true, readOnly: true }],
      ["task read-only link profile", reviewAccess],
    ])("%s", async (_name, access) => {
      const steps = [{ say: init("auto") }, call("Bash", { command })[0], { say: assistant("m1", "no findings") }];
      const played = await play(steps, access);
      const reply = played.replies[0];
      expect(reply).toBeDefined();
      expect(reply?.["subtype"]).toBe("success");
      expect(typeof reply?.["response"]).toBe("object");
      expect(reply?.["response"]).not.toBeNull();
      expect(played.hook.decision).not.toBe("deny");
      expect(played.questions).toEqual([]);
      expect(played.end?.reason).toBe("done");
    });
  });

  const REMOVE = { command: "rm -rf build" };
  const GRANTED: AccessProfile = {
    background: true,
    denyCommands: ["rm"],
    grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
  };

  /** A host that says `spends` of each grant it is asked to use, and notes which. */
  function host(spends: boolean) {
    const used: string[] = [];
    return { used, useGrant: (waitId: string) => (used.push(waitId), spends) };
  }

  test("a background grant is spent in the hook once whatever auto mode does", async () => {
    const { used, useGrant } = host(true);
    const steps = [{ say: init("auto") }, call("Bash", REMOVE, "g-1")[0], call("Bash", REMOVE, "g-2")[0]];
    const played = await play(steps, GRANTED, { useGrant });
    expect(played.replies).toHaveLength(2);
    expect(decisionOfReply(played.replies[0]).decision).toBe("allow");
    expect(decisionOfReply(played.replies[1]).decision).toBe("deny");
    expect(String(decisionOfReply(played.replies[1]).reason)).toContain('denyCommands rule "rm"');
    expect(String(decisionOfReply(played.replies[1]).reason)).not.toContain("\n");
    expect(used).toEqual(["w1"]);
    expect(played.end?.reason).toBe("done");
  });

  test("a background grant the host does not use is refused with the reason", async () => {
    const { used, useGrant } = host(false);
    const played = await play([{ say: init("auto") }, call("Bash", REMOVE, "g-1")[0]], GRANTED, { useGrant });
    expect(played.hook.decision).toBe("deny");
    expect(String(played.hook.reason)).toContain('denyCommands rule "rm"');
    expect(String(played.hook.reason)).not.toContain("\n");
    expect(used).toEqual(["w1"]);
  });

  test.each([
    [true, "allow"],
    [false, "deny"],
  ])(
    "a background grant is spent once when auto mode did not engage, even if the host refuses it: the host uses it %p",
    async (spends, decision) => {
      const { used, useGrant } = host(spends);
      const played = await play([{ say: init("default") }, ...call("Bash", REMOVE, "g-1")], GRANTED, { useGrant });
      expect(played.hook.decision).toBe(decision);
      expect(played.canUse?.behavior).toBe(decision);
      expect(used).toEqual(["w1"]);
      expect(played.end?.reason).toBe("done");
    },
  );

  test("the hook fails closed where operad judges the call and keeps a plain chat's behaviour", async () => {
    const seen = await optionsFor({ access: { background: true } }, { access: {}, useOwnSettings: true }, { access: {} });
    expect(seen.map((options) => options.hooks?.PreToolUse?.[0]?.onFailure)).toEqual(["block", "block", undefined]);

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
    const hooked = (input: Parameters<typeof runWorker>[0]) =>
      callHookWhileRunning(input, (hook) =>
        hook(preToolUseEvent(throwingInput()), undefined, { signal: new AbortController().signal }),
      );
    for (const input of [
      { prompt: "hello", cwd: workDir(), access: { background: true } },
      { prompt: "hello", cwd: workDir(), access: {}, useOwnSettings: true },
    ]) {
      const { reply, code } = await hooked(input);
      expect(code).toBe(0);
      const output = (reply as { readonly hookSpecificOutput?: Record<string, unknown> }).hookSpecificOutput;
      expect(output?.["permissionDecision"]).toBe("deny");
      expect(String(output?.["permissionDecisionReason"])).toContain("the check broke");
      expect(String(output?.["permissionDecisionReason"])).not.toContain("\n");
    }
    const plain = await hooked({ prompt: "hello", cwd: workDir(), access: {} });
    expect(plain.code).toBe(0);
    expect(plain.reply).toEqual({});
  });
});
