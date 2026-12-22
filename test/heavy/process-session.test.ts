import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent, AgentSession } from "../../src/agents/index.ts";
import { ClaudeAdapter } from "../../src/agents/claude/index.ts";
import { PiAdapter } from "../../src/agents/pi/index.ts";
import { createWorkerProcessSession, type WorkerProcessProgram } from "../../src/agents/worker/process-session.ts";
import { checkedPid, cleanupTempRoots, tempRoot, waitForFile, waitForGone, waitForPid } from "../support.ts";

afterAll(async () => {
  await cleanupTempRoots();
  if (process.env.RUN_TESTS_TMPDIR_ROOT === undefined) return;
  const directory = process.env.TMPDIR;
  if (directory === undefined) return;
  let entries: string[] = [];
  try {
    entries = readdirSync(directory);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.startsWith("operad-agent-")) {
      rmSync(join(directory, entry), { recursive: true, force: true });
    }
  }
});

const FAKE = fileURLToPath(new URL("../fixtures/agent-worker-fake.ts", import.meta.url));
const PARENT = fileURLToPath(new URL("../fixtures/worker-parent.ts", import.meta.url));
const CHDIR = fileURLToPath(new URL("../fixtures/child-chdir.ts", import.meta.url));

function program(mode: string, marker?: string): WorkerProcessProgram {
  return { command: process.execPath, args: [FAKE, mode, ...(marker === undefined ? [] : [marker])] };
}

async function runSession(
  session: AgentSession,
  onEvent?: (event: AgentEvent) => void | Promise<void>,
): Promise<{ readonly events: AgentEvent[]; readonly end: Extract<AgentEvent, { type: "end" }> }> {
  const events: AgentEvent[] = [];
  let end: Extract<AgentEvent, { type: "end" }> | undefined;
  for await (const event of session.events) {
    events.push(event);
    await onEvent?.(event);
    if (event.type === "end") end = event;
  }
  const done = Reflect.get(session, "done");
  if (done instanceof Promise) await done;
  if (end === undefined) throw new Error("the session ended without an end event");
  return { events, end };
}

function request(overrides: { readonly prompt?: string } = {}) {
  return { cwd: process.cwd(), prompt: overrides.prompt ?? "hello", access: {} };
}

