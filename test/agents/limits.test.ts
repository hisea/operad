import { describe, expect, test } from "bun:test";
import { manualClock, type ManualClock } from "../manual-clock.ts";
import {
  AgentSessions,
  createSessionClaim,
  FakeAdapter,
  SessionClaimTakenError,
  STOP_RETRY_MS,
  stopClaimedSession,
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type AgentsSettings,
} from "../../src/agents/index.ts";

const CWD = "/work/project";
const ACCESS = { level: "edits" as const };

function settings(
  agent: string,
  limits: Partial<{ wallTimeSecs: number; stallSecs: number }> = {},
): AgentsSettings {
  return {
    agents: {
      [agent]: {
        wallTimeSecs: limits.wallTimeSecs ?? 100,
        stallSecs: limits.stallSecs ?? 10,
      },
    },
  };
}

function request(agent = "fake") {
  return { cwd: CWD, prompt: `run ${agent}`, access: ACCESS };
}

function collect(session: { events: AsyncIterable<AgentEvent> }): {
  readonly seen: AgentEvent[];
  readonly done: Promise<void>;
} {
  const seen: AgentEvent[] = [];
  const done = (async () => {
    for await (const event of session.events) seen.push(event);
  })();
  return { seen, done };
}

/** Waits until the reader has received `count` events, without sleeping. */
async function readCount(seen: readonly AgentEvent[], count: number): Promise<void> {
  while (seen.length < count) await Promise.resolve();
}

