import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGY_TOOL_TABLE, AgyAdapter } from "../../../src/agents/agy/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import {
  cleanupTempRoots,
  checkedPid,
  alive,
  endEnvCarriers,
  manualClock,
  runSession,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-agy-acp-server.ts", import.meta.url));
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
  readonly adapter: AgyAdapter;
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
    readonly readOnlyTools?: readonly string[];
    readonly cancelGraceMs?: number;
    readonly clock?: ReturnType<typeof manualClock>;
  } = {},
): Promise<TestEnv> {
  const root = await tempRoot();
  roots.push(root);
  setEnv("OPERAD_TEST_ROOT", root);
  const record = join(root, "record.jsonl");
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv("FAKE_AGY_MODE", mode);
  setEnv("FAKE_AGY_RECORD", record);
  setEnv("FAKE_AGY_MARKER", marker);
  setEnv("FAKE_AGY_RELEASE", release);
  for (const [name, value] of Object.entries(options.vars ?? {})) setEnv(name, value);
  const adapter = new AgyAdapter({
    command: [process.execPath, FAKE],
    geminiDir: join(root, "gemini-home"),
    ...(options.model === undefined ? {} : { model: options.model }),
    ...(options.effort === undefined ? {} : { effort: options.effort }),
    ...(options.readOnlyTools === undefined ? {} : { readOnlyTools: options.readOnlyTools }),
    ...(options.cancelGraceMs === undefined ? {} : { cancelGraceMs: options.cancelGraceMs }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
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
  return promptTextsOf(env)[0] ?? "";
}

function promptTextsOf(env: TestEnv): string[] {
  return env.paramsOf("session/prompt").map((params) => {
    const prompt = params["prompt"];
    if (!Array.isArray(prompt)) return "";
    return prompt
      .map((block) => {
        if (typeof block !== "object" || block === null) return "";
        const text = Reflect.get(block, "text");
        return typeof text === "string" ? text : "";
      })
      .join("");
  });
}

async function answerQuestions(
  session: Awaited<ReturnType<AgyAdapter["start"]>>,
  choices: readonly string[],
): Promise<AgentQuestion[]> {
  const questions: AgentQuestion[] = [];
  await runSession(session, async (event) => {
    if (event.type !== "question") return;
    questions.push(event.question);
    expect(await session.answerQuestion(event.question.id, { choices: [...choices] })).toBe(true);
  });
  return questions;
}

describe("the agy adapter", () => {
  test("a request's effort wins over the adapter's own", async () => {
    const env = await setup("done", { effort: "low" });
    await runSession(await env.adapter.start({ ...request(env, { level: "full" }), effort: "xhigh" }));
    expect(env.paramsOf("session/set_config_option")).toEqual([
      { sessionId: "fake-agy-session", configId: "thought_level", value: "xhigh" },
    ]);
  });

  test("starts agy acp with the temporary Gemini dir, sets model and thought level and reads the answer", async () => {
    const env = await setup("done", { model: "claude-sonnet-5-5", effort: "low" });
    const { events, end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end).toMatchObject({
      reason: "done",
      sessionId: "fake-agy-session",
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 0,
        costMicros: null,
        contextUsed: 18,
        contextWindow: 1_048_576,
      },
    });
    const start = env.sent().find((line) => line["type"] === "start");
    const argv = start?.["argv"] as string[];
    expect(argv.slice(0, 2)).toEqual(["acp", "--disable-telemetry"]);
    expect(argv).toContain("--gemini-dir");
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(env.paramsOf("session/set_config_option")).toEqual([
      { sessionId: "fake-agy-session", configId: "model", value: "claude-sonnet-5-5" },
      { sessionId: "fake-agy-session", configId: "thought_level", value: "low" },
    ]);
    expect(promptTextOf(env)).toBe("hello");
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("agy says hello");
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

  test("agy's words arrive from agent_message_chunk updates that carry a message id", async () => {
    const env = await setup("chunks");
    const { events, end } = await runSession(
      await env.adapter.start(request(env, { readOnly: true })),
    );
    expect(end.reason).toBe("done");
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("The file holds hi.\n\n```findings\n[]\n```");
  });

  test("a silent turn gets one follow-up prompt in the same session and the second turn's text is the reply", async () => {
    const env = await setup("silent-then-text", { vars: { FAKE_AGY_TEXT: "the second answer" } });
    const { events, end } = await runSession(
      await env.adapter.start(request(env, { readOnly: true })),
    );
    expect(end).toMatchObject({
      reason: "done",
      sessionId: "fake-agy-session",
      usage: {
        inputTokens: 22,
        outputTokens: 14,
        cacheReadTokens: 6,
        cacheWriteTokens: 0,
        costMicros: null,
      },
    });
    const prompts = env.paramsOf("session/prompt");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.["sessionId"]).toBe("fake-agy-session");
    expect(promptTextsOf(env)).toEqual([
      "hello",
      "Your last turn gave no answer. Write your final answer now, without running any more tools.",
    ]);
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("the second answer");
  });

  test("two silent turns fail with one line saying the agent ended without an answer", async () => {
    const env = await setup("silent");
    const { events, end } = await runSession(
      await env.adapter.start(request(env, { readOnly: true })),
    );
    expect(end.reason).toBe("failed");
    expect(end.message).toBe("the agent ended without an answer");
    expect(end.retryable).toBeUndefined();
    expect(env.paramsOf("session/prompt")).toHaveLength(2);
    expect(events.some((event) => event.type === "text")).toBe(false);
  });

  test("a turn that ends with text sends no follow-up", async () => {
    const env = await setup("done");
    const { end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("done");
    expect(env.paramsOf("session/prompt")).toHaveLength(1);
  });

  test("a task's model reaches agy's session config", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start({ ...request(env, { level: "full" }), model: "task-model" }),
    );
    expect(end.reason).toBe("done");
    expect(env.paramsOf("session/set_config_option")).toContainEqual({
      sessionId: "fake-agy-session",
      configId: "model",
      value: "task-model",
    });
  });

  test("the run's temporary settings carry the profile's path denies and asks", async () => {
    const env = await setup("done");
    await runSession(
      await env.adapter.start(
        request(env, { denyPaths: ["/w/secret.txt"], askPaths: ["/w/.zshrc"] }),
      ),
    );
    const start = env.sent().find((line) => line["type"] === "start");
    const permissions = start?.["permissions"] as { deny?: string[]; ask?: string[] };
    expect(permissions.deny).toContain("read_file(/w/secret.txt)");
    expect(permissions.deny).toContain("write_file(/w/secret.txt)");
    expect(permissions.ask).toContain("write_file(/w/.zshrc)");
  });

  test("a read path through a deny keeps the write deny but not the read deny", async () => {
    const env = await setup("done");
    const readable = join(env.root, "skills");
    await runSession(
      await env.adapter.start(request(env, { denyPaths: [readable], readPaths: [readable] })),
    );
    const start = env.sent().find((line) => line["type"] === "start");
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).not.toContain(`read_file(${readable})`);
    expect(permissions.deny).toContain(`write_file(${readable})`);
  });

  test("a level below full is refused before agy starts, and so is continuing a read-only session", async () => {
    const levelEnv = await setup("done");
    const level = await runSession(await levelEnv.adapter.start(request(levelEnv, { level: "edits" })));
    expect(level.end.reason).toBe("failed");
    expect(level.end.message).toContain("full access level");
    expect(levelEnv.sent()).toEqual([]);

    const resumeEnv = await setup("done");
    const resumed = await runSession(
      await resumeEnv.adapter.resume({ ...request(resumeEnv, { readOnly: true }), sessionId: "session-7" }),
    );
    expect(resumed.end.reason).toBe("failed");
    expect(resumed.end.message).toContain("readOnly");
    expect(resumeEnv.sent()).toEqual([]);
  });

  test("the plan level without readOnly is the read-only run: its own agent and every write denied", async () => {
    const env = await setup("done");
    const { end } = await runSession(await env.adapter.start(request(env, { level: "plan" })));
    expect(end.reason).toBe("done");
    const start = env.sent().find((line) => line["type"] === "start");
    expect(String(start?.["agent"])).toMatch(/^operad-read-only-[0-9a-f]{16}$/);
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).toContain("write_file(/)");
  });

  test("a read-only run starts its own agent, whose tools all read or ask, and denies every write", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start(request(env, { readOnly: true, level: "edits" })),
    );
    expect(end.reason).toBe("done");
    const start = env.sent().find((line) => line["type"] === "start");
    const agent = String(start?.["agent"]);
    expect(agent).toMatch(/^operad-read-only-[0-9a-f]{16}$/);
    const argv = start?.["argv"] as string[];
    expect(argv.slice(argv.indexOf("--agent"), argv.indexOf("--agent") + 2)).toEqual(["--agent", agent]);
    const file = String(start?.["agentFile"]);
    expect(file).toContain("tools: [read_file, run_command, search_web]\n");
    expect(file).toContain("inheritCustomizations: false\n");
    expect(file).toContain(`description: ${JSON.stringify(AGY_TOOL_TABLE.readOnlyAgent.description)}\n`);
    expect(file).toContain(`\n${AGY_TOOL_TABLE.readOnlyAgent.instructions}\n`);
    expect(file).toContain(`/operad-read-only/${agent}-marker"]`);
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).toContain("write_file(/)");
    expect(permissions.deny).toContain("edit_file(/)");
    expect(promptTextOf(env)).toContain("hello");
  });

  test("a person's read-only list naming a tool agy runs without asking fails before agy starts", async () => {
    const env = await setup("done", { readOnlyTools: ["read_file", "swarm"] });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("failed");
    expect(end.message).toBe(
      "agents.agy.readOnlyTools names swarm, which agy runs without asking, so a read-only run cannot have it",
    );
    expect(env.sent()).toEqual([]);
  });

  test("a person's narrower read-only list is the agent's tool list", async () => {
    const env = await setup("done", { readOnlyTools: ["read_file"] });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("done");
    const file = String(env.sent().find((line) => line["type"] === "start")?.["agentFile"]);
    expect(file).toContain("tools: [read_file]\n");
    expect(file).toContain("inheritCustomizations: false\n");
  });

  test("a full run ignores the person's read-only list", async () => {
    const env = await setup("done", { readOnlyTools: ["swarm"] });
    const { end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("done");
  });

  test("a read-only run's agent is named anew each time", async () => {
    const first = await setup("done");
    await runSession(await first.adapter.start(request(first, { readOnly: true })));
    const second = await setup("done");
    await runSession(await second.adapter.start(request(second, { readOnly: true })));
    const agentOf = (env: TestEnv): unknown => env.sent().find((line) => line["type"] === "start")?.["agent"];
    expect(agentOf(first)).not.toEqual(agentOf(second));
  });

  test("a full run starts agy's default agent and adds no write deny", async () => {
    const env = await setup("done");
    await runSession(await env.adapter.start(request(env, { level: "full" })));
    const start = env.sent().find((line) => line["type"] === "start");
    expect(start?.["agent"]).toBeNull();
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).not.toContain("write_file(/)");
  });

  test("a read-only run whose agent agy did not start is refused before the prompt", async () => {
    const env = await setup("done", { vars: { FAKE_AGY_AGENT: "fallback" } });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("marker");
    expect(env.methods()).not.toContain("session/prompt");
  });

  test("a read-only run takes the command list sent before the session's answer", async () => {
    const env = await setup("done", { vars: { FAKE_AGY_AGENT: "early" } });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("done");
    expect(env.methods()).toContain("session/prompt");
  });

  test("a read-only run keeps its own agent files out of the user's Gemini directory", async () => {
    const env = await setup("done");
    const home = join(env.root, "gemini-home");
    mkdirSync(join(home, "config", "agents"), { recursive: true });
    writeFileSync(join(home, "config", "agents", "mine.md"), "mine");
    writeFileSync(join(home, "config", "config.json"), "{}");
    await runSession(await env.adapter.start(request(env, { readOnly: true })));
    const start = env.sent().find((line) => line["type"] === "start");
    const dir = String(start?.["geminiDir"]);
    expect(start?.["configAgents"]).toEqual(["mine.md", `${String(start?.["agent"])}.md`]);
    expect(readdirSync(join(home, "config", "agents"))).toEqual(["mine.md"]);
    expect(readdirSync(home).sort()).toEqual(["config"]);
    expect(existsSync(dir)).toBe(false);
  });

  test("a denied command is refused and a logged denial continues the turn", async () => {
    const env = await setup("permission");
    const { end } = await runSession(
      await env.adapter.start(request(env, { denyCommands: ["make test"] })),
    );
    expect(end.reason).toBe("done");
    expect(env.decisions()).toEqual(["deny"]);
  });

  test("a call the profile asks about is approved once by a person", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(request(env, { askCommands: ["make test"] }));
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toBe("Run this command? make test");
    expect(env.decisions()).toEqual(["allow"]);
  });

  test("a call the profile allows runs without asking a person", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(request(env, { askCommands: [] }));
    const questions = await answerQuestions(session, ["reject_once"]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["allow"]);
  });

  test("path keys and tool names are mapped so path denies refuse them", async () => {
    const env = await setup("path-permission", {
      vars: { FAKE_AGY_TOOL: "list_directory", FAKE_AGY_PATH_KEY: "DirectoryPath", FAKE_AGY_COMMAND: "/w/secret" },
    });
    await runSession(await env.adapter.start(request(env, { denyPaths: ["/w/secret"] })));
    expect(env.decisions()).toEqual(["deny"]);

    for (const tool of ["view_file", "write_to_file", "find_by_name", "read_url_content", "search_web"]) {
      const other = await setup("path-permission", {
        vars: { FAKE_AGY_TOOL: tool, FAKE_AGY_COMMAND: "/w/notes.txt" },
      });
      await runSession(await other.adapter.start(request(other, { denyPaths: ["/w/secret"] })));
      expect(other.decisions()).toEqual(["allow"]);
    }
  });

  test("an edit permission is judged by its path", async () => {
    const env = await setup("edit-permission", { vars: { FAKE_AGY_COMMAND: "/w/notes.txt" } });
    await runSession(await env.adapter.start(request(env, { denyPaths: ["/w/notes.txt"] })));
    expect(env.decisions()).toEqual(["deny"]);
  });

  test("an MCP permission is judged by server and tool, and operad's own server is allowed", async () => {
    const env = await setup("mcp-permission");
    const session = await env.adapter.start(request(env, { allowMcp: [] }));
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.prompt).toContain("mcp notes.echo");
    expect(env.decisions()).toEqual(["allow"]);

    const own = await setup("mcp-permission", { vars: { FAKE_AGY_MCP_SERVER: "operad" } });
    const ownQuestions = await answerQuestions(
      await own.adapter.start(request(own, { allowMcp: [] })),
      ["reject_once"],
    );
    expect(ownQuestions).toEqual([]);
    expect(own.decisions()).toEqual(["allow"]);
  });

  test("a background permission the profile asks about is refused without a question", async () => {
    const env = await setup("mcp-permission");
    const session = await env.adapter.start(
      request(env, { allowMcp: [], background: true }),
    );
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["deny"]);
  });

  test("an unknown tool is refused, not allowed", async () => {
    const env = await setup("unknown-tool");
    const session = await env.adapter.start(request(env, { level: "full" }));
    const questions = await answerQuestions(session, ["allow_once"]);
    expect(questions).toEqual([]);
    expect(env.decisions()).toEqual(["deny"]);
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

  test("stopping during a silent turn that ends end_turn sends no follow-up", async () => {
    const clock = manualClock();
    const env = await setup("silent-cancel-end-turn", { cancelGraceMs: 100, clock });
    const session = await env.adapter.start(request(env, { level: "full" }));
    const running = runSession(session);
    await waitForFile(env.marker);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(env.paramsOf("session/prompt")).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });

  test("a config agy refuses ends failed naming the setting", async () => {
    const env = await setup("done", {
      vars: { FAKE_AGY_CONFIG_ERROR: "Thinking level xhigh is not offered" },
    });
    const adapter = new AgyAdapter({
      command: [process.execPath, FAKE],
      geminiDir: join(env.root, "gemini-home"),
      effort: "xhigh",
    });
    const { end } = await runSession(await adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("thought_level");
  });

  test("a signed-out session error is failed with agy's sign-in command", async () => {
    const env = await setup("signed-out");
    const { end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("Authentication required");
    expect(end.signInCommand).toBe("agy login");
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

    const other = await setup("done", { vars: { FAKE_AGY_LOAD_SESSION: "fresh-session" } });
    const failed = await runSession(
      await other.adapter.resume({ ...request(other, { level: "full" }), sessionId: "session-7" }),
    );
    expect(failed.end.reason).toBe("failed");
    expect(failed.end.message).toContain("session-7");
  });

  test("an agy that is not on PATH fails with a clear reason", async () => {
    const root = await tempRoot();
    const adapter = new AgyAdapter({
      command: [join(root, "no-agy")],
      geminiDir: join(root, "gemini-home"),
    });
    const session = await adapter.start({ cwd: root, prompt: "hello", access: { level: "full" } });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toMatch(/not found on PATH/);
  });
});

test("the agy adapter clean-up ends a fake server left by a failed test", async () => {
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

describe("a message sent to agy mid-run", () => {
  test("is not taken", async () => {
    const env = await setup("done");
    const session = await env.adapter.start(request(env, {}));
    // Said at once, not only when the run ends.
    const soon = new Promise<string>((resolve) => setImmediate(() => resolve("no answer")));
    expect(await Promise.race([session.sendMessage("do not commit yet"), soon])).toBe(false);
    await session.stop();
  });
});
