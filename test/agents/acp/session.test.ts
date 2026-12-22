/**
 * One run of an ACP agent from its start to its end event, with a stand-in
 * that is none of the agents operad serves: what grok, agy and radian do alike.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { match, readProfile, type AccessProfile, type ToolCall } from "../../../src/agents/access/index.ts";
import { acpEndOf, acpUsageOf } from "../../../src/agents/acp/end.ts";
import { runAcpSession, type AcpRunOptions } from "../../../src/agents/acp/session.ts";
import { SessionRuntime } from "../../../src/agents/runtime/session.ts";
import {
  alive,
  cleanupTempRoots,
  endEnvCarriers,
  manualClock,
  runSession,
  tempRoot,
  waitForGone,
  waitForPid,
} from "../support.ts";
import type { StandInScript, StandInTurn } from "./stand-in.ts";

const STAND_IN = fileURLToPath(new URL("./stand-in.ts", import.meta.url));
const roots: string[] = [];

afterAll(cleanupTempRoots);
afterEach(async () => {
  for (const root of roots.splice(0)) await endEnvCarriers("OPERAD_TEST_ROOT", root);
});

interface Run {
  readonly runtime: SessionRuntime;
  readonly marker: string;
  readonly cleanups: () => number;
  /** Runs it; settles when the run is over, after its end event was read. */
  go(onEvent?: Parameters<typeof runSession>[1]): ReturnType<typeof runSession>;
  /** The parameters of every message of `method` the agent was sent. */
  sent(method: string): Record<string, unknown>[];
  /** The option its permission request was answered with. */
  picked(): unknown;
}

function profileOf(access: AccessProfile): AccessProfile {
  const read = readProfile(access);
  if (!read.ok) throw new Error(read.message);
  return read.profile;
}

async function setup(
  script: Partial<StandInScript>,
  options: Partial<AcpRunOptions> & { readonly access?: AccessProfile } = {},
): Promise<Run> {
  const root = await tempRoot();
  roots.push(root);
  const record = join(root, "record");
  const marker = join(root, "marker");
  const runtime = new SessionRuntime();
  let cleanups = 0;
  const { access = {}, ...rest } = options;
  const run: AcpRunOptions = {
    runtime,
    cwd: root,
    prompt: "hello",
    profile: profileOf(access),
    program: process.execPath,
    args: [STAND_IN, JSON.stringify({ record, marker, ...script } satisfies StandInScript)],
    env: { OPERAD_TEST_ROOT: root },
    now: () => 0,
    clock: manualClock(),
    mapCall: (name, input) => ({ mapped: name, input }),
    verdictOf: (profile, name, raw, cwd) => {
      const call: ToolCall = { tool: name, input: raw as Record<string, unknown>, cwd };
      return { call, verdict: match(profile, call) };
    },
    useGrant: () => Promise.resolve(true),
    usedGrants: new Set(),
    mapEnd: (ended) =>
      acpEndOf(
        {
          agent: "stand-in",
          resumeSession: options.resumeSession,
          usage: (end, context) => acpUsageOf(end.usage, context),
        },
        ended,
      ),
    onCleanup: () => {
      cleanups += 1;
    },
    ...rest,
  };
  const messages = (): Record<string, unknown>[] =>
    (existsSync(record) ? readFileSync(record, "utf8").split("\n") : [])
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return {
    runtime,
    marker,
    cleanups: () => cleanups,
    go: async (onEvent) => {
      const [heard] = await Promise.all([runSession(runtime, onEvent), runAcpSession(run)]);
      return heard;
    },
    sent: (method) =>
      messages()
        .filter((message) => message["method"] === method)
        .map((message) => (message["params"] ?? {}) as Record<string, unknown>),
    picked: () => {
      const answer = messages().find((message) => message["id"] === "ask-1") as
        | { readonly result?: { readonly outcome?: { readonly optionId?: unknown } } }
        | undefined;
      return answer?.result?.outcome?.optionId;
    },
  };
}

function say(text: string): Record<string, unknown> {
  return { sessionUpdate: "agent_message_chunk", content: { type: "text", text } };
}

