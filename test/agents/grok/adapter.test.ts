import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GrokAdapter, type GrokAdapterOptions } from "../../../src/agents/grok/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import { cleanStandInRoots, standIn } from "../stand-in-root.ts";
import { SKILL_BODY, skillFolderIn } from "../skill-folder.ts";
import { cleanupTempRoots, runSession } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(cleanStandInRoots);

const FAKE = fileURLToPath(new URL("./fake-grok-acp-server.ts", import.meta.url));

async function setup(mode: string, vars: Readonly<Record<string, string>> = {}, options: Partial<GrokAdapterOptions> = {}) {
  const env = await standIn("FAKE_GROK", mode, vars);
  return { ...env, adapter: new GrokAdapter({ command: [process.execPath, FAKE], ...options }) };
}

type TestEnv = Awaited<ReturnType<typeof setup>>;

function request(env: TestEnv, access: AccessProfile) {
  return { cwd: env.root, prompt: "hello", access };
}

function promptTextOf(env: TestEnv): string {
  const blocks = env.paramsOf("session/prompt")[0]?.["prompt"] as { text?: string }[];
  return blocks.map((block) => block.text ?? "").join("");
}

describe("the grok adapter", () => {
  test("runs grok with the full-access flags and reads the prompt answer", async () => {
    const env = await setup("done", {}, { model: "grok-4.6", effort: "low" });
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
    const start = env.started();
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

  test.each<{
    title: string;
    mode: string;
    vars?: Readonly<Record<string, string>>;
    access: AccessProfile;
    answer?: string;
    asked?: readonly string[];
    decision: string;
    ends?: string;
  }>([
    { title: "a denied command is refused and ends failed naming the call", mode: "command-permission", access: { denyCommands: ["make test"] }, decision: "reject-once", ends: "run_terminal_command" },
    { title: "a write under a denied path is refused", mode: "write-permission", vars: { FAKE_GROK_PATH: "/w/secret.txt" }, access: { denyPaths: ["/w/secret.txt"] }, decision: "reject-once", ends: "refused" },
    { title: "an edit tool is judged by the profile, never as a network tool", mode: "edit-permission", vars: { FAKE_GROK_PATH: "/w/notes.txt" }, access: { level: "full", denyPaths: ["/w/notes.txt"] }, decision: "reject-once" },
    { title: "a write at full without a deny passes without a question", mode: "edit-permission", vars: { FAKE_GROK_PATH: "/w/notes.txt" }, access: { level: "full" }, decision: "allow-once" },
    { title: "the read-only network tool x_search is allowed at full without a person", mode: "x-read", vars: { FAKE_GROK_X_TOOL: "x_search" }, access: { level: "full" }, decision: "allow-once" },
    { title: "the read-only network tool x_keyword_search is allowed at full without a person", mode: "x-read", vars: { FAKE_GROK_X_TOOL: "x_keyword_search" }, access: { level: "full" }, decision: "allow-once" },
    { title: "the read-only network tool web_search is allowed at full without a person", mode: "x-read", vars: { FAKE_GROK_X_TOOL: "web_search" }, access: { level: "full" }, decision: "allow-once" },
    { title: "the read-only network tool web_fetch is allowed at full without a person", mode: "x-read", vars: { FAKE_GROK_X_TOOL: "web_fetch" }, access: { level: "full" }, decision: "allow-once" },
    { title: "a bot's server named X is judged as an MCP server", mode: "mcp-permission", vars: { FAKE_GROK_MCP_SERVER: "X", FAKE_GROK_MCP_TOOL: "search_posts_all" }, access: { allowMcp: [] }, answer: "reject_once", asked: ["Run this command? mcp X.search_posts_all"], decision: "reject-once" },
    { title: "an MCP permission the profile asks about is approved once by a person", mode: "mcp-permission", access: { allowMcp: [] }, asked: ["Run this command? mcp notes.echo"], decision: "allow-once" },
    { title: "a background permission the profile asks about is refused without a question", mode: "mcp-permission", access: { allowMcp: [], background: true }, decision: "reject-once" },
    { title: "operad's own MCP tools run without a question", mode: "mcp-permission", vars: { FAKE_GROK_MCP_SERVER: "operad" }, access: { allowMcp: [] }, answer: "reject_once", decision: "allow-once" },
    { title: "an unknown tool is refused, not allowed", mode: "unknown-tool", access: { level: "full" }, decision: "reject-once" },
  ])("$title", async ({ mode, vars, access, answer = "allow_once", asked = [], decision, ends }) => {
    const env = await setup(mode, vars);
    const session = await env.adapter.start(request(env, access));
    const questions: AgentQuestion[] = [];
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      questions.push(event.question);
      expect(await session.answerQuestion(event.question.id, { choices: [answer] })).toBe(true);
    });
    expect(questions.map((question) => question.prompt)).toEqual([...asked]);
    expect(env.decisions()).toEqual([decision]);
    if (ends === undefined) return;
    expect(end.reason).toBe(ends === "done" ? "done" : "failed");
    if (ends !== "done") expect(end.message).toContain(ends);
  });

  test("a new session is told the list of its skills with no body, and one that goes on is not", async () => {
    const env = await setup("done");
    const skill = skillFolderIn(env.root, "pdf", "Reads PDF files");
    const given = { ...request(env, { level: "full" }), skills: [skill] };
    await runSession(await env.adapter.start(given));
    await runSession(await env.adapter.resume({ ...given, sessionId: "fake-grok-session" }));
    const [first, later] = env.paramsOf("session/prompt").map((params) => (params["prompt"] as { text: string }[])[0]?.text);
    expect(first).toContain(`- pdf: Reads PDF files (${join(skill, "SKILL.md")})`);
    expect(first).toEndWith("\n\nhello");
    expect(first).not.toContain(SKILL_BODY);
    expect(later).toBe("hello");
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
    const start = env.started();
    const argv = start?.["argv"] as string[];
    const rules = argv.flatMap((word, at) => (argv[at - 1] === "--deny" ? [word] : []));
    expect(rules).toContain("Read(/w/secret.txt)");
    expect(rules).toContain("Read(/w/secret.txt/**)");
    expect(rules).toContain("Edit(/w/secret.txt)");
    expect(rules).toContain("Bash(cat *)");
    expect(rules).toContain("Bash(make *test*)");
    expect(rules).toContain("Read(**/.git/config)");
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

});

