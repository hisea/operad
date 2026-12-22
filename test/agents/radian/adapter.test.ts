import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { RadianAdapter, RADIAN_FLOOR, RADIAN_MAX_MODEL_CALLS, radianModel } from "../../../src/agents/radian/index.ts";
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
} from "../support.ts";

afterAll(async () => {
  await stopTestProcesses();
  await cleanupTempRoots();
});

const restores: Array<() => void> = [];
afterEach(async () => {
  await stopTestProcesses();
  while (restores.length > 0) restores.pop()?.();
});

function setEnv(name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  restores.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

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
    readonly provider?: string;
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
    ...(options.provider === undefined ? {} : { provider: options.provider }),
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

  test("two text blocks with a tool call between them are paragraphs, and streamed pieces of one block join", async () => {
    const env = await setup("text-blocks");
    const session = await env.adapter.start(request(env, {}));
    const { events } = await runSession(session);
    expect(events.some((event) => event.type === "tool-start")).toBe(true);
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("First block.\n\nSecond block.");
  });

  test("a task's model reaches radian as its --model flag", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start({ ...request(env, {}), model: "task-model" }),
    );
    expect(end.reason).toBe("done");
    const argv = env.recordOf().argv;
    expect(argv.filter((entry) => entry === "--model" || entry.startsWith("--model="))).toHaveLength(1);
    expect(argv[argv.indexOf("--model") + 1]).toBe("task-model");
  });

  test("a task's model replaces a --model in radian's extra arguments", async () => {
    const cases = [
      {
        args: ["--thinking", "off", "--model", "old-model", "--max-model-calls", "12"],
        kept: ["--model", "task-model"],
      },
      {
        args: ["--thinking", "off", "--model=old-model", "--max-model-calls", "12"],
        kept: ["--model=task-model"],
      },
    ];
    for (const item of cases) {
      const env = await setup("done", { args: item.args });
      const { end } = await runSession(
        await env.adapter.start({ ...request(env, {}), model: "task-model" }),
      );
      expect(end.reason).toBe("done");
      const argv = env.recordOf().argv;
      expect(argv).not.toContain("old-model");
      expect(argv).not.toContain("--model=old-model");
      const expected = ["--thinking", "off", ...item.kept, "--max-model-calls", "12"];
      const at = argv.indexOf("--thinking");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(argv.slice(at, at + expected.length)).toEqual(expected);
    }
  });

  test("a task's model inserts after a --model that is followed by another flag", async () => {
    const env = await setup("done", { args: ["--thinking", "off", "--model", "--thinking", "high"] });
    const { end } = await runSession(
      await env.adapter.start({ ...request(env, {}), model: "task-model" }),
    );
    expect(end.reason).toBe("done");
    const argv = env.recordOf().argv;
    const at = argv.indexOf("--thinking");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(argv.slice(at, at + 6)).toEqual([
      "--thinking",
      "off",
      "--model",
      "task-model",
      "--thinking",
      "high",
    ]);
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

  test("radianModel prefixes a model with its provider once", () => {
    expect(radianModel(["--provider", "p", "--model", "p/m"])).toBe("p/m");
    expect(radianModel(["--provider", "p", "--model", "m"])).toBe("p/m");
    expect(radianModel(["--provider", "p"])).toBeUndefined();
  });

  test("the CLI model-call fuse can be chosen by an argument", async () => {
    const env = await setup("done", { args: ["--max-model-calls", "12"] });
    await runSession(await env.adapter.start(request(env, {})));
    const argv = env.recordOf().argv;
    expect(argv.filter((entry) => entry === "--max-model-calls")).toHaveLength(1);
    expect(argv[argv.indexOf("--max-model-calls") + 1]).toBe("12");
    expect(argv).not.toContain(String(RADIAN_MAX_MODEL_CALLS));
  });

  test("a permission request the profile denies is refused", async () => {
    const env = await setup("permission");
    const { end } = await runSession(
      await env.adapter.start(request(env, { denyCommands: ["make test"] })),
    );
    expect(end.reason).toBe("done");
    expect(env.decisions()).toEqual(["reject_once"]);
  });

  test("a permission request the profile allows runs without asking a person", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(request(env, { askCommands: [] }));
    const questions = await answerQuestions(session, [{ choices: ["reject_once"] }]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["allow_once"]);
  });

  test("a permission request the profile asks about is approved once by a person", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(request(env, { askCommands: ["make test"] }));
    const questions = await answerQuestions(session, [{ choices: ["allow_once"] }]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toBe("Run this command? make test");
    expect(env.decisions()).toEqual(["allow_once"]);
  });

  test("an MCP tool is judged by its server and tool, and a background call is refused", async () => {
    const env = await setup("mcp");
    const session = await env.adapter.start(request(env, { allowMcp: [] }));
    const questions = await answerQuestions(session, [{ choices: ["allow_once"] }]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("mcp notes.echo");
    expect(env.decisions()).toEqual(["allow_once"]);

    const background = await setup("mcp");
    const bgSession = await background.adapter.start(
      request(background, { allowMcp: [], background: true }),
    );
    const bgQuestions = await answerQuestions(bgSession, [{ choices: ["reject_once"] }]);
    expect(bgQuestions).toEqual([]);
    expect(background.decisions()).toEqual(["reject_once"]);
  });

  test("a background ask_user question is refused without asking a person", async () => {
    const env = await setup("ask_user");
    const session = await env.adapter.start(request(env, { background: true }));
    const questions = await answerQuestions(session, [{ choices: ["B"] }]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["tier:__decline"]);
  });

  test("an unknown tool, with or without a path, is refused and not judged as a read", async () => {
    for (const mode of ["unknown-tool", "unknown-tool-path"]) {
      const env = await setup(mode);
      const session = await env.adapter.start(request(env, {}));
      const questions = await answerQuestions(session, [{ choices: ["allow_once"] }]);
      expect(questions).toEqual([]);
      expect(env.decisions()).toEqual(["reject_once"]);
    }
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

  test("a continuation loads the session and a different session id fails", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.resume({ ...request(env, {}), sessionId: "session-7" }),
    );
    // This radian answers the load without an id, as the protocol allows.
    expect(end.reason).toBe("done");
    expect(end.sessionId).toBe("session-7");
    expect(env.recordOf().loadedSession).toBe("session-7");
    expect(env.methods()).toContain("session/load");
    expect(env.methods()).not.toContain("session/new");

    const other = await setup("done", { env: { FAKE_RADIAN_LOAD_SESSION: "fresh-session" } });
    const failed = await runSession(
      await other.adapter.resume({ ...request(other, {}), sessionId: "session-7" }),
    );
    expect(failed.end.reason).toBe("failed");
    expect(failed.end.message).toContain("session-7");
  });

  test("cancel sends session/cancel and ends cancelled", async () => {
    const env = await setup("cancel");
    const session = await env.adapter.start(request(env, {}));
    const running = runSession(session);
    const pid = await waitForPid(env.marker);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(env.recordOf().cancelled).toBe(true);
    await waitForGone(pid, 2_000);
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

  test("a server named operad is refused in map and list form", async () => {
    for (const mcpServers of [
      { operad: { command: "/bin/operad", args: [] } },
      [{ name: "operad", command: "/bin/operad", args: [] }],
    ]) {
      const env = await setup("done");
      const { end } = await runSession(
        await env.adapter.start({ ...request(env, {}), mcpServers }),
      );
      expect(end.reason).toBe("failed");
      expect(end.message).toContain("operad");
    }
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

  test("a passing network error is retryable", async () => {
    const env = await setup("network-error");
    const { end } = await runSession(await env.adapter.start(request(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("ECONNRESET");
    expect(end.retryable).toBe(true);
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
