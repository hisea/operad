import { describe, expect, test } from "bun:test";
import { FakeAdapter, type AgentEvent, type AgentQuestion, type AgentSession } from "../../src/agents/index.ts";

const CWD = "/work/project";
const ACCESS = { level: "edits" as const };

function request() {
  return { cwd: CWD, prompt: "do the work", access: ACCESS };
}

const QUESTION: AgentQuestion = {
  id: "q1",
  prompt: "Which branch?",
  choices: [{ label: "main" }, { label: "feature" }],
  freeText: true,
};

/** A fake adapter with one session started on it. */
async function opened(adapter = new FakeAdapter()) {
  const session = await adapter.start(request());
  const fake = adapter.lastSession;
  if (fake === undefined) throw new Error("no fake session");
  return { adapter, session, fake };
}

/** Every event of the session, once it has ended. */
async function events(session: AgentSession): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = [];
  for await (const event of session.events) seen.push(event);
  return seen;
}

describe("the fake adapter and the adapter interface", () => {
  test("start opens a session with the folder, prompt and access profile, and streams every event kind", async () => {
    const { adapter, session, fake } = await opened(new FakeAdapter("fake"));
    expect(adapter.starts).toEqual([request()]);
    expect(session).toBe(fake);

    const done = events(session);
    fake.emit({ type: "text", text: "hello" });
    fake.emit({ type: "tool-start", id: "t1", name: "bash", input: { command: "ls" }, summary: "ls" });
    fake.emit({ type: "tool-end", id: "t1", name: "bash", durationMs: 12 });
    fake.ask(QUESTION);
    fake.emit({ type: "usage", usage: { inputTokens: 10, outputTokens: 5 } });
    fake.end("done", { usage: { inputTokens: 10, outputTokens: 5 } });

    expect(await done).toEqual([
      { type: "text", text: "hello" },
      { type: "tool-start", id: "t1", name: "bash", input: { command: "ls" }, summary: "ls" },
      { type: "tool-end", id: "t1", name: "bash", durationMs: 12 },
      { type: "question", question: QUESTION },
      { type: "usage", usage: { inputTokens: 10, outputTokens: 5 } },
      {
        type: "end",
        reason: "done",
        sessionId: "fake-1",
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    ]);
  });

  test("a mid-run message is taken while running and refused after the end or when unsupported", async () => {
    const { session, fake } = await opened();
    expect(await session.sendMessage("change course")).toBe(true);
    expect(fake.messages).toEqual(["change course"]);
    fake.end("done");
    expect(await session.sendMessage("too late")).toBe(false);

    const quiet = new FakeAdapter({ name: "quiet", supportsMessages: false });
    const quietSession = await quiet.start(request());
    expect(await quietSession.sendMessage("hello")).toBe(false);
  });

  test("a question is answered once by id, and an unknown or closed question is refused", async () => {
    const { session, fake } = await opened();
    fake.emit({ type: "question", question: QUESTION });
    expect(fake.openQuestionIds()).toEqual(["q1"]);
    expect(await session.answerQuestion("q1", { choices: ["main"], text: "because" })).toBe(true);
    expect(fake.answers).toEqual([
      { questionId: "q1", answer: { choices: ["main"], text: "because" } },
    ]);
    expect(await session.answerQuestion("q1", { choices: ["feature"] })).toBe(false);
    expect(await session.answerQuestion("nope", { text: "x" })).toBe(false);
    fake.end("done");
    expect(await session.answerQuestion("q1", { text: "late" })).toBe(false);
  });

  test("stop ends the stream once with cancelled and is safe to call again", async () => {
    const { session, fake } = await opened();
    const done = events(session);
    await session.stop();
    await session.stop();
    expect(await done).toEqual([{ type: "end", reason: "cancelled", sessionId: "fake-1" }]);
    expect(fake.stopped).toBe(true);
    expect(() => fake.text("after end")).toThrow("already ended");
  });

  test("resume opens a session with the earlier session id and the same request fields", async () => {
    const adapter = new FakeAdapter();
    const session = await adapter.resume({ ...request(), sessionId: "session-9" });
    expect(adapter.resumes).toEqual([{ ...request(), sessionId: "session-9" }]);
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    expect(fake.id).toBe("session-9");
    const done = events(session);
    fake.end("done");
    expect(await done).toEqual([{ type: "end", reason: "done", sessionId: "session-9" }]);
  });

  test("a question the agent closes emits question-end and leaves no open question", async () => {
    const { session, fake } = await opened();
    const done = events(session);
    fake.ask(QUESTION);
    fake.closeQuestion("q1");
    expect(fake.openQuestionIds()).toEqual([]);
    fake.end("done");
    expect(await done).toEqual([
      { type: "question", question: QUESTION },
      { type: "question-end", id: "q1" },
      { type: "end", reason: "done", sessionId: "fake-1" },
    ]);
  });
});