function oneTurn(turn: StandInTurn): Partial<StandInScript> {
  return { turns: [turn] };
}

describe("a run that is answered", () => {
  test("opens a session, applies the settings in order, gives the prompt and ends with its usage", async () => {
    const run = await setup(
      oneTurn({
        updates: [say("one "), say("block"), { sessionUpdate: "usage_update", used: 5, size: 9 }],
        result: { stopReason: "end_turn", usage: { inputTokens: 3 } },
      }),
      {
        config: [{ configId: "model", value: "m" }, { configId: "effort", value: "high" }],
        mcpServers: [{ name: "notes" }],
      },
    );
    const { events } = await run.go();
    const usage = { inputTokens: 3, costMicros: null, contextUsed: 5, contextWindow: 9 };
    expect(events).toEqual([
      { type: "text", text: "one " },
      { type: "text", text: "block" },
      { type: "usage", usage },
      { type: "end", reason: "done", sessionId: "stand-in-session", usage },
    ]);
    expect(run.sent("session/new")).toMatchObject([{ mcpServers: [{ name: "notes" }] }]);
    expect(run.sent("session/set_config_option").map((params) => params["configId"])).toEqual(["model", "effort"]);
    expect(run.sent("session/prompt")).toEqual([
      { sessionId: "stand-in-session", prompt: [{ type: "text", text: "hello" }] },
    ]);
    expect(run.cleanups()).toBe(1);
  });

  test("text blocks with a tool call between them are paragraphs", async () => {
    const call = { toolCallId: "t1", name: "read" };
    const run = await setup(
      oneTurn({
        updates: [
          say("one"),
          { sessionUpdate: "tool_call", ...call, rawInput: {} },
          { sessionUpdate: "tool_call_update", ...call, status: "completed" },
          say("two"),
        ],
      }),
    );
    const { events } = await run.go();
    expect(events.slice(0, 4)).toMatchObject([
      { type: "text", text: "one" },
      { type: "tool-start", id: "t1", name: "read" },
      { type: "tool-end", id: "t1", name: "read" },
      { type: "text", text: "\n\ntwo" },
    ]);
  });

  test("a secret never reaches an event", async () => {
    const run = await setup(oneTurn({ updates: [say("it is hush-hush")] }), { secrets: ["hush-hush"] });
    expect((await run.go()).events[0]).toEqual({ type: "text", text: "it is ***" });
  });
});

describe("a session gone on in", () => {
  test("is loaded, not opened, and an answer without an id is that session", async () => {
    const run = await setup({}, { resumeSession: "s1" });
    expect((await run.go()).end).toMatchObject({ reason: "done", sessionId: "s1" });
    expect(run.sent("session/load")).toMatchObject([{ sessionId: "s1" }]);
    expect(run.sent("session/new")).toEqual([]);
  });

  test("another session fails before a setting or the prompt is sent", async () => {
    const run = await setup({ loads: "s2" }, { resumeSession: "s1", config: [{ configId: "model", value: "m" }] });
    expect((await run.go()).end).toEqual({
      type: "end",
      reason: "failed",
      sessionId: "s1",
      message: "stand-in did not continue the session s1; it answered with s2",
    });
    expect(run.sent("session/set_config_option")).toEqual([]);
    expect(run.sent("session/prompt")).toEqual([]);
  });

  test("an agent that cannot load one fails", async () => {
    const run = await setup({ cannotLoad: true }, { resumeSession: "s1" });
    const { end } = await run.go();
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("cannot resume a session");
    expect(run.sent("session/load")).toEqual([]);
  });
});

test.each([
  ["initialize", "stand-in failed to initialize ACP: ECONNRESET"],
  ["session/new", "stand-in failed to open a session: ECONNRESET"],
  ["session/set_config_option", "stand-in refused the setting model: ECONNRESET"],
])("a failed %s ends the run with its message, and no prompt is given", async (method, message) => {
  const run = await setup({ errors: { [method]: "ECONNRESET" } }, { config: [{ configId: "model", value: "m" }] });
  expect((await run.go()).end).toMatchObject({ reason: "failed", message, retryable: true });
  expect(run.sent("session/prompt")).toEqual([]);
  expect(run.cleanups()).toBe(1);
});

