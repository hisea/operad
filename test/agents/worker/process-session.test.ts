import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent, AgentSession } from "../../../src/agents/index.ts";
import { createWorkerProcessSession, type WorkerProcessProgram } from "../../../src/agents/worker/process-session.ts";
import { cleanupTempRoots, tempRoot, waitForGone, waitForPid } from "../../support.ts";

afterAll(cleanupTempRoots);

const FAKE = fileURLToPath(new URL("../../fixtures/agent-worker-fake.ts", import.meta.url));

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
});
