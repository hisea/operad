import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { taskAccess } from "../../../src/tasks/runner.ts";
import { defaultProjectSettings } from "../../../src/tasks/project-settings.ts";
import { CodexAdapter, SANDBOX_MODE, APPROVAL_POLICY } from "../../../src/agents/codex/index.ts";
import type { AgentEvent, AgentQuestion, AccessProfile } from "../../../src/agents/index.ts";
import {
  alive,
  cleanupTempRoots,
  checkedPid,
  endEnvCarriers,
  manualClock,
  runSession,
  tempRoot,
  waitForFile,
  waitForGone,
  waitForPid,
} from "../support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("./fake-codex-app-server.ts", import.meta.url));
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
  readonly adapter: CodexAdapter;
  sent(): Record<string, unknown>[];
  methods(): string[];
  paramsOf(method: string): Record<string, unknown>[];
}

async function setup(
  mode: string,
  options: {
    readonly now?: () => number;
    readonly clock?: ReturnType<typeof manualClock>;
    readonly model?: string;
    readonly effort?: string;
    readonly vars?: Record<string, string>;
    readonly watchLevel?: () => () => void;
  } = {},
): Promise<TestEnv> {
  const root = await tempRoot();
  roots.push(root);
  setEnv("OPERAD_TEST_ROOT", root);
  const record = join(root, "record.jsonl");
  const marker = join(root, "marker");
  const release = join(root, "release");
  setEnv("FAKE_CODEX_MODE", mode);
  setEnv("FAKE_CODEX_RECORD", record);
  setEnv("FAKE_CODEX_MARKER", marker);
  setEnv("FAKE_CODEX_RELEASE", release);
  for (const [name, value] of Object.entries(options.vars ?? {})) setEnv(name, value);
  const adapter = new CodexAdapter({
    command: [process.execPath, FAKE],
    ...(options.now === undefined ? {} : { now: options.now }),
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
  };
}

function permissionOutcome(env: TestEnv): unknown {
  const line = env
    .sent()
    .find((message) => "permissionResponse" in message) as
    | { permissionResponse: { decision?: unknown } }
    | undefined;
  return line?.permissionResponse.decision;
}

function questionResponse(env: TestEnv): unknown {
  return env.sent().find((message) => "questionResponse" in message)?.["questionResponse"];
}

function accessOf(env: TestEnv, access: AccessProfile) {
  return { cwd: env.root, prompt: "hello", access };
}

describe("the codex adapter", () => {
  test("runs a prompt over app-server, streams text and tool events, and ends done with usage", async () => {
    const env = await setup("done", { now: () => 1000, model: "gpt-fake" });
    const session = await env.adapter.start(accessOf(env, {}));
    const { events, end } = await runSession(session);

    expect(end).toMatchObject({
      type: "end",
      reason: "done",
      sessionId: "fake-thread-1",
      usage: {
        inputTokens: 11,
        outputTokens: 7,
        cacheReadTokens: 3,
        cacheWriteTokens: 5,
        costMicros: null,
        contextUsed: 19,
        contextWindow: 200_000,
      },
    });
    expect(env.methods()).toEqual(["initialize", "initialized", "thread/start", "turn/start"]);
    const start = env.paramsOf("thread/start")[0];
    expect(start?.cwd).toBe(env.root);
    expect(start?.approvalPolicy).toBe(APPROVAL_POLICY);
    expect(start?.approvalsReviewer).toBe("user");
    expect(start?.sandbox).toBe(SANDBOX_MODE);
    expect(start?.model).toBe("gpt-fake");
    expect(env.paramsOf("turn/start")[0]?.input).toEqual([
      { type: "text", text: "hello", text_elements: [] },
    ]);

    const text = events
      .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toContain("all done (1 blocks)");
    const starts = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool-start" }> => event.type === "tool-start",
    );
    expect(starts.map((event) => [event.id, event.name, event.summary])).toEqual([
      ["t1", "bash", "make test"],
      ["t2", "edit", "/w/a.ts"],
      ["t3", "bash", "false"],
      ["img1", "image_gen", "Image generation"],
    ]);
    const ends = events.filter(
      (event): event is Extract<AgentEvent, { type: "tool-end" }> => event.type === "tool-end",
    );
    expect(ends.map((event) => [event.id, event.error])).toEqual([
      ["t1", undefined],
      ["t2", undefined],
      ["t3", "could not write"],
      ["img1", undefined],
    ]);
    expect(events.some((event) => event.type === "usage" && event.usage.contextUsed === 19)).toBe(true);
    expect(
      events.some((event) => event.type === "thinking" && event.text === "thinking it over"),
    ).toBe(true);
  });

  test("two text blocks with a tool call between them are paragraphs, and streamed pieces of one block join", async () => {
    const env = await setup("text-blocks");
    const session = await env.adapter.start(accessOf(env, {}));
    const { events } = await runSession(session);
    expect(events.some((event) => event.type === "tool-start")).toBe(true);
    expect(
      events
        .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("First block.\n\nSecond block.");
  });

  test("a request's effort wins over the adapter's own and reaches the turn", async () => {
    const env = await setup("done", { effort: "low" });
    const { end } = await runSession(await env.adapter.start({ ...accessOf(env, {}), effort: "high" }));
    expect(end.reason).toBe("done");
    expect(env.paramsOf("turn/start")[0]?.effort).toBe("high");
  });

  test("a task's model reaches codex's thread and turn requests", async () => {
    const env = await setup("done");
    const { end } = await runSession(
      await env.adapter.start({ ...accessOf(env, {}), model: "task-model" }),
    );
    expect(end.reason).toBe("done");
    expect(env.paramsOf("thread/start")[0]?.model).toBe("task-model");
    expect(env.paramsOf("turn/start")[0]?.model).toBe("task-model");
  });

  test("a prompt that starts with a slash reaches codex as text", async () => {
    const env = await setup("done");
    const { end } = await runSession(await env.adapter.start({ ...accessOf(env, {}), prompt: "/clear hi" }));
    expect(end.reason).toBe("done");
    expect(env.paramsOf("turn/start")[0]?.input).toEqual([
      { type: "text", text: "/clear hi", text_elements: [] },
    ]);
  });

  test("approvals without a rule are accepted once; denied commands are declined and summarized", async () => {
    const allowed = await setup("permission");
    const allowedSession = await allowed.adapter.start(accessOf(allowed, {}));
    expect((await runSession(allowedSession)).end.reason).toBe("done");
    expect(permissionOutcome(allowed)).toBe("accept");

    const denied = await setup("permission");
    const deniedSession = await denied.adapter.start(accessOf(denied, { denyCommands: ["rm -rf"] }));
    const { events, end } = await runSession(deniedSession);
    expect(end.reason).toBe("done");
    expect(permissionOutcome(denied)).toBe("decline");
    const start = events.find(
      (event): event is Extract<AgentEvent, { type: "tool-start" }> =>
        event.type === "tool-start" && event.id === "p1",
    );
    expect(start?.summary ?? "").toContain("denied by the access profile");
    const toolEnd = events.find(
      (event): event is Extract<AgentEvent, { type: "tool-end" }> =>
        event.type === "tool-end" && event.id === "p1",
    );
    expect(toolEnd?.error).toBeUndefined();
  });

  test("a step with no rules still gets the default profile", async () => {
    const env = await setup("permission", { vars: { FAKE_CODEX_COMMAND: "sudo ls" } });
    const { end } = await runSession(await env.adapter.start(accessOf(env, {})));
    expect(end.reason).toBe("done");
    expect(permissionOutcome(env)).toBe("decline");
  });

  test("legacy approvals answer with Codex's ReviewDecision", async () => {
    const allowed = await setup("permission-legacy", { vars: { FAKE_CODEX_COMMAND: "make test" } });
    expect((await runSession(await allowed.adapter.start(accessOf(allowed, {})))).end.reason).toBe("done");
    expect(permissionOutcome(allowed)).toBe("approved");
    const denied = await setup("permission-legacy", { vars: { FAKE_CODEX_COMMAND: "rm -rf build" } });
    expect(
      (await runSession(await denied.adapter.start(accessOf(denied, { denyCommands: ["rm -rf"] })))).end.reason,
    ).toBe("done");
    expect(permissionOutcome(denied)).toEqual({
      denied: { rejection: "the access profile refused this call" },
    });
  });

  test("a file change is judged on every path", async () => {
    const env = await setup("permission-edit", { vars: { FAKE_CODEX_PATH: "/etc/passwd" } });
    await runSession(await env.adapter.start(accessOf(env, { denyPaths: ["/etc"] })));
    expect(permissionOutcome(env)).toBe("decline");
  });

  test("a one-time grant lets the refused call through once through the host", async () => {
    const env = await setup("permission");
    const used: string[] = [];
    const adapter = new CodexAdapter({
      command: [process.execPath, FAKE],
      useGrant: (waitId) => {
        used.push(waitId);
        return true;
      },
    });
    const profile: AccessProfile = {
      denyCommands: ["rm -rf"],
      grants: [{ waitId: "w1", kind: "command", value: "rm -rf build" }],
    };
    await runSession(await adapter.start(accessOf(env, profile)));
    expect(used).toEqual(["w1"]);
    expect(permissionOutcome(env)).toBe("accept");
    // The grant is used up: a second session is refused.
    await runSession(await adapter.start(accessOf(env, profile)));
    expect(used).toEqual(["w1"]);
  });

  test("an askCommands call becomes a question and allow_once lets it run once", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(accessOf(env, { askCommands: ["rm -rf"] }));
    let question: AgentQuestion | undefined;
    await runSession(session, async (event) => {
      if (event.type !== "question" || question !== undefined) return;
      question = event.question;
      expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
    });
    expect(question?.prompt).toBe("Run this command? rm -rf build");
    expect(permissionOutcome(env)).toBe("accept");
  });

  test("a background outward command is refused without a question", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(
      accessOf(env, { outwardCommands: ["rm -rf"], background: true }),
    );
    const asked: AgentQuestion[] = [];
    await runSession(session, async (event) => {
      if (event.type !== "question") return;
      asked.push(event.question);
      expect(await session.answerQuestion(event.question.id, { choices: ["reject_once"] })).toBe(true);
    });
    expect(asked).toEqual([]);
    expect(permissionOutcome(env)).toBe("decline");
  });

  test("a background question is answered empty without asking a person", async () => {
    const env = await setup("question");
    const session = await env.adapter.start(accessOf(env, { background: true }));
    const asked: AgentQuestion[] = [];
    await runSession(session, async (event) => {
      if (event.type !== "question") return;
      asked.push(event.question);
      expect(await session.answerQuestion(event.question.id, { choices: ["Built-in"] })).toBe(true);
    });
    expect(asked).toEqual([]);
    expect(questionResponse(env)).toEqual({ answers: { loader: { answers: [] } } });
  });

  test("a refused question leaves the call rejected", async () => {
    const env = await setup("permission");
    const session = await env.adapter.start(accessOf(env, { askCommands: ["rm -rf"] }));
    await runSession(session, async (event) => {
      if (event.type !== "question") return;
      expect(
        await session.answerQuestion(event.question.id, {
          choices: ["reject_once"],
          text: "no thanks",
        }),
      ).toBe(true);
    });
    expect(permissionOutcome(env)).toBe("decline");
  });

  test("a codex question becomes an answered form with its free text", async () => {
    const env = await setup("question");
    const session = await env.adapter.start(accessOf(env, {}));
    let question: AgentQuestion | undefined;
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question" || question !== undefined) return;
      question = event.question;
      expect(await session.answerQuestion(event.question.id, { choices: ["Dynamic"], text: "at start" })).toBe(true);
    });
    expect(end.reason).toBe("done");
    expect(question?.prompt).toBe("How should it load?");
    expect(question?.choices).toEqual([
      { label: "Built-in", description: "use the built-in loader" },
      { label: "Dynamic", description: "load it dynamically" },
    ]);
    expect(question?.freeText).toBe(true);
    expect(questionResponse(env)).toEqual({
      answers: { loader: { answers: ["Dynamic", "at start"] } },
    });
  });

  test("a secret question is answered empty and never asked", async () => {
    const env = await setup("question", {
      vars: {
        FAKE_CODEX_QUESTIONS: JSON.stringify([
          { id: "token", header: "Token", question: "Paste the token", isSecret: true },
          { id: "name", header: "Name", question: "What name?", options: null },
        ]),
      },
    });
    const session = await env.adapter.start(accessOf(env, {}));
    const asked: string[] = [];
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      asked.push(event.question.prompt);
      expect(await session.answerQuestion(event.question.id, { text: "operad" })).toBe(true);
    });
    expect(end.reason).toBe("done");
    expect(asked).toEqual(["What name?"]);
    expect(questionResponse(env)).toEqual({
      answers: { token: { answers: [] }, name: { answers: ["operad"] } },
    });
  });

  test("a stored secret in a question is answered empty and never asked", async () => {
    const env = await setup("question", {
      vars: {
        FAKE_CODEX_QUESTIONS: JSON.stringify([
          { id: "name", header: "Name", question: "Deploy with token store-value-123?", options: null },
        ]),
      },
    });
    const adapter = new CodexAdapter({
      command: [process.execPath, FAKE],
      secretValues: ["store-value-123"],
    });
    const session = await adapter.start(accessOf(env, {}));
    let asked = 0;
    const { end } = await runSession(session, (event) => {
      if (event.type === "question") asked += 1;
    });
    expect(end.reason).toBe("done");
    expect(asked).toBe(0);
    expect(questionResponse(env)).toEqual({ answers: { name: { answers: [] } } });
  });

  test("a usage limit is a failed end with a usage_limit model error", async () => {
    const env = await setup("usage-limit");
    const { end } = await runSession(await env.adapter.start(accessOf(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.modelError).toMatchObject({
      kind: "usage_limit",
      status: null,
      retry_after_secs: 30,
      message: "Your ChatGPT allowance is used up. Try again in 30 seconds.",
    });
    expect(typeof end.modelError?.reported_at).toBe("number");
    expect(end.retryable).toBeUndefined();
  });

  test("a passing network error is retryable", async () => {
    const env = await setup("done", {
      vars: {
        FAKE_CODEX_TURN_START_ERROR:
          "ECONNRESET: The socket connection was closed unexpectedly",
      },
    });
    const { end } = await runSession(await env.adapter.start(accessOf(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("ECONNRESET");
    expect(end.retryable).toBe(true);
  });

  test("a model codex does not offer is an unavailable model error naming the model", async () => {
    const env = await setup("bad-model");
    const adapter = new CodexAdapter({
      command: [process.execPath, FAKE],
      model: "gpt-nope",
    });
    const { end } = await runSession(await adapter.start(accessOf(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.modelError?.kind).toBe("unavailable");
    expect(end.message).toContain("gpt-nope");
    expect(end.retryable).toBeUndefined();
  });

  test("no login fails with codex's sign-in command", async () => {
    const env = await setup("auth");
    const { end } = await runSession(await env.adapter.start(accessOf(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("Codex is not logged in");
    expect(end.signInCommand).toBe("codex login");
  });

  test("cancel sends turn/interrupt and ends cancelled", async () => {
    const env = await setup("cancel");
    const session = await env.adapter.start(accessOf(env, {}));
    const running = runSession(session);
    const pid = await waitForPid(env.marker);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    expect(env.methods()).toContain("turn/interrupt");
    await waitForGone(pid);
  });

  test("a server that ignores an interrupt is killed after the grace", async () => {
    const clock = manualClock();
    const env = await setup("cancel-ignored", { clock });
    const session = await env.adapter.start(accessOf(env, {}));
    const running = runSession(session);
    const pid = await waitForPid(env.marker);
    const stopping = session.stop();
    await clock.when(() => clock.pending > 0);
    expect(alive(pid)).toBe(true);
    clock.fireUpTo(10_000);
    await stopping;
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    await waitForGone(pid);
  });

  test("resume sends thread/resume without turns and ignores replayed events", async () => {
    const env = await setup("done", { vars: { FAKE_CODEX_BIG_IMAGE: "1" } });
    const session = await env.adapter.resume({ ...accessOf(env, {}), sessionId: "old-session" });
    const { events, end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(end.sessionId).toBe("old-session");
    expect(env.methods()).toEqual(["initialize", "initialized", "thread/resume", "turn/start"]);
    expect(env.paramsOf("thread/resume")[0]?.excludeTurns).toBe(true);
    expect(JSON.stringify(events)).not.toContain("an earlier message");
    expect(events.some((event) => event.type === "tool-start" && event.id === "old1")).toBe(false);
  });

  test("a resume answered with another thread fails before any turn is asked for", async () => {
    const env = await setup("done", { vars: { FAKE_CODEX_RESUME_THREAD: "fresh-session" } });
    const session = await env.adapter.resume({ ...accessOf(env, {}), sessionId: "old-session" });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toBe("codex did not continue the session old-session; it answered with fresh-session");
    expect(end.sessionId).toBe("old-session");
    expect(env.methods()).toEqual(["initialize", "initialized", "thread/resume"]);
  });

  test("a turn that ends without a status fails the run and keeps the text", async () => {
    const env = await setup("no-status");
    const { events, end } = await runSession(await env.adapter.start(accessOf(env, {})));
    expect(events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("")).toBe("half a reply");
    expect(end.reason).toBe("failed");
    expect(end.message).toBe("Codex failed at turn: the app-server ended a turn without a status");
  });

  test("a thread that cannot be resumed ends failed", async () => {
    const env = await setup("no-load");
    const session = await env.adapter.resume({ ...accessOf(env, {}), sessionId: "old-session" });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("thread not found");
    expect(env.methods()).not.toContain("turn/start");
  });

  test("a message sent mid-run steers the turn", async () => {
    const env = await setup("steer", { vars: { FAKE_CODEX_HOLD_TURN_START: "1" } });
    const session = await env.adapter.start(accessOf(env, {}));
    const running = runSession(session);
    await waitForFile(env.marker);
    const early = session.sendMessage("please stop");
    writeFileSync(env.release, "");
    expect(await early).toBe(true);
    const { events, end } = await running;
    expect(end.reason).toBe("done");
    const text = events
      .filter((event): event is Extract<AgentEvent, { type: "text" }> => event.type === "text")
      .map((event) => event.text)
      .join("");
    expect(text).toContain("heard: please stop");
    expect(env.methods()).toContain("turn/steer");
  });

  test("a message before a turn that never starts is reported not taken", async () => {
    const env = await setup("done", {
      vars: {
        FAKE_CODEX_HOLD_TURN_START: "1",
        FAKE_CODEX_TURN_START_ERROR: "the turn could not start",
      },
    });
    const session = await env.adapter.start(accessOf(env, {}));
    const running = runSession(session);
    await waitForFile(env.marker);
    const early = session.sendMessage("keep me for the next round");
    writeFileSync(env.release, "");
    const { end } = await running;
    expect(end.reason).toBe("failed");
    expect(await early).toBe(false);
    expect(env.methods()).not.toContain("turn/steer");
  });

  test("a message from a session that cannot send returns false", async () => {
    const env = await setup("done");
    const session = await env.adapter.start(accessOf(env, {}));
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("a process that exits early ends failed with a message", async () => {
    const env = await setup("exited-early");
    const { end } = await runSession(await env.adapter.start(accessOf(env, {})));
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("without a result");
  });

  test("a lower level or a read-only directory is refused before the server starts", async () => {
    for (const access of [
      { readOnly: true },
      { level: "plan" as const },
      { level: "ask" as const },
      { level: "edits" as const },
    ] satisfies AccessProfile[]) {
      const env = await setup("done");
      const { end } = await runSession(await env.adapter.start(accessOf(env, access)));
      expect(end.reason).toBe("failed");
      expect(end.message).toContain("full access level");
      expect(env.methods()).toEqual([]);
    }
  });

  test("a review runs on codex with the project's access, as any task does", async () => {
    const env = await setup("done");
    const access = taskAccess(defaultProjectSettings(), false);
    const { end } = await runSession(await env.adapter.start(accessOf(env, access)));
    expect(end.reason).toBe("done");
    expect(env.paramsOf("thread/start")[0]?.sandbox).toBe(SANDBOX_MODE);
  });

  test("named MCP servers reach codex as mcp_servers config", async () => {
    const env = await setup("done");
    const session = await env.adapter.start({
      ...accessOf(env, {}),
      mcpServers: { extra: { command: "/bin/extra", args: ["--serve"] } },
    });
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    const config = env.paramsOf("thread/start")[0]?.config as
      | { mcp_servers?: Record<string, unknown> }
      | undefined;
    const servers = config?.mcp_servers ?? {};
    expect(Object.keys(servers)).toEqual(["extra"]);
    expect(servers["extra"]).toEqual({ command: "/bin/extra", args: ["--serve"] });
  });

  test("a server named operad is refused in map and list form", async () => {
    for (const mcpServers of [
      { operad: { command: "/bin/operad", args: [] } },
      [{ name: "operad", command: "/bin/operad", args: [] }],
    ]) {
      const env = await setup("done");
      const { end } = await runSession(
        await env.adapter.start({ ...accessOf(env, {}), mcpServers }),
      );
      expect(end.reason).toBe("failed");
      expect(end.message).toContain("operad");
      expect(env.methods()).toEqual([]);
    }
  });

  test("an invalid access profile fails before the server starts", async () => {
    const env = await setup("done");
    const session = await env.adapter.start({
      cwd: env.root,
      prompt: "hello",
      access: { denyPaths: ["/etc"], level: "x" } as unknown as AccessProfile,
    });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("access.level");
    expect(env.methods()).toEqual([]);
  });

  test("a lower live level at start is refused before the server starts", async () => {
    const env = await setup("done");
    const directory = join(env.root, "chat");
    mkdirSync(directory, { recursive: true });
    const levelFile = join(directory, "access.json");
    writeFileSync(levelFile, JSON.stringify({ access: { denyPaths: [directory] }, level: "plan" }));
    const session = await env.adapter.start({
      cwd: env.root,
      prompt: "x",
      access: { level: "full", levelFile, denyPaths: [directory] },
    });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("full access level");
    expect(env.methods()).toEqual([]);
  });

  test("the live level dropping below full stops the run at once with a lowered message", async () => {
    const env = await setup("permission-gate", { vars: { FAKE_CODEX_COMMAND: "touch hi" } });
    const directory = join(env.root, "chat");
    mkdirSync(directory, { recursive: true });
    const levelFile = join(directory, "access.json");
    const base = { denyPaths: [directory] };
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
    const session = await env.adapter.start({
      cwd: env.root,
      prompt: "x",
      access: { level: "full", levelFile, denyPaths: [directory] },
    });
    const running = runSession(session);
    const pid = await waitForPid(env.marker);
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
    const { end } = await running;
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("lowered to ask");
    expect(permissionOutcome(env)).toBeUndefined();
    await waitForGone(pid);
  });

  test("a lowered live level is found by the timer when the directory watch misses it", async () => {
    const clock = manualClock();
    const env = await setup("permission-gate", {
      clock,
      vars: { FAKE_CODEX_COMMAND: "touch hi" },
      watchLevel: () => () => undefined,
    });
    const directory = join(env.root, "chat");
    mkdirSync(directory, { recursive: true });
    const levelFile = join(directory, "access.json");
    const base = { denyPaths: [directory] };
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "full" }));
    const session = await env.adapter.start({
      cwd: env.root,
      prompt: "x",
      access: { level: "full", levelFile, denyPaths: [directory] },
    });
    const running = runSession(session);
    const pid = await waitForPid(env.marker);
    // The check by the timer finds nothing while the level is full.
    await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms === 500));
    clock.fireTimeoutsOf(500);
    writeFileSync(levelFile, JSON.stringify({ access: base, level: "ask" }));
    await clock.when(() => clock.timers.some((timer) => timer.live && timer.ms === 500));
    clock.fireTimeoutsOf(500);
    const { end } = await running;
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("lowered to ask");
    expect(permissionOutcome(env)).toBeUndefined();
    await waitForGone(pid);
  });
});

test("the codex adapter clean-up ends a fake server left by a failed test", async () => {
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

describe("a message codex refuses", () => {
  test("is not taken when the app-server answers the steer with an error", async () => {
    const env = await setup("steer", { vars: { FAKE_CODEX_HOLD_TURN_START: "1", FAKE_CODEX_STEER_ERROR: "no turn to steer" } });
    const session = await env.adapter.start(accessOf(env, {}));
    const running = runSession(session);
    await waitForFile(env.marker);
    const taken = session.sendMessage("please stop");
    writeFileSync(env.release, "");
    expect(await taken).toBe(false);
    expect((await running).end.reason).toBe("done");
  });
});