describe("a run whose agent did not answer", () => {
  test("a process that ends in its turn fails with its code and its last words", async () => {
    const run = await setup(oneTurn({ updates: [say("half")], exit: { code: 3, stderr: "a panic\n" } }));
    const { events, end } = await run.go();
    expect(events[0]).toEqual({ type: "text", text: "half" });
    expect(end.message).toBe("stand-in ended without a result (exit code 3): a panic");
  });

  test("an error of the prompt fails the run and keeps the text", async () => {
    const run = await setup(oneTurn({ updates: [say("half")], error: { code: -32000, message: "no" } }));
    const { events } = await run.go();
    expect(events).toMatchObject([
      { type: "text", text: "half" },
      { type: "end", reason: "failed", message: "stand-in failed while answering: no" },
    ]);
  });

  test("a program that is not on PATH is named", async () => {
    const run = await setup({}, { program: "no-such-agent", resumeSession: "s1" });
    expect((await run.go()).end).toEqual({
      type: "end",
      reason: "failed",
      sessionId: "s1",
      message: "no-such-agent was not found on PATH",
    });
    expect(run.cleanups()).toBe(1);
  });

  test("a program too old to be spoken to says so in the agent's own words", async () => {
    const onTooOld = (stderr: string) => (stderr.includes("unknown flag") ? "it is too old" : undefined);
    const old = await setup({ exit: { code: 2, stderr: "unknown flag" } }, { onTooOld });
    expect((await old.go()).end.message).toBe("it is too old");
    const other = await setup({ exit: { code: 2, stderr: "a panic" } }, { onTooOld });
    expect((await other.go()).end.message).toBe("stand-in ended without a result (exit code 2): a panic");
  });

  test("arguments that cannot be made end the run, and what it made is cleaned up", async () => {
    const run = await setup(
      {},
      {
        args: () => {
          throw new Error("ECONNRESET");
        },
      },
    );
    expect((await run.go()).end).toMatchObject({ reason: "failed", message: "ECONNRESET", retryable: true });
    expect(run.cleanups()).toBe(1);
  });
});

describe("a stop", () => {
  test("before the agent started starts none", async () => {
    const run = await setup({}, { resumeSession: "s1" });
    const stopping = run.runtime.stop();
    expect((await run.go()).end).toMatchObject({ reason: "cancelled" });
    await stopping;
    expect(run.sent("initialize")).toEqual([]);
  });

  test("asks the agent to cancel its turn, and settles once the process is gone", async () => {
    const clock = manualClock();
    const run = await setup(oneTurn({ cancelled: true }), { clock });
    const going = run.go();
    const pid = await waitForPid(run.marker);
    await run.runtime.stop();
    expect((await going).end).toEqual({ type: "end", reason: "cancelled", sessionId: "stand-in-session" });
    expect(run.sent("session/cancel")).toEqual([{ sessionId: "stand-in-session" }]);
    expect(run.cleanups()).toBe(1);
    await waitForGone(pid);
  });

  test("an agent that does not answer the cancel is ended after the grace", async () => {
    const clock = manualClock();
    const run = await setup(oneTurn({ silent: true }), { clock, cancelGraceMs: 7_000 });
    const going = run.go();
    const pid = await waitForPid(run.marker);
    const stopping = run.runtime.stop();
    await clock.when(() => clock.timers.some((timer) => timer.ms === 7_000));
    expect(alive(pid)).toBe(true);
    clock.fireTimeoutsOf(7_000);
    await stopping;
    expect((await going).end.reason).toBe("cancelled");
    await waitForGone(pid);
  });

  test("an agent that is to be stopped at once is not asked", async () => {
    const run = await setup(oneTurn({ silent: true }), { stopImmediately: () => true });
    const going = run.go();
    const pid = await waitForPid(run.marker);
    await run.runtime.stop();
    expect((await going).end.reason).toBe("cancelled");
    expect(run.sent("session/cancel")).toEqual([]);
    await waitForGone(pid);
  });

  test("closes the question that is open and refuses its call", async () => {
    const run = await setup(
      oneTurn({ permission: { toolCallId: "t1", name: "bash", rawInput: { command: "make test" } }, cancelled: true }),
      { access: { askCommands: ["make test"] } },
    );
    let stopping: Promise<void> | undefined;
    const { events } = await run.go((event) => {
      if (event.type === "question") stopping = run.runtime.stop();
    });
    await stopping;
    expect(events.map((event) => event.type)).toEqual(["question", "question-end", "end"]);
    expect(events.at(-1)).toMatchObject({ reason: "cancelled" });
    expect(run.picked()).toBe("no");
  });
});

