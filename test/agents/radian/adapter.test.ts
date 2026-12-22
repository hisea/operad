import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { RadianAdapter, RADIAN_FLOOR, RADIAN_MAX_MODEL_CALLS } from "../../../src/agents/radian/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import {
  fakeRadian,
  processesUnder,
  stopTestProcesses,
  testRoot,
  tempRoots,
  waitForJson,
} from "./support.ts";
import {
  alive,
  cleanupTempRoots,
  manualClock,
  runSession,
  waitForFile,
  waitForGone,
  waitForPid,
  type ManualClock,
  restoreEnv,
  setEnv,
} from "../support.ts";

afterAll(async () => {
  await stopTestProcesses();
  await cleanupTempRoots();
});

afterEach(async () => {
  await stopTestProcesses();
  restoreEnv();
});

interface Recorded {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly workspace: string;
  readonly prompt: string | null;
  readonly decisions: readonly (string | null)[];
  readonly outcomes: readonly (Record<string, unknown> | null)[];
  readonly methods: readonly string[];
  readonly steers: readonly { readonly sessionId: string; readonly text: string }[];
  readonly loadedSession?: string;
  readonly cancelled: boolean;
}

interface TestEnv {
  readonly root: string;
  readonly clock: ManualClock;
  readonly record: string;
  readonly marker: string;
  readonly release: string;
  readonly adapter: RadianAdapter;
  recordOf(): Recorded;
  outcome(): Record<string, unknown> | null;
  decisions(): readonly (string | null)[];
  methods(): readonly string[];
  prompt(): string | null;
}

async function setup(
  mode: string,
  options: {
    readonly args?: readonly string[];
    readonly model?: string;
    readonly secretValues?: readonly string[];
    readonly env?: Record<string, string>;
    readonly clock?: ManualClock;
  } = {},
): Promise<TestEnv> {
  const root = await testRoot();
  const bin = await fakeRadian(root);
  setEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  setEnv("FAKE_RADIAN_MODE", mode);
  const record = join(root, "record.json");
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv("FAKE_RADIAN_RECORD", record);
  setEnv("FAKE_RADIAN_MARKER", marker);
  setEnv("FAKE_RADIAN_RELEASE", release);
  for (const [name, value] of Object.entries(options.env ?? {})) setEnv(name, value);
  const clock = options.clock ?? manualClock();
  const adapter = new RadianAdapter({
    clock,
    ...(options.args === undefined ? {} : { args: options.args }),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.secretValues === undefined ? {} : { secretValues: options.secretValues }),
  });
  const recordOf = (): Recorded => JSON.parse(readFileSync(record, "utf8")) as Recorded;
  return {
    root,
    clock,
    record,
    marker,
    release,
    adapter,
    recordOf,
    outcome: () => recordOf().outcomes.at(-1) ?? null,
    decisions: () => recordOf().decisions,
    methods: () => recordOf().methods,
    prompt: () => recordOf().prompt,
  };
}

function request(env: TestEnv, access: AccessProfile, prompt = "hello") {
  return { cwd: env.root, prompt, access };
}

async function answerQuestions(
  session: Awaited<ReturnType<RadianAdapter["start"]>>,
  answers: Array<{ readonly choices?: readonly string[]; readonly text?: string }>,
): Promise<AgentQuestion[]> {
  const questions: AgentQuestion[] = [];
  let index = 0;
  await runSession(session, async (event) => {
    if (event.type !== "question") return;
    questions.push(event.question);
    const answer = answers[index] ?? {};
    index += 1;
    expect(await session.answerQuestion(event.question.id, answer)).toBe(true);
  });
  return questions;
}

