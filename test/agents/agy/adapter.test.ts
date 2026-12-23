import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AGY_TOOL_TABLE, AgyAdapter, type AgyAdapterOptions } from "../../../src/agents/agy/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import { cleanStandInRoots, standIn } from "../stand-in-root.ts";
import { SKILL_BODY, skillFolderIn } from "../skill-folder.ts";
import { cleanupTempRoots, manualClock, runSession, waitForFile } from "../support.ts";

afterAll(cleanupTempRoots);
afterEach(cleanStandInRoots);

const FAKE = fileURLToPath(new URL("./fake-agy-acp-server.ts", import.meta.url));

async function setup(mode: string, vars: Readonly<Record<string, string>> = {}, options: Partial<AgyAdapterOptions> = {}) {
  const env = await standIn("FAKE_AGY", mode, vars);
  return { ...env, adapter: new AgyAdapter({ command: [process.execPath, FAKE], geminiDir: join(env.root, "gemini-home"), ...options }) };
}

type TestEnv = Awaited<ReturnType<typeof setup>>;

function request(env: TestEnv, access: AccessProfile) {
  return { cwd: env.root, prompt: "hello", access };
}

function promptTextsOf(env: TestEnv): string[] {
  return env.paramsOf("session/prompt").map((params) =>
    (params["prompt"] as { text?: string }[]).map((block) => block.text ?? "").join(""),
  );
}