describe("a follow-up prompt", () => {
  const followUpWithoutText = "say something";

  test.each([
    ["a silent turn gets one, and its answer ends the run", [{}, { updates: [say("a word")] }], 2],
    ["a second silent turn gets no other", [{}], 2],
    ["a turn with a word gets none", [{ updates: [say("a word")] }], 1],
    ["a turn with only spaces is silent", [{ updates: [say(" \n")] }], 2],
    ["a silent turn that did not end well gets none", [{ result: { stopReason: "refusal" } }], 1],
  ] as const)("%s", async (_name, turns, prompts) => {
    const run = await setup({ turns }, { followUpWithoutText });
    await run.go();
    expect(run.sent("session/prompt")).toHaveLength(prompts);
  });

  test("an agent that has none gets none", async () => {
    const run = await setup({ turns: [{}] });
    expect((await run.go()).end.reason).toBe("done");
    expect(run.sent("session/prompt")).toHaveLength(1);
  });
});

describe("what the agent asks", () => {
  const bash = { toolCallId: "t1", name: "bash", rawInput: { command: "make test" } };
  const question = { toolCallId: "t1", title: "Which?", rawInput: { id: "q", prompt: "Which?", options: [] } };

  test.each([
    ["a call the profile allows runs", bash, {}, "yes", 0],
    ["a call the profile refuses does not", bash, { denyCommands: ["make test"] }, "no", 0],
    ["a call it asks about runs once a person allows it", bash, { askCommands: ["make test"] }, "yes", 1],
    ["a call it asks about in the background does not", bash, { askCommands: ["make test"], background: true }, "no", 0],
    ["a call without a name does not", { toolCallId: "t1", rawInput: {} }, {}, "no", 0],
    ["a question of the agent's own, with nobody to ask, is refused", question, {}, "no", 0],
  ] as const)("%s", async (_name, permission, access, picked, asked) => {
    const run = await setup(oneTurn({ permission }), { access });
    const { events, end } = await run.go(async (event) => {
      if (event.type !== "question") return;
      expect(await run.runtime.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
    });
    expect(run.picked()).toBe(picked);
    expect(events.filter((event) => event.type === "question")).toHaveLength(asked);
    expect(end.reason).toBe("done");
  });

  test("a call a person refuses does not run", async () => {
    const run = await setup(oneTurn({ permission: bash }), { access: { askCommands: ["make test"] } });
    await run.go(async (event) => {
      if (event.type === "question") await run.runtime.answerQuestion(event.question.id, { choices: ["reject_once"] });
    });
    expect(run.picked()).toBe("no");
  });

  test("a grant lets its call run without a question, and is used up", async () => {
    const access = { askCommands: ["make test"], grants: [{ waitId: "w1", kind: "command", value: "make test" }] } as const;
    const usedGrants = new Set<string>();
    const run = await setup(oneTurn({ permission: bash }), { access, usedGrants });
    const { events } = await run.go();
    expect(events.map((event) => event.type)).not.toContain("question");
    expect(run.picked()).toBe("yes");
    expect([...usedGrants]).toEqual(["w1"]);
  });

  test("a question of the agent's own goes to what the agent's adapter gives for it", async () => {
    const run = await setup(oneTurn({ permission: question }), { onQuestion: () => Promise.resolve("yes") });
    await run.go();
    expect(run.picked()).toBe("yes");
  });
});