describe("the radian adapter", () => {
  test("starts radian acp with core tools and the model-call fuse, then reads the answer", async () => {
    const env = await setup("done", { args: ["--thinking", "off"] });
    const { events, end } = await runSession(await env.adapter.start(request(env, {})));
    expect(end).toMatchObject({
      reason: "done",
      sessionId: "fake-session",
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicros: 1234,
        contextUsed: 18,
        contextWindow: 200_000,
      },
    });
    const record = env.recordOf();
    expect(record.prompt).toBe("hello");
    expect(record.workspace).toBe(env.root);
    expect(record.methods).toContain("initialize");
    expect(record.methods).toContain("session/new");
    expect(record.methods).toContain("session/prompt");
    expect(record.argv).toEqual([
      "acp",
      "--workspace",
      env.root,
      "--tools",
      "core",
      "--approval",
      "always",
      "--profile",
      "full",
      "--max-model-calls",
      "1000",
      "--thinking",
      "off",
    ]);
    expect(record.argv).not.toContain("-p");
    expect(record.argv).not.toContain("--resume");
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("fake final message");
  });

  test.each([
    {
      title: "a task's model replaces a --model in radian's extra arguments",
      args: ["--thinking", "off", "--model", "old-model", "--max-model-calls", "12"],
      expected: ["--thinking", "off", "--model", "task-model", "--max-model-calls", "12"],
    },
    {
      title: "a task's model replaces a --model=value in radian's extra arguments",
      args: ["--thinking", "off", "--model=old-model", "--max-model-calls", "12"],
      expected: ["--thinking", "off", "--model=task-model", "--max-model-calls", "12"],
    },
    {
      title: "a task's model inserts after a --model that is followed by another flag",
      args: ["--thinking", "off", "--model", "--thinking", "high"],
      expected: ["--thinking", "off", "--model", "task-model", "--thinking", "high"],
    },
    { title: "the adapter's model is radian's when the task names none", set: "set-model", args: [], expected: ["--model", "set-model"] },
    { title: "a --model in the extra arguments wins over the adapter's model", set: "set-model", args: ["--model", "mine"], expected: ["--model", "mine"] },
  ])("$title", async ({ args, expected, set }) => {
    const env = await setup("done", { args, ...(set === undefined ? {} : { model: set }) });
    const task = set === undefined ? { model: "task-model" } : {};
    const { end } = await runSession(await env.adapter.start({ ...request(env, {}), ...task }));
    expect(end.reason).toBe("done");
    const argv = env.recordOf().argv;
    expect(argv).not.toContain("old-model");
    expect(argv).not.toContain("--model=old-model");
    expect(argv.filter((entry) => entry === "--model" || entry.startsWith("--model="))).toHaveLength(1);
    const at = argv.indexOf(expected[0] ?? "");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(argv.slice(at, at + expected.length)).toEqual(expected);
  });

  test("tool updates become events with masked summaries and no tool output", async () => {
    const env = await setup("tool-detail", { secretValues: ["supersecret"] });
    const { events, end } = await runSession(await env.adapter.start(request(env, {})));
    expect(end.reason).toBe("done");
    const starts = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool-start" }> => event.type === "tool-start",
    );
    expect(starts[0]).toMatchObject({ id: "t1", name: "shell", summary: "token=*** make test" });
    const toolEnd = events.find(
      (event): event is Extract<AgentEvent, { type: "tool-end" }> => event.type === "tool-end",
    );
    expect(toolEnd).toMatchObject({ id: "t1", error: "boom" });
    expect(JSON.stringify(events)).not.toContain("supersecret");
    expect(JSON.stringify(events)).not.toContain("SECRET OUTPUT");
  });

  test("a missing or incomplete cost leaves the cost unknown or known", async () => {
    const noCost = await setup("no-cost");
    const noCostEnd = await runSession(await noCost.adapter.start(request(noCost, {})));
    expect(noCostEnd.end.usage?.costMicros).toBeNull();
    const incomplete = await setup("incomplete");
    const incompleteEnd = await runSession(await incomplete.adapter.start(request(incomplete, {})));
    expect(incompleteEnd.end.usage?.costMicros).toBe(900);
  });

  test("the CLI model-call fuse can be chosen by an argument", async () => {
    const env = await setup("done", { args: ["--max-model-calls", "12"] });
    await runSession(await env.adapter.start(request(env, {})));
    const argv = env.recordOf().argv;
    expect(argv.filter((entry) => entry === "--max-model-calls")).toHaveLength(1);
    expect(argv[argv.indexOf("--max-model-calls") + 1]).toBe("12");
    expect(argv).not.toContain(String(RADIAN_MAX_MODEL_CALLS));
  });

  test.each<{
    title: string;
    mode: string;
    access: AccessProfile;
    answer: string;
    asked: readonly string[];
    decision: string;
  }>([
    { title: "a command the profile denies is refused", mode: "permission", access: { denyCommands: ["make test"] }, answer: "allow_once", asked: [], decision: "reject_once" },
    { title: "a command the profile allows runs without asking a person", mode: "permission", access: { askCommands: [] }, answer: "reject_once", asked: [], decision: "allow_once" },
    { title: "a command the profile asks about is approved once by a person", mode: "permission", access: { askCommands: ["make test"] }, answer: "allow_once", asked: ["Run this command? make test"], decision: "allow_once" },
    { title: "an MCP tool is judged by its server and tool", mode: "mcp", access: { allowMcp: [] }, answer: "allow_once", asked: ["Run this command? mcp notes.echo"], decision: "allow_once" },
    { title: "a background MCP call the profile asks about is refused", mode: "mcp", access: { allowMcp: [], background: true }, answer: "reject_once", asked: [], decision: "reject_once" },
    { title: "a background ask_user question is refused without asking a person", mode: "ask_user", access: { background: true }, answer: "B", asked: [], decision: "tier:__decline" },
    { title: "an unknown tool is refused and not judged as a read", mode: "unknown-tool", access: {}, answer: "allow_once", asked: [], decision: "reject_once" },
    { title: "an unknown tool with a path is refused and not judged as a read", mode: "unknown-tool-path", access: {}, answer: "allow_once", asked: [], decision: "reject_once" },
  ])("$title", async ({ mode, access, answer, asked, decision }) => {
    const env = await setup(mode);
    const session = await env.adapter.start(request(env, access));
    const questions: AgentQuestion[] = [];
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      questions.push(event.question);
      expect(await session.answerQuestion(event.question.id, { choices: [answer] })).toBe(true);
    });
    expect(end.reason).toBe("done");
    expect(questions.map((question) => question.prompt)).toEqual([...asked]);
    expect(env.decisions()).toEqual([decision]);
  });

  test("a one-time grant lets its exact call run and is used up before the call", async () => {
    const env = await setup("permission");
    const used: string[] = [];
    const adapter = new RadianAdapter({
      clock: env.clock,
      useGrant: (waitId) => {
        used.push(waitId);
        return true;
      },
    });
    const profile: AccessProfile = {
      askCommands: ["make test"],
      grants: [{ waitId: "w1", kind: "command", value: "make test" }],
    };
    const session = await adapter.start(request(env, profile));
    const questions = await answerQuestions(session, [{ choices: ["allow_once"] }]);
    expect(questions).toEqual([]);
    expect(used).toEqual(["w1"]);
    expect(env.decisions()).toEqual(["allow_once"]);
    const second = await adapter.start(request(env, profile));
    const secondQuestions = await answerQuestions(second, [{ choices: ["allow_once"] }]);
    expect(secondQuestions).toHaveLength(1);
    expect(used).toEqual(["w1"]);
    expect(env.decisions()).toEqual(["allow_once"]);
  });

  test("an ask_user question picks a choice only by exact option id or label", async () => {
    const env = await setup("ask_user");
    const session = await env.adapter.start(request(env, {}));
    const questions = await answerQuestions(session, [{ choices: [" TIER:B "] }]);
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      prompt: "Which tier?",
      choices: [{ label: "A" }, { label: "B" }],
      freeText: true,
    });
    expect(env.decisions()).toEqual(["tier:b"]);
  });

  test("a radian text question picks exact labels and refuses free text without substring matching", async () => {
    const exact = await setup("ask_user_text");
    const exactQuestions = await answerQuestions(
      await exact.adapter.start(request(exact, {})),
      [{ text: " GIALLO " }],
    );
    expect(exactQuestions).toHaveLength(1);
    expect(exactQuestions[0]).toMatchObject({
      prompt: "How should the view look?",
      choices: [{ label: "Built-in" }, { label: "Giallo" }],
      freeText: true,
    });
    expect(exact.decisions()).toEqual(["detail:giallo"]);
    expect(exact.outcome()).toEqual({ outcome: "selected", optionId: "detail:giallo" });

    for (const text of ["not Giallo", "use a solarized theme"]) {
      const env = await setup("ask_user_text");
      const session = await env.adapter.start(request(env, {}));
      let refused: unknown;
      await runSession(session, async (event) => {
        if (event.type !== "question") return;
        try {
          await session.answerQuestion(event.question.id, { text });
        } catch (error) {
          refused = error;
        }
        expect(await session.answerQuestion(event.question.id, { text: "Giallo" })).toBe(true);
      });
      expect(String(refused instanceof Error ? refused.message : refused)).toContain("free-text");
      expect(env.outcome()).toEqual({ outcome: "selected", optionId: "detail:giallo" });
    }
  });

  test("free text is refused with a reason and the question stays open", async () => {
    const env = await setup("ask_user");
    const session = await env.adapter.start(request(env, {}));
    let refused: unknown;
    await runSession(session, async (event) => {
      if (event.type !== "question") return;
      try {
        await session.answerQuestion(event.question.id, { text: "neither, wait" });
      } catch (error) {
        refused = error;
      }
      expect(await session.answerQuestion(event.question.id, { choices: ["A"] })).toBe(true);
    });
    expect(String(refused instanceof Error ? refused.message : refused)).toContain("free-text");
    expect(env.decisions()).toEqual(["tier:a"]);
  });

  test("multiple choices or an option with a note are refused with a reason, and one option works", async () => {
    const env = await setup("ask_multi", { env: { FAKE_RADIAN_ALLOW_OTHER: "1" } });
    const session = await env.adapter.start(request(env, {}));
    const errors: string[] = [];
    await runSession(session, async (event) => {
      if (event.type !== "question") return;
      for (const answer of [
        { choices: ["B", "A"] },
        { choices: ["B"], text: "prefer both" },
      ]) {
        try {
          await session.answerQuestion(event.question.id, answer);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : String(error));
        }
      }
      expect(await session.answerQuestion(event.question.id, { choices: ["B"] })).toBe(true);
    });
    expect(errors[0]).toContain("one option");
    expect(errors[1]).toContain("free-text");
    expect(env.decisions()).toEqual(["tier:b"]);
    expect(env.outcome()).toEqual({ outcome: "selected", optionId: "tier:b" });
  });

  test("a message during a run is steered and counted as taken", async () => {
    const env = await setup("gated");
    const session = await env.adapter.start(request(env, {}));
    const running = runSession(session);
    await waitForFile(env.marker);
    expect(await session.sendMessage("change direction")).toBe(true);
    expect(env.recordOf().steers).toHaveLength(1);
    writeFileSync(env.release, "go");
    const { end } = await running;
    expect(end.reason).toBe("done");
    expect(env.recordOf().steers).toEqual([
      { sessionId: "fake-session", text: "change direction" },
    ]);
  });

  test("a message radian did not take is refused", async () => {
    const env = await setup("gated", { env: { FAKE_RADIAN_STEER_TAKEN: "false" } });
    const session = await env.adapter.start(request(env, {}));
    const running = runSession(session);
    await waitForFile(env.marker);
    expect(await session.sendMessage("leave me")).toBe(false);
    writeFileSync(env.release, "go");
    const { end } = await running;
    expect(end.reason).toBe("done");
    expect(env.recordOf().steers).toEqual([
      { sessionId: "fake-session", text: "leave me" },
    ]);
  });

  test("a radian without the steer capability refuses a message, including one sent early", async () => {
    const env = await setup("gated", { env: { FAKE_RADIAN_NO_STEER: "1" } });
    const session = await env.adapter.start(request(env, {}));
    const early = session.sendMessage("early");
    const running = runSession(session);
    await waitForFile(env.marker);
    expect(await early).toBe(false);
    expect(await session.sendMessage("wait")).toBe(false);
    writeFileSync(env.release, "go");
    const { end } = await running;
    expect(end.reason).toBe("done");
    expect(env.methods()).not.toContain("_radian/steer");
  });

  test("named MCP servers are written to a config that is removed when the run ends", async () => {
    const env = await setup("gated");
    const session = await env.adapter.start({
      ...request(env, {}),
      mcpServers: { notes: { command: "/bin/guard", args: ["--bot", "default"], env: { A: "1" } } },
    });
    const running = runSession(session);
    await waitForFile(env.marker);
    const argv = env.recordOf().argv;
    const at = argv.indexOf("--mcp-config");
    expect(at).toBeGreaterThan(-1);
    const file = argv[at + 1] ?? "";
    const config = JSON.parse(readFileSync(file, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: Record<string, string> }>;
    };
    expect(config.mcpServers).toEqual({
      notes: { command: "/bin/guard", args: ["--bot", "default"], env: { A: "1" } },
    });
    writeFileSync(env.release, "go");
    const { end } = await running;
    expect(end.reason).toBe("done");
    expect(existsSync(file)).toBe(false);
  });

  test("a radian too old for --tools core ends failed naming the floor", async () => {
    const env = await setup("too-old");
    const { end } = await runSession(await env.adapter.start(request(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain(RADIAN_FLOOR);
  });

  test("a stopped turn with a model error ends failed with its model error", async () => {
    const env = await setup("refusal");
    const { end } = await runSession(await env.adapter.start(request(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.modelError).toMatchObject({
      kind: "usage_limit",
      retry_after_secs: 30,
    });
    expect(end.retryable).toBeUndefined();
  });

  test("a radian that is not on PATH fails with a clear reason", async () => {
    const env = await setup("done");
    const empty = join(env.root, "empty");
    await Bun.write(join(empty, ".keep"), "");
    setEnv("PATH", empty);
    const { end } = await runSession(await env.adapter.start(request(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("radian was not found on PATH");
  });

  test("a cwd that does not exist fails with a clear reason", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start({ cwd: join(env.root, "absent"), prompt: "hello", access: {} }),
    );
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("cwd does not exist");
  });

  test("no process started by these tests is left alive", () => {
    expect(processesUnder(tempRoots())).toEqual([]);
  });
});