describe("the agy adapter", () => {
  test("starts agy acp with the temporary Gemini dir, sets model and thought level and reads the answer", async () => {
    const env = await setup("done", {}, { model: "claude-sonnet-5-5", effort: "low" });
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
    const start = env.started();
    const argv = start?.["argv"] as string[];
    expect(argv.slice(0, 2)).toEqual(["acp", "--disable-telemetry"]);
    expect(argv).toContain("--gemini-dir");
    expect(argv).not.toContain("--dangerously-skip-permissions");
    expect(env.paramsOf("session/set_config_option")).toEqual([
      { sessionId: "fake-agy-session", configId: "model", value: "claude-sonnet-5-5" },
      { sessionId: "fake-agy-session", configId: "thought_level", value: "low" },
    ]);
    expect(promptTextsOf(env)[0]).toBe("hello");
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

  test("a new session is told the list of its skills with no body, and one that goes on is not", async () => {
    const env = await setup("done");
    const skill = skillFolderIn(env.root, "pdf", "Reads PDF files");
    const given = { ...request(env, { level: "full" }), skills: [skill] };
    await runSession(await env.adapter.start(given));
    await runSession(await env.adapter.resume({ ...given, sessionId: "fake-agy-session" }));
    const [first, later] = promptTextsOf(env);
    expect(first).toContain(`- pdf: Reads PDF files (${join(skill, "SKILL.md")})`);
    expect(first).toEndWith("\n\nhello");
    expect(first).not.toContain(SKILL_BODY);
    expect(later).toBe("hello");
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
    const env = await setup("silent-then-text", { FAKE_AGY_TEXT: "the second answer" });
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

  test("the run's temporary settings carry the profile's path denies and asks", async () => {
    const env = await setup("done");
    await runSession(
      await env.adapter.start(
        request(env, { denyPaths: ["/w/secret.txt"], askPaths: ["/w/.zshrc"] }),
      ),
    );
    const start = env.started();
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
    const start = env.started();
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).not.toContain(`read_file(${readable})`);
    expect(permissions.deny).toContain(`write_file(${readable})`);
  });

  test("the plan level without readOnly is the read-only run: its own agent and every write denied", async () => {
    const env = await setup("done");
    const { end } = await runSession(await env.adapter.start(request(env, { level: "plan" })));
    expect(end.reason).toBe("done");
    const start = env.started();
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
    const start = env.started();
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
    expect(promptTextsOf(env)[0]).toContain("hello");
  });

  test("a person's read-only list naming a tool agy runs without asking fails before agy starts", async () => {
    const env = await setup("done", {}, { readOnlyTools: ["read_file", "swarm"] });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("failed");
    expect(end.message).toBe(
      "agents.agy.readOnlyTools names swarm, which agy runs without asking, so a read-only run cannot have it",
    );
    expect(env.sent()).toEqual([]);
  });

  test("a person's narrower read-only list is the agent's tool list", async () => {
    const env = await setup("done", {}, { readOnlyTools: ["read_file"] });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("done");
    const file = String(env.started()?.["agentFile"]);
    expect(file).toContain("tools: [read_file]\n");
    expect(file).toContain("inheritCustomizations: false\n");
  });

  test("a full run ignores the person's read-only list", async () => {
    const env = await setup("done", {}, { readOnlyTools: ["swarm"] });
    const { end } = await runSession(await env.adapter.start(request(env, { level: "full" })));
    expect(end.reason).toBe("done");
  });

  test("a read-only run's agent is named anew each time", async () => {
    const first = await setup("done");
    await runSession(await first.adapter.start(request(first, { readOnly: true })));
    const second = await setup("done");
    await runSession(await second.adapter.start(request(second, { readOnly: true })));
    const agentOf = (env: TestEnv): unknown => env.started()?.["agent"];
    expect(agentOf(first)).not.toEqual(agentOf(second));
  });

  test("a full run starts agy's default agent and adds no write deny", async () => {
    const env = await setup("done");
    await runSession(await env.adapter.start(request(env, { level: "full" })));
    const start = env.started();
    expect(start?.["agent"]).toBeNull();
    const permissions = start?.["permissions"] as { deny?: string[] };
    expect(permissions.deny).not.toContain("write_file(/)");
  });

  test("a read-only run whose agent agy did not start is refused before the prompt", async () => {
    const env = await setup("done", { FAKE_AGY_AGENT: "fallback" });
    const { end } = await runSession(await env.adapter.start(request(env, { readOnly: true })));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("marker");
    expect(env.methods()).not.toContain("session/prompt");
  });

  test("a read-only run takes the command list sent before the session's answer", async () => {
    const env = await setup("done", { FAKE_AGY_AGENT: "early" });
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
    const start = env.started();
    const dir = String(start?.["geminiDir"]);
    expect(start?.["configAgents"]).toEqual(["mine.md", `${String(start?.["agent"])}.md`]);
    expect(readdirSync(join(home, "config", "agents"))).toEqual(["mine.md"]);
    expect(readdirSync(home).sort()).toEqual(["config"]);
    expect(existsSync(dir)).toBe(false);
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
    { title: "a denied command is refused and a logged denial continues the turn", mode: "permission", access: { denyCommands: ["make test"] }, decision: "deny", ends: "done" },
    { title: "a call the profile asks about is approved once by a person", mode: "permission", access: { askCommands: ["make test"] }, asked: ["Run this command? make test"], decision: "allow" },
    { title: "a call the profile allows runs without asking a person", mode: "permission", access: { askCommands: [] }, answer: "reject_once", decision: "allow" },
    { title: "a path key and tool name are mapped so a path deny refuses them", mode: "path-permission", vars: { FAKE_AGY_TOOL: "list_directory", FAKE_AGY_PATH_KEY: "DirectoryPath", FAKE_AGY_COMMAND: "/w/secret" }, access: { denyPaths: ["/w/secret"] }, decision: "deny" },
    { title: "a path deny of another path lets view_file run", mode: "path-permission", vars: { FAKE_AGY_TOOL: "view_file", FAKE_AGY_COMMAND: "/w/notes.txt" }, access: { denyPaths: ["/w/secret"] }, decision: "allow" },
    { title: "a path deny of another path lets write_to_file run", mode: "path-permission", vars: { FAKE_AGY_TOOL: "write_to_file", FAKE_AGY_COMMAND: "/w/notes.txt" }, access: { denyPaths: ["/w/secret"] }, decision: "allow" },
    { title: "a path deny of another path lets find_by_name run", mode: "path-permission", vars: { FAKE_AGY_TOOL: "find_by_name", FAKE_AGY_COMMAND: "/w/notes.txt" }, access: { denyPaths: ["/w/secret"] }, decision: "allow" },
    { title: "a path deny of another path lets read_url_content run", mode: "path-permission", vars: { FAKE_AGY_TOOL: "read_url_content", FAKE_AGY_COMMAND: "/w/notes.txt" }, access: { denyPaths: ["/w/secret"] }, decision: "allow" },
    { title: "a path deny of another path lets search_web run", mode: "path-permission", vars: { FAKE_AGY_TOOL: "search_web", FAKE_AGY_COMMAND: "/w/notes.txt" }, access: { denyPaths: ["/w/secret"] }, decision: "allow" },
    { title: "an edit permission is judged by its path", mode: "edit-permission", vars: { FAKE_AGY_COMMAND: "/w/notes.txt" }, access: { denyPaths: ["/w/notes.txt"] }, decision: "deny" },
    { title: "an MCP permission is judged by server and tool", mode: "mcp-permission", access: { allowMcp: [] }, asked: ["Run this command? mcp notes.echo"], decision: "allow" },
    { title: "operad's own MCP server is allowed", mode: "mcp-permission", vars: { FAKE_AGY_MCP_SERVER: "operad" }, access: { allowMcp: [] }, answer: "reject_once", decision: "allow" },
    { title: "a background permission the profile asks about is refused without a question", mode: "mcp-permission", access: { allowMcp: [], background: true }, decision: "deny" },
    { title: "an unknown tool is refused, not allowed", mode: "unknown-tool", access: { level: "full" }, decision: "deny" },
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

  test("continuing a read-only session is refused before agy starts", async () => {
    const env = await setup("done");
    const request7 = { ...request(env, { readOnly: true }), sessionId: "session-7" };
    const { end } = await runSession(await env.adapter.resume(request7));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("readOnly");
    expect(env.sent()).toEqual([]);
  });

  test("stopping during a silent turn that ends end_turn sends no follow-up", async () => {
    const clock = manualClock();
    const env = await setup("silent-cancel-end-turn", {}, { cancelGraceMs: 100, clock });
    const session = await env.adapter.start(request(env, { level: "full" }));
    const running = runSession(session);
    await waitForFile(env.marker);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(env.paramsOf("session/prompt")).toHaveLength(1);
    expect(clock.pending).toBe(0);
  });

});

