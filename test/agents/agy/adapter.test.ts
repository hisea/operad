import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgyAdapter } from "../../../src/agents/agy/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import {
  cleanupTempRoots,
  runSession,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-agy-acp-server.ts", import.meta.url));
const restores: Array<() => void> = [];
afterEach(() => {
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
  } = {},
): Promise<TestEnv> {
  const root = await tempRoot();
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

  test("a level below full or a read-only directory is refused before agy starts", async () => {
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
    expect(readOnly.end.message).toContain("readOnly");
    expect(readOnlyEnv.sent()).toEqual([]);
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
    await waitForFile(env.marker);
    const pid = await waitForPid(env.marker);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(env.methods()).toContain("session/cancel");
    await waitForGone(pid);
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
