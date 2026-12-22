import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { manualClock } from "../../manual-clock.ts";
import { GrokAdapter } from "../../../src/agents/grok/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import {
  cleanupTempRoots,
  checkedPid,
  alive,
  endEnvCarriers,
  runSession,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-grok-acp-server.ts", import.meta.url));
const restores: Array<() => void> = [];
const roots: string[] = [];

async function cleanRoots(): Promise<void> {
  for (const root of roots.splice(0)) await endEnvCarriers("OPERAD_TEST_ROOT", root);
}

afterEach(async () => {
  await cleanRoots();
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

interface TestEnv {
  readonly root: string;
  readonly record: string;
  readonly marker: string;
  readonly release: string;
  readonly adapter: GrokAdapter;
  sent(): Record<string, unknown>[];
  methods(): string[];
  paramsOf(method: string): Record<string, unknown>[];
  decisions(): (string | null)[];
}

async function setup(
  mode: string,
  options: {
    readonly model?: string;
    readonly effort?: string;
    readonly vars?: Record<string, string>;
    readonly clock?: ReturnType<typeof manualClock>;
    readonly watchLevel?: () => () => void;
  } = {},
): Promise<TestEnv> {
  const root = await tempRoot();
  roots.push(root);
  setEnv("OPERAD_TEST_ROOT", root);
  const record = join(root, "record.jsonl");
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv("FAKE_GROK_MODE", mode);
  setEnv("FAKE_GROK_RECORD", record);
  setEnv("FAKE_GROK_MARKER", marker);
  setEnv("FAKE_GROK_RELEASE", release);
  for (const [name, value] of Object.entries(options.vars ?? {})) setEnv(name, value);
  const adapter = new GrokAdapter({
    command: [process.execPath, FAKE],
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.effort === undefined ? {} : { effort: options.effort }),
    ...(options.watchLevel === undefined ? {} : { watchLevel: options.watchLevel }),
  });
  const sent = (): Record<string, unknown>[] => {
    try {
      return readFileSync(record, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    } catch {
      return [];
    }
  };
  return {
    root,
    record,
    marker,
    release,
    adapter,
    sent,
    methods: () =>
      sent().flatMap((message) =>
        typeof message["method"] === "string" ? [message["method"]] : [],
      ),
    paramsOf: (method) =>
      sent()
        .filter((message) => message["method"] === method)
        .map((message) => (message["params"] ?? {}) as Record<string, unknown>),
    decisions: () =>
      sent()
        .filter((message) => message["type"] === "decision")
        .map((message) => (typeof message["choice"] === "string" ? message["choice"] : null)),
  };
}

function request(env: TestEnv, access: AccessProfile) {
  return { cwd: env.root, prompt: "hello", access };
}

function promptTextOf(env: TestEnv): string {
  const prompt = env.paramsOf("session/prompt")[0]?.["prompt"];
  if (!Array.isArray(prompt)) return "";
  return prompt
    .map((block) => {
      if (typeof block !== "object" || block === null) return "";
      const text = Reflect.get(block, "text");
      return typeof text === "string" ? text : "";
    })
    .join("");
}

async function answerQuestions(session: Awaited<ReturnType<GrokAdapter["start"]>>, choices: readonly string[]): Promise<AgentQuestion[]> {
  const questions: AgentQuestion[] = [];
  await runSession(session, async (event) => {
    if (event.type !== "question") return;
    questions.push(event.question);
    expect(await session.answerQuestion(event.question.id, { choices: [...choices] })).toBe(true);
  });
  return questions;
}

describe("the grok adapter", () => {
  test("a request's effort wins over the adapter's own", async () => {
    const env = await setup("done", { effort: "low" });
    await runSession(await env.adapter.start({ ...request(env, { level: "full" }), effort: "xhigh" }));
    expect(env.paramsOf("session/set_config_option")).toEqual([
      { sessionId: "fake-grok-session", configId: "reasoning_effort", value: "xhigh" },
    ]);
  });

  test("runs grok with the full-access flags and reads the prompt answer", async () => {
    const env = await setup("done", { model: "grok-4.6", effort: "low" });
    const { events, end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end).toMatchObject({
      reason: "done",
      sessionId: "fake-grok-session",
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 0,
        costMicros: null,
        contextUsed: 18,
      },
    });
    const start = env.sent().find((line) => line["type"] === "start");
    const argv = start?.["argv"] as string[];
    expect(argv).toContain("--permission-mode");
    expect(argv).toContain("default");
    expect(argv).toContain("--no-memory");
    expect(argv).toContain("--no-subagents");
    expect(argv).not.toContain("--always-approve");
    expect(argv.slice(-3)).toEqual(["agent", "--no-leader", "stdio"]);
    expect((start?.["env"] as { DISABLE_TELEMETRY?: string }).DISABLE_TELEMETRY).toBe("1");
    expect(env.paramsOf("session/set_config_option")).toEqual([
      { sessionId: "fake-grok-session", configId: "model", value: "grok-4.6" },
      { sessionId: "fake-grok-session", configId: "reasoning_effort", value: "low" },
    ]);
    expect(promptTextOf(env)).toBe("hello");
    expect(events.filter((event) => event.type === "text").map((event) => (event as { text: string }).text).join("")).toBe(
      "grok says hello",
    );
    expect(
      events.some((event) => event.type === "thinking" && event.text === "thinking about it"),
    ).toBe(true);
  });

  test("two text blocks with a tool call between them are paragraphs, and streamed pieces of one block join", async () => {
    const env = await setup("text-blocks");
    const session = await env.adapter.start(request(env, { level: "full" }));
    const { events } = await runSession(session);
    expect(events.some((event) => event.type === "tool-start")).toBe(true);
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("First block.\n\nSecond block.");
  });

  test("a task's model reaches grok's session config", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start({ ...request(env, { level: "full" }), model: "task-model" }),
    );
    expect(end.reason).toBe("done");
    expect(env.paramsOf("session/set_config_option")).toContainEqual({
      sessionId: "fake-grok-session",
      configId: "model",
      value: "task-model",
    });
  });

  test("tool updates become start and end events with masked summaries", async () => {
    const env = await setup("tool-detail");
    const adapter = new GrokAdapter({
      command: [process.execPath, FAKE],
      secretValues: ["supersecret"],
    });
    const { events, end } = await runSession(await adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("done");
    const starts = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool-start" }> => event.type === "tool-start",
    );
    expect(starts[0]).toMatchObject({ id: "r1", name: "read_file" });
    expect(starts[1]).toMatchObject({
      id: "t1",
      name: "run_terminal_command",
      summary: "token=*** make test",
    });
    const ends = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool-end" }> => event.type === "tool-end",
    );
    expect(ends[1]).toMatchObject({ id: "t1", name: "run_terminal_command", error: "boom" });
    expect(JSON.stringify(events)).not.toContain("supersecret");
    expect(JSON.stringify(events)).not.toContain("SECRET OUTPUT");
  });

  test("every deny reaches grok as its own --deny rule", async () => {
    const env = await setup("done");
    await runSession(
      await env.adapter.start(
        request(env, { allowMcp: [], denyPaths: ["/w/secret.txt"], denyCommands: ["cat", "make test"] }),
      ),
    );
    const start = env.sent().find((line) => line["type"] === "start");
    const argv = start?.["argv"] as string[];
    const rules = argv.flatMap((word, at) => (argv[at - 1] === "--deny" ? [word] : []));
    expect(rules).toContain("Read(/w/secret.txt)");
    expect(rules).toContain("Read(/w/secret.txt/**)");
    expect(rules).toContain("Edit(/w/secret.txt)");
    expect(rules).toContain("Bash(cat *)");
    expect(rules).toContain("Bash(make *test*)");
    expect(rules).toContain("Read(**/.git/config)");
  });

  test("a denied command is refused and ends failed naming the call", async () => {
    const env = await setup("command-permission");
    const { end } = await runSession(await env.adapter.start(request(env, { denyCommands: ["make test"] })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("run_terminal_command");
    expect(env.decisions()).toEqual(["reject-once"]);
  });

  test("a write under a denied path is refused", async () => {
    const env = await setup("write-permission", { vars: { FAKE_GROK_PATH: "/w/secret.txt" } });
    const { end } = await runSession(await env.adapter.start(request(env, { denyPaths: ["/w/secret.txt"] })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("refused");
    expect(env.decisions()).toEqual(["reject-once"]);
  });

  test("an edit tool is judged by the profile, never as a network tool", async () => {
    const env = await setup("edit-permission", { vars: { FAKE_GROK_PATH: "/w/notes.txt" } });
    const questions = await (async () => {
      const session = await env.adapter.start(
        request(env, { level: "full", denyPaths: ["/w/notes.txt"] }),
      );
      return answerQuestions(session, ["reject_once"]);
    })();
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["reject-once"]);
  });

  test("a write at full without a deny passes without a question", async () => {
    const env = await setup("edit-permission", { vars: { FAKE_GROK_PATH: "/w/notes.txt" } });
    const questions = await answerQuestions(
      await env.adapter.start(request(env, { level: "full" })),
      ["reject_once"],
    );
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["allow-once"]);
  });

  test("read-only network tools are allowed at full without a person", async () => {
    for (const tool of ["x_search", "x_keyword_search", "web_search", "web_fetch"]) {
      const env = await setup("x-read", { vars: { FAKE_GROK_X_TOOL: tool } });
      const questions = await answerQuestions(
        await env.adapter.start(request(env, { level: "full" })),
        ["reject_once"],
      );
      expect(questions).toEqual([]);
      expect(env.decisions()).toEqual(["allow-once"]);
    }
  });

  test("a bot's server named X is judged as an MCP server", async () => {
    const env = await setup("mcp-permission", {
      vars: { FAKE_GROK_MCP_SERVER: "X", FAKE_GROK_MCP_TOOL: "search_posts_all" },
    });
    const session = await env.adapter.start(request(env, { allowMcp: [] }));
    const questions = await answerQuestions(session, ["reject_once"]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("mcp X.search_posts_all");
    expect(env.decisions()).toEqual(["reject-once"]);
  });

  test("an MCP permission the profile asks about is approved once by a person", async () => {
    const env = await setup("mcp-permission");
    const session = await env.adapter.start(request(env, { allowMcp: [] }));
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("mcp notes.echo");
    expect(env.decisions()).toEqual(["allow-once"]);
  });

  test("a background permission the profile asks about is refused without a question", async () => {
    const env = await setup("mcp-permission");
    const session = await env.adapter.start(
      request(env, { allowMcp: [], background: true }),
    );
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["reject-once"]);
  });

  test("operad's own MCP tools run without a question", async () => {
    const env = await setup("mcp-permission", { vars: { FAKE_GROK_MCP_SERVER: "operad" } });
    const questions = await answerQuestions(
      await env.adapter.start(request(env, { allowMcp: [] })),
      ["reject_once"],
    );
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["allow-once"]);
  });

  test("an unknown tool is refused, not allowed", async () => {
    const env = await setup("unknown-tool");
    const session = await env.adapter.start(request(env, { level: "full" }));
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["reject-once"]);
  });

  test("a level below full or a read-only directory is refused before grok starts", async () => {
    const levelEnv = await setup("done");
    const level = await runSession(await levelEnv.adapter.start(request(levelEnv, { level: "edits" })));
    expect(level.end.reason).toBe("failed");
    expect(level.end.message).toContain("full access level");
    expect(levelEnv.sent()).toEqual([]);

    const readOnlyEnv = await setup("done");
    const readOnly = await runSession(
      await readOnlyEnv.adapter.start(request(readOnlyEnv, { readOnly: true })),
    );
    expect(readOnly.end.reason).toBe("failed");
    expect(readOnly.end.message).toContain("read-only");
    expect(readOnlyEnv.sent()).toEqual([]);
  });

  test("a lower live level at start is refused before grok starts", async () => {
    for (const level of ["ask", "plan"] as const) {
      const env = await setup("done");
      const directory = join(env.root, "chat");
      mkdirSync(directory, { recursive: true });
      const levelFile = join(directory, "access.json");
      writeFileSync(levelFile, JSON.stringify({ access: { denyPaths: [directory] }, level }));
      const { end } = await runSession(
        await env.adapter.start({
          cwd: env.root,
          prompt: "hello",
          access: { level: "full", levelFile, denyPaths: [directory] },
        }),
      );
      expect(end.reason).toBe("failed");
      expect(end.message).toContain("full access level");
      expect(env.sent()).toEqual([]);
    }
  });

  test("a run stops as failed when the live level is lowered below full", async () => {
    const env = await setup("gated");
    const directory = join(env.root, "chat");
    mkdirSync(directory, { recursive: true });
    const levelFile = join(directory, "access.json");
    const base = { denyPaths: [directory] };
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
    const session = await env.adapter.start({
      cwd: env.root,
      prompt: "hello",
      access: { level: "full", levelFile, denyPaths: [directory] },
    });
    const running = runSession(session);
    await waitForFile(env.marker);
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
    const { end } = await running;
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("lowered to ask");
    expect(env.methods()).not.toContain("session/cancel");
  });

  test("a lowered live level is found by the timer when the directory watch misses it", async () => {
    const clock = manualClock();
    const env = await setup("gated", { clock, watchLevel: () => () => undefined });
    const directory = join(env.root, "chat");
    mkdirSync(directory, { recursive: true });
    const levelFile = join(directory, "access.json");
    const base = { denyPaths: [directory] };
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
    const session = await env.adapter.start({
      cwd: env.root,
      prompt: "hello",
      access: { level: "full", levelFile, denyPaths: [directory] },
    });
    const running = runSession(session);
    await waitForFile(env.marker);
    // The file checked by the timer finds nothing while the level is full.
    await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms === 500));
    clock.fireTimeoutsOf(500);
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
    await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms === 500));
    clock.fireTimeoutsOf(500);
    const { end } = await running;
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("lowered to ask");
  });

  test("named MCP servers are sent in session/new", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start({
        ...request(env, { level: "full" }),
        mcpServers: { notes: { command: "/bin/guard", args: ["--bot", "default"] } },
      }),
    );
    expect(end.reason).toBe("done");
    const servers = env.paramsOf("session/new")[0]?.["mcpServers"] as Record<string, unknown>[];
    expect(servers).toEqual([
      { name: "notes", command: "/bin/guard", args: ["--bot", "default"] },
    ]);
  });

  test("a server named operad is refused in map and list form", async () => {
    for (const mcpServers of [
      { operad: { command: "/bin/operad", args: [] } },
      [{ name: "operad", command: "/bin/operad", args: [] }],
    ]) {
      const env = await setup("done");
      const { end } = await runSession(
        await env.adapter.start({ ...request(env, { level: "full" }), mcpServers }),
      );
      expect(end.reason).toBe("failed");
      expect(end.message).toContain("operad");
      expect(env.sent()).toEqual([]);
    }
  });

  test("cancel sends session/cancel and ends cancelled", async () => {
    const env = await setup("cancel");
    const session = await env.adapter.start(request(env, { level: "full" }));
    const running = runSession(session);
    const pid = await waitForPid(env.marker);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(env.methods()).toContain("session/cancel");
    await waitForGone(pid);
  });

  test("a config grok refuses ends failed naming the setting", async () => {
    const env = await setup("done", { vars: { FAKE_GROK_CONFIG_ERROR: "unknown config option: reasoning_effort" } });
    const adapter = new GrokAdapter({ command: [process.execPath, FAKE], effort: "xhigh" });
    const { end } = await runSession(await adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("reasoning_effort");
  });

  test("a signed-out session error names grok's sign-in command", async () => {
    const env = await setup("signed-out");
    const { end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("Authentication required");
    expect(end.signInCommand).toBe("grok login");
    expect(end.retryable).toBeUndefined();
  });

  test("a passing network error is retryable", async () => {
    const env = await setup("network-error");
    const { end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("ECONNRESET");
    expect(end.retryable).toBe(true);
  });

  test("resume loads the session and rejects a different session id", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.resume({ ...request(env, { level: "full" }), sessionId: "session-7" }),
    );
    expect(end.reason).toBe("done");
    expect(env.methods()).toContain("session/load");
    expect(env.methods()).not.toContain("session/new");
    expect(env.paramsOf("session/load")[0]?.["sessionId"]).toBe("session-7");

    const other = await setup("done", { vars: { FAKE_GROK_LOAD_SESSION: "fresh-session" } });
    const failed = await runSession(
      await other.adapter.resume({ ...request(other, { level: "full" }), sessionId: "session-7" }),
    );
    expect(failed.end.reason).toBe("failed");
    expect(failed.end.message).toBe("grok did not continue the session session-7; it answered with fresh-session");
    expect(failed.end.sessionId).toBe("session-7");
    expect(other.methods()).not.toContain("session/set_config_option");
    expect(other.methods()).not.toContain("session/prompt");
  });

  for (const mode of ["no-stop-reason", "bad-stop-reason"]) {
    test(`a prompt answer of the kind ${mode} fails the run and keeps the text`, async () => {
      const env = await setup(mode);
      const { events, end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
      expect(events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("")).toBe("grok says hello");
      expect(end.reason).toBe("failed");
      expect(end.message).toBe("grok failed while answering: the agent ended the turn without a stop reason");
    });
  }

  test("a grok that is not on PATH fails with a clear reason", async () => {
    const root = await tempRoot();
    const adapter = new GrokAdapter({ command: [join(root, "no-grok")] });
    const session = await adapter.start({ cwd: root, prompt: "hello", access: { level: "full" } });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toMatch(/not found on PATH/);
  });
});

test("the grok adapter clean-up ends a fake server left by a failed test", async () => {
  const root = await tempRoot();
  roots.push(root);
  const marker = join(root, "started");
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => undefined, 1000);`,
    ],
    {
      env: { ...process.env, OPERAD_TEST_ROOT: root },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  const pid = checkedPid(child.pid, "the fake server pid");
  try {
    await waitForFile(marker);
    await cleanRoots();
    await waitForGone(pid);
    expect(alive(pid)).toBe(false);
  } finally {
    if (alive(pid)) {
      process.kill(pid, "SIGKILL");
      await child.exited;
    }
  }
});

describe("a message sent to grok mid-run", () => {
  test("is not taken", async () => {
    const env = await setup("done");
    const session = await env.adapter.start(request(env, {}));
    // Said at once, not only when the run ends.
    const soon = new Promise<string>((resolve) => setImmediate(() => resolve("no answer")));
    expect(await Promise.race([session.sendMessage("do not commit yet"), soon])).toBe(false);
    await session.stop();
  });
});