describe("the child process worker session", () => {
  test("turns the child's lines into events, including retry, rate limit, usage and cost", async () => {
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("done"),
    });
    const { events, end } = await runSession(session);
    expect(events.find((event) => event.type === "text")).toEqual({ type: "text", text: "child text" });
    expect(events.find((event) => event.type === "retry-start")).toEqual({
      type: "retry-start",
      attempt: 1,
      maxAttempts: 3,
      delayMs: 200,
      reason: "overloaded",
    });
    expect(events.find((event) => event.type === "retry-end")).toEqual({ type: "retry-end", success: true });
    expect(events.find((event) => event.type === "rate-limit")).toEqual({
      type: "rate-limit",
      status: "rejected",
      rateLimitType: "five_hour",
      resetsAt: 1790000000,
    });
    expect(events.some((event) => event.type === "usage")).toBe(true);
    expect(end).toEqual({
      type: "end",
      reason: "done",
      sessionId: "child-session",
      usage: {
        inputTokens: 2,
        outputTokens: 3,
        cacheReadTokens: 4,
        cacheWriteTokens: 5,
        costMicros: 99,
        contextUsed: 10,
        contextWindow: 1000,
      },
    });
  });

  test("keeps the sign-in command and usage-limit modelError on a failed end", async () => {
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("error-meta"),
    });
    const { end } = await runSession(session);
    expect(end).toMatchObject({
      type: "end",
      reason: "failed",
      message: "usage limit reached",
      signInCommand: "claude auth login",
      modelError: {
        kind: "usage_limit",
        message: "usage limit reached",
        rateLimitType: "five_hour",
        resetsAt: 1790000000,
        retry_after_secs: 42,
        reported_at: 1789999958,
      },
    });
  });

  test("sendMessage right after creation reaches the child", async () => {
    const root = await tempRoot();
    const marker = join(root, "message.txt");
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("message", marker),
    });
    const running = runSession(session);
    expect(await session.sendMessage("early message")).toBe(true);
    const { end } = await running;
    expect(end.reason).toBe("done");
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe("early message");
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("grants are used through the host callback and questions are answered", async () => {
    const root = await tempRoot();
    const marker = join(root, "grant.txt");
    const used: string[] = [];
    const session = createWorkerProcessSession({
      agent: "pi",
      input: request({ prompt: "ask" }),
      cwd: process.cwd(),
      workerProgram: program("grant", marker),
      useGrant: async (waitId) => {
        used.push(waitId);
        return true;
      },
    });
    const { end } = await runSession(session, async (event) => {
      if (event.type !== "question") return;
      expect(await session.answerQuestion(event.question.id, { choices: ["allow_once"] })).toBe(true);
    });
    expect(end.reason).toBe("done");
    expect(used).toEqual(["w1"]);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ type: "grant_ack", id: 1, used: true });
    expect(JSON.parse(readFileSync(`${marker}.ask`, "utf8"))).toMatchObject({
      type: "ask_ack",
      id: 2,
      decision: "allow",
    });
  });

  test("stop kills a child that ignores abort and ends the session once with cancelled", async () => {
    const root = await tempRoot();
    const marker = join(root, "pid.txt");
    const session = createWorkerProcessSession({
      agent: "pi",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("hang", marker),
    });
    const seen: AgentEvent[] = [];
    const running = (async () => {
      for await (const event of session.events) seen.push(event);
    })();
    const pid = await waitForPid(marker);
    await session.stop();
    await session.stop();
    await running;
    expect(seen.filter((event) => event.type === "end")).toHaveLength(1);
    expect(seen.at(-1)).toMatchObject({ type: "end", reason: "cancelled" });
    await waitForGone(pid, 5_000);
    expect(await session.sendMessage("too late")).toBe(false);
  });

  test("a child that exits with no result fails with its stderr tail", async () => {
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("crash"),
    });
    const { end } = await runSession(session);
    expect(end.reason).toBe("failed");
    expect(end.message).toContain("first stderr line");
    expect(end.message).toContain("second stderr line");
  });

  test("each default child entry validates the access profile before needing an agent binary", async () => {
    for (const agent of ["claude", "pi"] as const) {
      const session = createWorkerProcessSession({
        agent,
        input: {
          cwd: process.cwd(),
          prompt: "hello",
          access: { denyPaths: ["/etc"], level: "x" },
        },
        cwd: process.cwd(),
      });
      const { end } = await runSession(session);
      expect(end.reason).toBe("failed");
      expect(end.message).toContain("access.level");
    }
  });

  test("the session folder's bunfig preload and .env do not run, and only the explicit environment is given", async () => {
    const root = await tempRoot();
    const sessionDir = join(root, "session");
    mkdirSync(sessionDir, { recursive: true });
    const preloadMarker = join(root, "preloaded");
    const inspectMarker = join(root, "inspect.json");
    writeFileSync(
      join(sessionDir, "bunfig.toml"),
      `preload = ["./preload.ts"]\n`,
    );
    writeFileSync(
      join(sessionDir, "preload.ts"),
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(preloadMarker)}, "yes");\n`,
    );
    writeFileSync(join(sessionDir, ".env"), "OPERAD_TEST_DOTENV=from-dotenv\n");
    const previous = process.env["OPERAD_TEST_INHERITED"];
    process.env["OPERAD_TEST_INHERITED"] = "from-server";
    try {
      const session = createWorkerProcessSession({
        agent: "claude",
        input: {
          cwd: sessionDir,
          prompt: "hello",
          access: { env: { OPERAD_TEST_PROFILE: "from-profile" } },
        },
        cwd: sessionDir,
        workerProgram: program("inspect", inspectMarker),
      });
      const { end } = await runSession(session);
      expect(end.reason).toBe("done");
      expect(existsSync(preloadMarker)).toBe(false);
      const inspected = JSON.parse(readFileSync(inspectMarker, "utf8")) as Record<string, unknown>;
      expect(inspected["cwd"]).not.toBe(sessionDir);
      expect(inspected["dotenv"]).toBeNull();
      expect(inspected["inherited"]).toBeNull();
      expect(inspected["profile"]).toBe("from-profile");

      // The default child path starts outside the folder too.
      const defaultSession = createWorkerProcessSession({
        agent: "pi",
        input: {
          cwd: sessionDir,
          prompt: "hello",
          access: { denyPaths: ["/etc"], level: "x" },
        },
        cwd: sessionDir,
      });
      const failed = await runSession(defaultSession);
      expect(failed.end.reason).toBe("failed");
      expect(existsSync(preloadMarker)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env["OPERAD_TEST_INHERITED"];
      else process.env["OPERAD_TEST_INHERITED"] = previous;
    }
  });

  test("the default child changes to the session folder before starting the agent", async () => {
    const root = await tempRoot();
    const sessionDir = join(root, "work");
    mkdirSync(sessionDir, { recursive: true });
    const marker = join(root, "cwd.txt");
    const session = createWorkerProcessSession({
      agent: "claude",
      input: { cwd: sessionDir, prompt: "hello", access: {} },
      cwd: sessionDir,
      workerProgram: { command: process.execPath, args: [CHDIR, marker] },
    });
    const { end } = await runSession(session);
    expect(end.reason).toBe("done");
    expect(readFileSync(marker, "utf8")).toBe(sessionDir);
  });

  test("stop sends SIGTERM first so the child can clean up and write its cancelled result", async () => {
    const root = await tempRoot();
    const marker = join(root, "cleaned");
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("cleanup", marker),
    });
    const events: AgentEvent[] = [];
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    const running = (async () => {
      for await (const event of session.events) {
        events.push(event);
        if (event.type === "end") end = event;
      }
    })();
    await waitForFile(`${marker}.started`);
    await session.stop();
    await running;
    expect(readFileSync(marker, "utf8")).toBe("cleaned");
    expect(end).toMatchObject({ type: "end", reason: "cancelled", sessionId: "clean-session" });
    expect(events.filter((event) => event.type === "end")).toHaveLength(1);
  });

  test("stop kills a detached descendant of the worker after the grace period", async () => {
    const root = await tempRoot();
    const marker = join(root, "tree.pid");
    const session = createWorkerProcessSession({
      agent: "pi",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("hang-tree", marker),
    });
    const running = runSession(session);
    const childPid = await waitForPid(marker);
    const workerPid = await waitForPid(`${marker}.parent`);
    await session.stop();
    const { end } = await running;
    expect(end.reason).toBe("cancelled");
    await waitForGone(childPid, 3_000);
    await waitForGone(workerPid, 3_000);
  });

  test("a stopped claude child session keeps its session id and usage from the lines before the stop", async () => {
    const adapter = new ClaudeAdapter({ workerProgram: program("claude-session-hang") });
    const session = await adapter.start({ cwd: process.cwd(), prompt: "hello", access: {} });
    const events: AgentEvent[] = [];
    let end: Extract<AgentEvent, { type: "end" }> | undefined;
    let usageSeen: () => void = () => undefined;
    const sawUsage = new Promise<void>((resolve) => {
      usageSeen = resolve;
    });
    const running = (async () => {
      for await (const event of session.events) {
        events.push(event);
        if (event.type === "usage") usageSeen();
        if (event.type === "end") end = event;
      }
    })();
    await sawUsage;
    await session.stop();
    await running;
    expect(end).toMatchObject({
      type: "end",
      reason: "cancelled",
      sessionId: "claude-session",
      usage: {
        inputTokens: 7,
        outputTokens: 8,
        cacheReadTokens: 9,
        cacheWriteTokens: 10,
      },
    });
  });

  test("stdout lines after a question are read while the question waits for its answer", async () => {
    const root = await tempRoot();
    const marker = join(root, "ack.txt");
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("ask-stream", marker),
    });
    const events: AgentEvent[] = [];
    let questionId: string | undefined;
    let sawText: () => void = () => undefined;
    const textSeen = new Promise<void>((resolve) => {
      sawText = resolve;
    });
    const running = (async () => {
      for await (const event of session.events) {
        events.push(event);
        if (event.type === "question") questionId = event.question.id;
        if (event.type === "text" && event.text === "while waiting") sawText();
      }
    })();
    await textSeen;
    expect(questionId).toBeDefined();
    expect(await session.answerQuestion(String(questionId), { choices: ["allow_once"] })).toBe(true);
    await running;
    expect(events.at(-1)).toMatchObject({ type: "end", reason: "done" });
    expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({ decision: "allow" });
  });

  test("when the host dies the worker watcher kills the worker group", async () => {
    const root = await tempRoot();
    const marker = join(root, "worker.pid");
    const parent = Bun.spawn([process.execPath, PARENT, FAKE, marker], {
      env: { ...process.env },
      stdio: ["ignore", "ignore", "ignore"],
    });
    let workerPid: number | undefined;
    const parentPid = checkedPid(parent.pid, "the parent process");
    try {
      workerPid = await waitForPid(marker);
      process.kill(parentPid, "SIGKILL");
      await parent.exited;
      await waitForGone(workerPid, 5_000);
    } finally {
      if (workerPid !== undefined) {
        try {
          process.kill(checkedPid(workerPid, "the worker pid"), "SIGKILL");
        } catch {
          // Already gone.
        }
      }
      try {
        process.kill(parentPid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  });

  test("the clock option does not switch either adapter to the in-process run", async () => {
    const claude = new ClaudeAdapter({ now: () => 123, workerProgram: program("done") });
    const claudeRun = await runSession(
      await claude.start({ cwd: process.cwd(), prompt: "hello", access: {} }),
    );
    expect(claudeRun.end).toMatchObject({ type: "end", reason: "done", sessionId: "child-session" });

    const root = await tempRoot();
    const pi = new PiAdapter({
      home: root,
      now: () => 123,
      pruneNow: () => 123,
      workerProgram: program("done"),
    });
    const piRun = await runSession(
      await pi.start({ cwd: process.cwd(), prompt: "hello", access: {} }),
    );
    expect(piRun.end).toMatchObject({ type: "end", reason: "done", sessionId: "child-session" });
  });

  test("PiAdapter passes its env option and the profile env to the worker child", async () => {
    const root = await tempRoot();
    const marker = join(root, "inspect.json");
    const pi = new PiAdapter({
      home: root,
      env: { OPERAD_TEST_PROFILE: "from-pi-env" },
      workerProgram: program("inspect", marker),
    });
    const { end } = await runSession(
      await pi.start({
        cwd: process.cwd(),
        prompt: "hello",
        access: { env: { OPERAD_TEST_PROFILE: "from-access" } },
      }),
    );
    expect(end.reason).toBe("done");
    const inspected = JSON.parse(readFileSync(marker, "utf8")) as Record<string, unknown>;
    expect(inspected["profile"]).toBe("from-pi-env");

    const marker2 = join(root, "inspect2.json");
    const pi2 = new PiAdapter({
      home: root,
      workerProgram: program("inspect", marker2),
    });
    const second = await runSession(
      await pi2.start({
        cwd: process.cwd(),
        prompt: "hello",
        access: { env: { OPERAD_TEST_PROFILE: "from-access" } },
      }),
    );
    expect(second.end.reason).toBe("done");
    expect((JSON.parse(readFileSync(marker2, "utf8")) as Record<string, unknown>)["profile"]).toBe(
      "from-access",
    );
  });

  test("ClaudeAdapter gives the worker child its home", async () => {
    const root = await tempRoot();
    const marker = join(root, "home.json");
    const claude = new ClaudeAdapter({ home: root, workerProgram: program("inspect", marker) });
    const { end } = await runSession(
      await claude.start({ cwd: process.cwd(), prompt: "hello", access: {} }),
    );
    expect(end.reason).toBe("done");
    expect((JSON.parse(readFileSync(marker, "utf8")) as Record<string, unknown>)["home"]).toBe(root);
  });

  test("ClaudeAdapter gives the worker child the variables a server names in envVars", async () => {
    const saved = process.env["NOTES_MCP_TOKEN"];
    process.env["NOTES_MCP_TOKEN"] = "from-the-server";
    try {
      const claude = new ClaudeAdapter({ workerProgram: program("env") });
      const server = { name: "notes", command: "/bin/notes", args: [], envVars: ["NOTES_MCP_TOKEN"] };
      for (const mcpServers of [[server], { notes: server }]) {
        const { events, end } = await runSession(
          await claude.start({ cwd: process.cwd(), prompt: "hello", access: {}, mcpServers }),
        );
        expect(end.reason).toBe("done");
        const said = events.find((event) => event.type === "text");
        expect(said).toEqual({ type: "text", text: JSON.stringify({ NOTES_MCP_TOKEN: "from-the-server" }) });
      }
    } finally {
      if (saved === undefined) delete process.env["NOTES_MCP_TOKEN"];
      else process.env["NOTES_MCP_TOKEN"] = saved;
    }
  });
});

describe("a worker process that is killed", () => {
  test("did not take the message it had not answered", async () => {
    const root = await tempRoot();
    const marker = join(root, "pid.txt");
    const session = createWorkerProcessSession({
      agent: "claude",
      input: request(),
      cwd: process.cwd(),
      workerProgram: program("message-killed", marker),
    });
    const running = runSession(session);
    const taken = session.sendMessage("do not commit yet");
    process.kill(await waitForPid(marker), "SIGKILL");
    expect(await taken).toBe(false);
    expect((await running).end.reason).toBe("failed");
  });
});