/** Lets promise reactions run, so a rejected stop has armed its retry timer. */
async function settleMicrotasks(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

/** A fake adapter whose sessions use a test-supplied stop(). */
function adapterWithStop(
  name: string,
  stop: (session: FakeAdapter["sessions"][number]) => Promise<void>,
): { readonly adapter: AgentAdapter; readonly fakes: FakeAdapter["sessions"] } {
  const base = new FakeAdapter(name);
  const fakes: FakeAdapter["sessions"] = [];
  async function wrap(session: AgentSession): Promise<AgentSession> {
    const fake = base.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    fakes.push(fake);
    return {
      events: session.events,
      sendMessage: (text) => session.sendMessage(text),
      answerQuestion: (questionId, answer) => session.answerQuestion(questionId, answer),
      stop: () => stop(fake),
    };
  }
  const adapter: AgentAdapter = {
    name,
    start: async (req) => wrap(await base.start(req)),
    resume: async (req) => wrap(await base.resume(req)),
  };
  return { adapter, fakes };
}

describe("a session and the claim of its task", () => {
  test("one session takes a claim: a second is refused, and so is one after it was released", async () => {
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions();
    const claim = createSessionClaim("fake");
    await sessions.start(adapter, request(), { claim });
    await expect(sessions.start(adapter, request(), { claim })).rejects.toBeInstanceOf(SessionClaimTakenError);
    const released = createSessionClaim("fake");
    released.release();
    await expect(sessions.start(adapter, request(), { claim: released })).rejects.toBeInstanceOf(SessionClaimTakenError);
    await expect(sessions.start(adapter, request(), { claim: createSessionClaim("other") })).rejects.toThrow("the claim is for other, not fake");
    expect(adapter.starts).toHaveLength(1);
  });

  test("a stop through the claim reaches a session that is still starting", async () => {
    const base = new FakeAdapter();
    const gate = Promise.withResolvers<undefined>();
    const adapter: AgentAdapter = {
      name: "fake",
      start: async (req) => {
        await gate.promise;
        return base.start(req);
      },
      resume: (req) => base.resume(req),
    };
    const sessions = new AgentSessions({ clock: manualClock() });
    const claim = createSessionClaim("fake");
    const starting = sessions.start(adapter, request(), { claim });
    await stopClaimedSession(claim);
    gate.resolve(undefined);
    const session = await starting;
    if (session === undefined) throw new Error("session did not start");
    const events = collect(session);
    await events.done;
    expect(events.seen.at(-1)).toMatchObject({ type: "end", reason: "cancelled" });
    expect(claim.held).toBe(false);
  });

  test("a start that was stopped before it began starts nothing", async () => {
    const adapter = new FakeAdapter();
    const stopped = new AbortController();
    stopped.abort();
    expect(await new AgentSessions().start(adapter, request(), { signal: stopped.signal })).toBeUndefined();
    expect(adapter.starts).toHaveLength(0);
  });

  test("a start that throws releases its claim", async () => {
    const adapter: AgentAdapter = {
      name: "fake",
      start: () => Promise.reject(new Error("boom")),
      resume: () => Promise.reject(new Error("boom")),
    };
    const claim = createSessionClaim("fake");
    await expect(new AgentSessions().start(adapter, request(), { claim })).rejects.toThrow("boom");
    expect(claim.held).toBe(false);
  });
});

describe("the time limits of a session", () => {
  const limits = (wallTimeSecs: number, stallSecs: number): AgentsSettings =>
    settings("fake", { wallTimeSecs, stallSecs });

  async function started(clock: ManualClock, wallTimeSecs: number, stallSecs: number) {
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(wallTimeSecs, stallSecs), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    return { adapter, claim, session, fake, events: collect(session) };
  }

  test("a session stops at its wall time, ends with wall, and releases its claim", async () => {
    const clock = manualClock();
    const { claim, fake, events } = await started(clock, 2, 100);
    fake.text("working");
    await readCount(events.seen, 1);
    clock.advance(1_999);
    expect(fake.running).toBe(true);
    clock.advance(1);
    await events.done;
    expect(events.seen).toEqual([
      { type: "text", text: "working" },
      { type: "end", reason: "wall", sessionId: "fake-1" },
    ]);
    expect(fake.stopCalls).toBe(1);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("each event restarts the stall timer, and silence past it ends with stall", async () => {
    const clock = manualClock();
    const { claim, fake, events } = await started(clock, 100, 5);
    fake.text("one");
    await readCount(events.seen, 1);
    clock.advance(4_000);
    fake.text("two");
    await readCount(events.seen, 2);
    clock.advance(4_000);
    fake.emit({ type: "usage", usage: { inputTokens: 1 } });
    await readCount(events.seen, 3);
    clock.advance(4_999);
    expect(fake.running).toBe(true);
    clock.advance(1);
    await events.done;
    expect(events.seen.map((event) => event.type)).toEqual(["text", "text", "usage", "end"]);
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
    expect(fake.stopCalls).toBe(1);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("an open tool call pauses the stall timer until its end, while the wall timer still runs", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 100, 5);
    fake.emit({ type: "tool-start", id: "t1", name: "bash" });
    await readCount(events.seen, 1);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    fake.emit({ type: "tool-end", id: "t1", name: "bash" });
    await readCount(events.seen, 2);
    clock.advance(4_999);
    expect(fake.running).toBe(true);
    clock.advance(1);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("a tool call open at the wall time still ends at the wall time", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 10, 1);
    fake.emit({ type: "tool-start", id: "t1", name: "bash" });
    await readCount(events.seen, 1);
    clock.advance(10_000);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "wall", sessionId: "fake-1" });
    expect(events.seen.some((event) => event.type === "text")).toBe(false);
  });

  test("a normal end clears the timers and releases the claim before the end is read", async () => {
    const clock = manualClock();
    const { claim, fake, events } = await started(clock, 10, 5);
    fake.text("done");
    fake.end("done");
    await events.done;
    expect(events.seen).toEqual([
      { type: "text", text: "done" },
      { type: "end", reason: "done", sessionId: "fake-1" },
    ]);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("stopping a session without reading its events still releases the claim", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(10, 5), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    await session.stop();
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("the wall timer runs from the start of the session, before its events are read", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    clock.advance(2_000);
    expect(fake.stopped).toBe(true);
    const seen: AgentEvent[] = [];
    for await (const event of session.events) seen.push(event);
    expect(seen).toEqual([{ type: "end", reason: "wall", sessionId: "fake-1" }]);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("leaving the event stream stops the session and releases its claim", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(10, 5), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    const iterator = session.events[Symbol.asyncIterator]();
    fake.text("one");
    const first = await iterator.next();
    expect(first).toEqual({ value: { type: "text", text: "one" }, done: false });
    await iterator.return?.(undefined);
    expect(fake.stopCalls).toBe(1);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("stopping a session from outside ends it cancelled, releases the claim and clears timers", async () => {
    const clock = manualClock();
    const { claim, session, fake, events } = await started(clock, 10, 5);
    await session.stop();
    await events.done;
    expect(events.seen).toEqual([{ type: "end", reason: "cancelled", sessionId: "fake-1" }]);
    expect(fake.stopCalls).toBe(1);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("stop keeps queued events and the adapter's end metadata", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    const iterator = session.events[Symbol.asyncIterator]();
    fake.text("one");
    expect(await iterator.next()).toEqual({ value: { type: "text", text: "one" }, done: false });
    fake.text("two");
    fake.emit({ type: "usage", usage: { inputTokens: 2 } });
    await session.stop();
    expect(await iterator.next()).toEqual({ value: { type: "text", text: "two" }, done: false });
    expect(await iterator.next()).toEqual({
      value: { type: "usage", usage: { inputTokens: 2 } },
      done: false,
    });
    expect(await iterator.next()).toEqual({
      value: { type: "end", reason: "cancelled", sessionId: "fake-1" },
      done: false,
    });
    expect((await iterator.next()).done).toBe(true);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("a wall stop keeps unread events and the adapter's end metadata", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 2, 100);
    fake.text("one");
    await readCount(events.seen, 1);
    fake.text("two");
    fake.emit({ type: "usage", usage: { inputTokens: 3 } });
    clock.advance(2_000);
    await events.done;
    expect(events.seen).toEqual([
      { type: "text", text: "one" },
      { type: "text", text: "two" },
      { type: "usage", usage: { inputTokens: 3 } },
      { type: "end", reason: "wall", sessionId: "fake-1" },
    ]);
  });

  test("a slow reader does not cause a stall, even after the adapter has already finished", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 5), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    const iterator = session.events[Symbol.asyncIterator]();
    fake.text("one");
    expect(await iterator.next()).toEqual({ value: { type: "text", text: "one" }, done: false });
    fake.text("two");
    fake.end("done");
    await clock.when(() => clock.pending === 0);
    clock.advance(20_000);
    expect(fake.stopCalls).toBe(0);
    expect(await iterator.next()).toEqual({ value: { type: "text", text: "two" }, done: false });
    expect(await iterator.next()).toEqual({
      value: { type: "end", reason: "done", sessionId: "fake-1" },
      done: false,
    });
  });

  test("an unread tool call pauses the stall timer", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 5), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    fake.emit({ type: "tool-start", id: "t1", name: "bash" });
    await clock.when(() => clock.clears >= 1);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    fake.emit({ type: "tool-end", id: "t1", name: "bash" });
    fake.end("done");
    const seen: AgentEvent[] = [];
    for await (const event of session.events) seen.push(event);
    expect(seen.at(-1)).toEqual({ type: "end", reason: "done", sessionId: "fake-1" });
    expect(claim.held).toBe(false);
  });

  test("a question waiting for a person pauses the stall timer until it is answered", async () => {
    const clock = manualClock();
    const { fake, session, events } = await started(clock, 100, 5);
    fake.ask({ id: "q1", prompt: "Which branch?", choices: [{ label: "main" }] });
    await readCount(events.seen, 1);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    expect(events.seen.at(-1)?.type).toBe("question");
    expect(await session.answerQuestion("q1", { choices: ["main"] })).toBe(true);
    await clock.when(() => clock.pending === 2);
    clock.advance(5_000);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("trailing text and usage while a question waits do not resume the stall timer", async () => {
    const clock = manualClock();
    const { fake, session, events } = await started(clock, 100, 5);
    fake.ask({ id: "q1", prompt: "Which branch?", choices: [{ label: "main" }] });
    await readCount(events.seen, 1);
    fake.text("still waiting");
    fake.emit({ type: "usage", usage: { inputTokens: 1 } });
    await readCount(events.seen, 3);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    expect(await session.answerQuestion("q1", { choices: ["main"] })).toBe(true);
    clock.advance(5_000);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("a question the agent closes itself lets the stall timer resume", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 100, 5);
    fake.ask({ id: "q1", prompt: "Which branch?", choices: [{ label: "main" }] });
    await readCount(events.seen, 1);
    fake.closeQuestion("q1");
    await readCount(events.seen, 2);
    clock.advance(4_999);
    expect(fake.running).toBe(true);
    clock.advance(1);
    expect(fake.running).toBe(false);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("a tool open across a question keeps the stall timer paused until both are closed", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 100, 5);
    fake.emit({ type: "tool-start", id: "t1", name: "bash" });
    fake.ask({ id: "q1", prompt: "Which branch?", choices: [{ label: "main" }] });
    await readCount(events.seen, 2);
    fake.closeQuestion("q1");
    await readCount(events.seen, 3);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    fake.emit({ type: "tool-end", id: "t1", name: "bash" });
    await readCount(events.seen, 4);
    clock.advance(4_999);
    expect(fake.running).toBe(true);
    clock.advance(1);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("an unrelated tool finishing does not clear a waiting question", async () => {
    const clock = manualClock();
    const { fake, session, events } = await started(clock, 100, 5);
    fake.ask({ id: "q1", prompt: "Which branch?", choices: [{ label: "main" }] });
    fake.emit({ type: "tool-start", id: "t1", name: "bash" });
    fake.emit({ type: "tool-end", id: "t1", name: "bash" });
    await readCount(events.seen, 3);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    expect(await session.answerQuestion("q1", { choices: ["main"] })).toBe(true);
    clock.advance(5_000);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("a late answer to a question the agent already closed clears it even when the adapter refuses it", async () => {
    const clock = manualClock();
    const { fake, session, events } = await started(clock, 100, 5);
    fake.ask({ id: "q1", prompt: "Which branch?" });
    await readCount(events.seen, 1);
    expect(await fake.answerQuestion("q1", { text: "agent resolved it" })).toBe(true);
    expect(await session.answerQuestion("q1", { text: "too late" })).toBe(false);
    expect(clock.pending).toBe(2);
    clock.advance(5_000);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("the stop loop retries rejected stops after a fixed back-off with a stuck line per attempt after the first", async () => {
    const clock = manualClock();
    let calls = 0;
    const control = adapterWithStop("fake", (fake) => {
      calls += 1;
      if (calls <= 2) return Promise.reject(new Error(`stop attempt ${calls} failed`));
      fake.end("cancelled", { usage: { inputTokens: 7 } });
      return Promise.resolve();
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("working");
    await readCount(events.seen, 1);
    clock.advance(2_000);
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(calls).toBe(2);
    expect(events.seen[1]).toEqual({
      type: "stuck",
      message: "the session is stuck stopping (attempt 2)",
    });
    await clock.when(() => clock.pending === 1);
    clock.advance(STOP_RETRY_MS);
    await events.done;
    expect(calls).toBe(3);
    expect(events.seen.filter((event) => event.type === "stuck")).toEqual([
      { type: "stuck", message: "the session is stuck stopping (attempt 2)" },
      { type: "stuck", message: "the session is stuck stopping (attempt 3)" },
    ]);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "wall",
      sessionId: "fake-1",
      usage: { inputTokens: 7 },
    });
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("an end that arrives while the stop loop backs off releases the claim and stops retrying", async () => {
    const clock = manualClock();
    let calls = 0;
    const control = adapterWithStop("fake", () => {
      calls += 1;
      return Promise.reject(new Error("stop failed"));
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("working");
    await readCount(events.seen, 1);
    clock.advance(2_000);
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    fake.end("done", { usage: { inputTokens: 4 } });
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "wall",
      sessionId: "fake-1",
      usage: { inputTokens: 4 },
    });
    expect(clock.pending).toBe(0);
    clock.advance(STOP_RETRY_MS * 3);
    expect(calls).toBe(1);
  });

  test("a stall limit's rejected stop retries after the back-off and ends with stall", async () => {
    const clock = manualClock();
    let calls = 0;
    const control = adapterWithStop("fake", (fake) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("stall stop failed"));
      fake.end("cancelled", { usage: { inputTokens: 6 } });
      return Promise.resolve();
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(10, 2), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("working");
    await readCount(events.seen, 1);
    clock.advance(2_000);
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    await events.done;
    expect(calls).toBe(2);
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "stall",
      sessionId: "fake-1",
      usage: { inputTokens: 6 },
    });
    expect(clock.pending).toBe(0);
  });

  test("outside stop calls join the stop loop and resolve when the adapter ends", async () => {
    const clock = manualClock();
    let calls = 0;
    const control = adapterWithStop("fake", (fake) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("first stop failed"));
      fake.end("cancelled", { usage: { inputTokens: 5 } });
      return Promise.resolve();
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    const stopping = session.stop();
    const again = session.stop();
    let stopped = false;
    void stopping.then(() => {
      stopped = true;
    });
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    expect(stopped).toBe(false);
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(calls).toBe(2);
    await Promise.all([stopping, again]);
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "cancelled",
      sessionId: "fake-1",
      usage: { inputTokens: 5 },
    });
    expect(clock.pending).toBe(0);
  });

  test("wall time passing while an outside stop is in flight does not start another loop", async () => {
    const clock = manualClock();
    let calls = 0;
    let releaseStop: (() => void) | undefined;
    const control = adapterWithStop("fake", () => {
      calls += 1;
      return new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(10, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    const stopping = session.stop();
    expect(calls).toBe(1);
    clock.advance(10_000);
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    expect(clock.pending).toBe(0);
    fake.end("done", { usage: { inputTokens: 12 } });
    await stopping;
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "cancelled",
      sessionId: "fake-1",
      usage: { inputTokens: 12 },
    });
    releaseStop?.();
    await Promise.resolve();
    expect(clock.pending).toBe(0);
  });

  test("a slow stop reports stuck at the retry interval but keeps the claim and delivers its late end", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", (fake) => new Promise<void>((resolve) => {
      clock.setTimeout(() => {
        fake.end("cancelled", { usage: { inputTokens: 9 } });
        resolve();
      }, 1_500);
    }));
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("working");
    await readCount(events.seen, 1);
    clock.advance(2_000);
    clock.advance(1_000);
    await readCount(events.seen, 2);
    expect(events.seen[1]).toEqual({
      type: "stuck",
      message: "the session is stuck stopping (attempt 1)",
    });
    expect(claim.held).toBe(true);
    clock.advance(500);
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "wall",
      sessionId: "fake-1",
      usage: { inputTokens: 9 },
    });
    expect(clock.pending).toBe(0);
  });

  test("an outside stop slower than the retry interval keeps the claim and delivers its late end", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", (fake) => new Promise<void>((resolve) => {
      clock.setTimeout(() => {
        fake.end("cancelled", { usage: { inputTokens: 5 } });
        resolve();
      }, 1_500);
    }));
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    const stopping = session.stop();
    clock.advance(1_000);
    await readCount(events.seen, 2);
    expect(events.seen[1]).toEqual({
      type: "stuck",
      message: "the session is stuck stopping (attempt 1)",
    });
    expect(claim.held).toBe(true);
    clock.advance(500);
    await stopping;
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "cancelled",
      sessionId: "fake-1",
      usage: { inputTokens: 5 },
    });
    expect(clock.pending).toBe(0);
  });

  test("a stop that never settles reports stuck after the retry interval and keeps its claim until an end arrives", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", () => new Promise<void>(() => undefined));
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    clock.advance(2_000);
    expect(claim.held).toBe(true);
    expect(clock.pending).toBe(1);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(events.seen[1]).toEqual({
      type: "stuck",
      message: "the session is stuck stopping (attempt 1)",
    });
    expect(claim.held).toBe(true);
    expect(clock.pending).toBe(0);
    fake.end("done", { usage: { outputTokens: 2 } });
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "wall",
      sessionId: "fake-1",
      usage: { outputTokens: 2 },
    });
    expect(clock.pending).toBe(0);
  });

  test("stop resolves when the adapter ends even if its stop promise never settles", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", (fake) => {
      fake.end("cancelled", { usage: { inputTokens: 3 } });
      return new Promise<void>(() => undefined);
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    await session.stop();
    expect(claim.held).toBe(false);
    await events.done;
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "cancelled",
      sessionId: "fake-1",
      usage: { inputTokens: 3 },
    });
    expect(clock.pending).toBe(0);
  });

  test("leaving the event stream resolves when the adapter ends even if its stop promise never settles", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", (fake) => {
      fake.end("cancelled", { usage: { inputTokens: 2 } });
      return new Promise<void>(() => undefined);
    });
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const iterator = session.events[Symbol.asyncIterator]();
    fake.text("one");
    expect(await iterator.next()).toEqual({ value: { type: "text", text: "one" }, done: false });
    await iterator.return?.(undefined);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("a stream that closes without an end event keeps the claim and starts stopping", async () => {
    const clock = manualClock();
    let calls = 0;
    const adapter: AgentAdapter = {
      name: "fake",
      start: () =>
        Promise.resolve({
          events: (async function* () {
            yield { type: "text", text: "one" };
          })(),
          sendMessage: () => Promise.resolve(false),
          answerQuestion: () => Promise.resolve(false),
          stop: () => {
            calls += 1;
            return new Promise<void>(() => undefined);
          },
        }),
      resume: () => Promise.reject(new Error("not used")),
    };
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const iterator = session.events[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({
      value: { type: "text", text: "one" },
      done: false,
    });
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    expect(await iterator.next()).toEqual({
      value: { type: "stuck", message: "the session is stuck stopping (attempt 1)" },
      done: false,
    });
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    expect(clock.pending).toBe(0);
  });

  test("a stream error while stopping keeps the claim and the stop loop running", async () => {
    const clock = manualClock();
    let calls = 0;
    let failStream: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      failStream = resolve;
    });
    const adapter: AgentAdapter = {
      name: "fake",
      start: () =>
        Promise.resolve({
          events: (async function* () {
            yield { type: "text", text: "one" };
            await gate;
            throw new Error("bad output");
          })(),
          sendMessage: () => Promise.resolve(false),
          answerQuestion: () => Promise.resolve(false),
          stop: () => {
            calls += 1;
            return new Promise<void>(() => undefined);
          },
        }),
      resume: () => Promise.reject(new Error("not used")),
    };
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(1, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const iterator = session.events[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({
      value: { type: "text", text: "one" },
      done: false,
    });
    clock.advance(1_000);
    expect(calls).toBe(1);
    failStream?.();
    await settleMicrotasks();
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    expect(await iterator.next()).toEqual({
      value: { type: "stuck", message: "the session is stuck stopping (attempt 1)" },
      done: false,
    });
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    expect(clock.pending).toBe(0);
  });

  test("a stream error closes the session when stop resolves", async () => {
    const clock = manualClock();
    let calls = 0;
    const adapter: AgentAdapter = {
      name: "fake",
      start: () =>
        Promise.resolve({
          events: (async function* () {
            yield { type: "text", text: "one" };
            throw new Error("bad output");
          })(),
          sendMessage: () => Promise.resolve(false),
          answerQuestion: () => Promise.resolve(false),
          stop: () => {
            calls += 1;
            return Promise.resolve();
          },
        }),
      resume: () => Promise.reject(new Error("not used")),
    };
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const events = collect(session);
    await readCount(events.seen, 1);
    while (calls < 1) await Promise.resolve();
    const stopping = session.stop();
    await stopping;
    await events.done;
    expect(calls).toBe(1);
    expect(claim.held).toBe(false);
    expect(events.seen).toEqual([
      { type: "text", text: "one" },
      {
        type: "end",
        reason: "failed",
        message: "the session stream failed: bad output",
      },
    ]);
    expect(clock.pending).toBe(0);
  });

  test("a stream that ends without an end event then rejects twice and resolves ends failed with two stuck lines", async () => {
    const clock = manualClock();
    let calls = 0;
    const adapter: AgentAdapter = {
      name: "fake",
      start: () =>
        Promise.resolve({
          events: (async function* () {
            yield { type: "text", text: "one" };
          })(),
          sendMessage: () => Promise.resolve(false),
          answerQuestion: () => Promise.resolve(false),
          stop: () => {
            calls += 1;
            if (calls <= 2) return Promise.reject(new Error(`stop attempt ${calls} failed`));
            return Promise.resolve();
          },
        }),
      resume: () => Promise.reject(new Error("not used")),
    };
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    const events = collect(session);
    await readCount(events.seen, 1);
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(calls).toBe(2);
    expect(events.seen[1]).toEqual({
      type: "stuck",
      message: "the session is stuck stopping (attempt 2)",
    });
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    clock.advance(STOP_RETRY_MS);
    await events.done;
    expect(calls).toBe(3);
    expect(claim.held).toBe(false);
    expect(events.seen).toEqual([
      { type: "text", text: "one" },
      { type: "stuck", message: "the session is stuck stopping (attempt 2)" },
      { type: "stuck", message: "the session is stuck stopping (attempt 3)" },
      {
        type: "end",
        reason: "failed",
        message: "the session stream ended without an end event",
      },
    ]);
    expect(clock.pending).toBe(0);
  });

  test("unread stuck lines are capped to the last one with the count of the rest", async () => {
    const clock = manualClock();
    let calls = 0;
    const adapter: AgentAdapter = {
      name: "fake",
      start: () =>
        Promise.resolve({
          events: (async function* () {
            yield { type: "text", text: "one" };
          })(),
          sendMessage: () => Promise.resolve(false),
          answerQuestion: () => Promise.resolve(false),
          stop: () => {
            calls += 1;
            if (calls <= 5) return Promise.reject(new Error(`stop attempt ${calls} failed`));
            return Promise.resolve();
          },
        }),
      resume: () => Promise.reject(new Error("not used")),
    };
    const claim = createSessionClaim("fake");
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    while (calls < 1) await Promise.resolve();
    for (let attempt = 2; attempt <= 5; attempt += 1) {
      await settleMicrotasks();
      await clock.when(() => clock.pending === 1);
      clock.advance(STOP_RETRY_MS);
      while (calls < attempt) await Promise.resolve();
    }
    expect(calls).toBe(5);
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    clock.advance(STOP_RETRY_MS);
    while (calls < 6) await Promise.resolve();
    await settleMicrotasks();
    const seen: AgentEvent[] = [];
    for await (const event of session.events) seen.push(event);
    expect(seen).toEqual([
      { type: "text", text: "one" },
      {
        type: "stuck",
        message:
          "the session is stuck stopping (attempt 6) (+4 earlier stuck lines)",
      },
      {
        type: "end",
        reason: "failed",
        message: "the session stream ended without an end event",
      },
    ]);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });
});
