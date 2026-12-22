import { describe, expect, test } from "bun:test";
import { manualClock, type ManualClock } from "../manual-clock.ts";
import {
  AgentLimiter,
  AgentSessions,
  FakeAdapter,
  STOP_RETRY_MS,
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type AgentsSettings,
} from "../../src/agents/index.ts";

const CWD = "/work/project";
const ACCESS = { level: "edits" as const };

function settings(
  agent: string,
  limits: Partial<{ sessions: number; wallTimeSecs: number; stallSecs: number }> = {},
): AgentsSettings {
  return {
    agents: {
      [agent]: {
        sessions: limits.sessions ?? 1,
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

describe("the count of sessions at once", () => {
  test("takes places up to the agent's limit and makes the next session wait with one reason line", async () => {
    const limiter = new AgentLimiter({ settings: settings("fake", { sessions: 2 }) });
    const first = await limiter.acquire("fake", { holder: "T-1" });
    const second = await limiter.acquire("fake", { holder: "T-2" });
    expect(limiter.used("fake")).toBe(2);
    expect(limiter.holders("fake")).toEqual(["T-1", "T-2"]);
    const reasons: string[] = [];
    const third = limiter.acquire("fake", {
      holder: "T-3",
      onWait: (line) => reasons.push(line),
    });
    expect(limiter.waiting("fake")).toBe(1);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toBe("waiting for fake: 2 of 2 sessions in use (running: T-1, T-2)");
    expect(reasons[0]?.includes("\n")).toBe(false);

    first?.release();
    const got = await third;
    expect(limiter.used("fake")).toBe(2);
    expect(limiter.waiting("fake")).toBe(0);
    expect(reasons).toHaveLength(1);
    second?.release();
    got?.release();
    expect(limiter.used("fake")).toBe(0);
  });

  test("a released place is taken by the waiter in order, and a place is released once", async () => {
    const limiter = new AgentLimiter({ settings: settings("fake") });
    const held = await limiter.acquire("fake");
    const order: string[] = [];
    const one = limiter.acquire("fake").then((place) => {
      order.push("one");
      return place;
    });
    const two = limiter.acquire("fake").then((place) => {
      order.push("two");
      return place;
    });
    await Promise.resolve();
    expect(order).toEqual([]);
    held?.release();
    held?.release();
    const first = await one;
    expect(order).toEqual(["one"]);
    first?.release();
    const second = await two;
    expect(order).toEqual(["one", "two"]);
    second?.release();
    expect(limiter.used("fake")).toBe(0);
  });

  test("agents have separate counts, and a settings change wakes a waiter that now has room", async () => {
    const limiter = new AgentLimiter({ settings: settings("fake") });
    const a = await limiter.acquire("fake");
    const b = await limiter.acquire("other");
    expect(limiter.used("fake")).toBe(1);
    expect(limiter.used("other")).toBe(1);
    const waiting = limiter.acquire("fake");
    limiter.setSettings(settings("fake", { sessions: 2 }));
    const second = await waiting;
    expect(limiter.used("fake")).toBe(2);
    a?.release();
    b?.release();
    second?.release();
  });

  test("a wait ends undefined when its signal aborts, and a pre-aborted wait takes nothing", async () => {
    const limiter = new AgentLimiter({ settings: settings("fake") });
    const held = await limiter.acquire("fake");
    const controller = new AbortController();
    const reasons: string[] = [];
    const waiting = limiter.acquire("fake", {
      signal: controller.signal,
      onWait: (line) => reasons.push(line),
    });
    expect(reasons).toHaveLength(1);
    controller.abort();
    expect(await waiting).toBeUndefined();
    expect(limiter.waiting()).toBe(0);

    const before = new AbortController();
    before.abort();
    const reasonsBefore: string[] = [];
    expect(
      await limiter.acquire("fake", {
        signal: before.signal,
        onWait: (line) => reasonsBefore.push(line),
      }),
    ).toBeUndefined();
    expect(reasonsBefore).toEqual([]);
    held?.release();
    expect(limiter.used("fake")).toBe(0);
  });
});

describe("a round a person started", () => {
  test("is given a place at once when all are taken, counts nowhere, and gives none back to a waiter", async () => {
    const limiter = new AgentLimiter({ settings: settings("fake") });
    // Work taken up again after a restart is counted as before.
    const task = limiter.restore("fake", "T-1");
    const released: string[] = [];
    limiter.onRelease(() => released.push("release"));
    const reasons: string[] = [];
    const heard: string[] = [];
    const next = limiter.acquire("fake", { holder: "T-2", onWait: (line) => reasons.push(line), onPlace: () => heard.push("T-2") });
    const person = await limiter.acquire("fake", { holder: "bot-ada", person: true, onWait: (line) => reasons.push(line) });
    expect(person?.held).toBe(true);
    expect(limiter.used("fake")).toBe(1);
    expect(limiter.holders("fake")).toEqual(["T-1"]);
    expect(reasons).toEqual(["waiting for fake: 1 of 1 session in use (running: T-1)"]);
    person?.release();
    expect(person?.held).toBe(false);
    expect([limiter.waiting("fake"), released, heard]).toEqual([1, [], []]);
    task.release();
    // Told as the place is given, before the waiter itself goes on.
    expect(heard).toEqual(["T-2"]);
    (await next)?.release();
    expect(released).toEqual(["release", "release"]);
  });

  test("a wait ended by who hears that it waits takes nothing", async () => {
    const limiter = new AgentLimiter({ settings: settings("fake") });
    const held = await limiter.acquire("fake");
    const controller = new AbortController();
    expect(await limiter.acquire("fake", { signal: controller.signal, onWait: () => controller.abort() })).toBeUndefined();
    expect(limiter.waiting("fake")).toBe(0);
    held?.release();
    expect(limiter.used("fake")).toBe(0);
  });
});

describe("a session waits for a free place through AgentSessions", () => {
  test("the second start waits until the first session ends, then starts, and abort cancels the wait", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions({ settings: settings("fake", { sessions: 1 }), clock });
    const first = await sessions.start(adapter, request());
    if (first === undefined) throw new Error("the first session did not start");
    const firstEvents = collect(first);
    const reasons: string[] = [];
    const secondPromise = sessions.start(adapter, request(), {
      holder: "T-2",
      onWait: (line) => reasons.push(line),
    });
    await Promise.resolve();
    expect(adapter.starts).toHaveLength(1);
    expect(reasons).toEqual(["waiting for fake: 1 of 1 session in use"]);

    const abort = new AbortController();
    const aborted = sessions.start(adapter, request(), { signal: abort.signal });
    abort.abort();
    expect(await aborted).toBeUndefined();

    const firstFake = adapter.sessions[0];
    if (firstFake === undefined) throw new Error("no first fake session");
    firstFake.end("done");
    await firstEvents.done;
    const second = await secondPromise;
    expect(adapter.starts).toHaveLength(2);
    expect(sessions.limiter.used("fake")).toBe(1);
    if (second === undefined) throw new Error("the second session did not start");
    const secondEvents = collect(second);
    const secondFake = adapter.sessions[1];
    if (secondFake === undefined) throw new Error("no second fake session");
    secondFake.end("done");
    await secondEvents.done;
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("a start that throws gives its place back", async () => {
    const adapter: AgentAdapter = {
      name: "fake",
      start: () => Promise.reject(new Error("boom")),
      resume: () => Promise.reject(new Error("boom")),
    };
    const sessions = new AgentSessions({ settings: settings("fake") });
    await expect(sessions.start(adapter, request())).rejects.toThrow("boom");
    expect(sessions.limiter.used("fake")).toBe(0);
  });
});

describe("the time limits of a session", () => {
  const limits = (wallTimeSecs: number, stallSecs: number): AgentsSettings =>
    settings("fake", { sessions: 1, wallTimeSecs, stallSecs });

  async function started(clock: ManualClock, wallTimeSecs: number, stallSecs: number) {
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions({ settings: limits(wallTimeSecs, stallSecs), clock });
    const session = await sessions.start(adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    return { adapter, sessions, session, fake, events: collect(session) };
  }

  test("a session stops at its wall time, ends with wall, and gives its place back", async () => {
    const clock = manualClock();
    const { sessions, fake, events } = await started(clock, 2, 100);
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
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("each event restarts the stall timer, and silence past it ends with stall", async () => {
    const clock = manualClock();
    const { sessions, fake, events } = await started(clock, 100, 5);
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
    expect(sessions.limiter.used("fake")).toBe(0);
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

  test("a normal end clears the timers and releases the place before the end is read", async () => {
    const clock = manualClock();
    const { sessions, fake, events } = await started(clock, 10, 5);
    fake.text("done");
    fake.end("done");
    await events.done;
    expect(events.seen).toEqual([
      { type: "text", text: "done" },
      { type: "end", reason: "done", sessionId: "fake-1" },
    ]);
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("stopping a session without reading its events still gives the place back", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions({ settings: limits(10, 5), clock });
    const session = await sessions.start(adapter, request());
    if (session === undefined) throw new Error("session did not start");
    await session.stop();
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("the wall timer runs from the start of the session, before its events are read", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    clock.advance(2_000);
    expect(fake.stopped).toBe(true);
    const seen: AgentEvent[] = [];
    for await (const event of session.events) seen.push(event);
    expect(seen).toEqual([{ type: "end", reason: "wall", sessionId: "fake-1" }]);
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("leaving the event stream stops the session and gives its place back", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions({ settings: limits(10, 5), clock });
    const session = await sessions.start(adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    const iterator = session.events[Symbol.asyncIterator]();
    fake.text("one");
    const first = await iterator.next();
    expect(first).toEqual({ value: { type: "text", text: "one" }, done: false });
    await iterator.return?.(undefined);
    expect(fake.stopCalls).toBe(1);
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("stopping a session from outside ends it cancelled, releases the place and clears timers", async () => {
    const clock = manualClock();
    const { sessions, session, fake, events } = await started(clock, 10, 5);
    await session.stop();
    await events.done;
    expect(events.seen).toEqual([{ type: "end", reason: "cancelled", sessionId: "fake-1" }]);
    expect(fake.stopCalls).toBe(1);
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("stop keeps queued events and the adapter's end metadata", async () => {
    const clock = manualClock();
    const adapter = new FakeAdapter();
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(100, 5), clock });
    const session = await sessions.start(adapter, request());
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
    const sessions = new AgentSessions({ settings: limits(100, 5), clock });
    const session = await sessions.start(adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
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
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("an end that arrives while the stop loop backs off releases the place and stops retrying", async () => {
    const clock = manualClock();
    let calls = 0;
    const control = adapterWithStop("fake", () => {
      calls += 1;
      return Promise.reject(new Error("stop failed"));
    });
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(10, 2), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
    clock.advance(STOP_RETRY_MS);
    await events.done;
    expect(calls).toBe(2);
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(calls).toBe(2);
    await Promise.all([stopping, again]);
    await events.done;
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(10, 100), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
    expect(clock.pending).toBe(0);
    fake.end("done", { usage: { inputTokens: 12 } });
    await stopping;
    await events.done;
    expect(sessions.limiter.used("fake")).toBe(0);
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

  test("a slow stop reports stuck at the retry interval but keeps the place and delivers its late end", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", (fake) => new Promise<void>((resolve) => {
      clock.setTimeout(() => {
        fake.end("cancelled", { usage: { inputTokens: 9 } });
        resolve();
      }, 1_500);
    }));
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
    clock.advance(500);
    await events.done;
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "wall",
      sessionId: "fake-1",
      usage: { inputTokens: 9 },
    });
    expect(clock.pending).toBe(0);
  });

  test("an outside stop slower than the retry interval keeps the place and delivers its late end", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", (fake) => new Promise<void>((resolve) => {
      clock.setTimeout(() => {
        fake.end("cancelled", { usage: { inputTokens: 5 } });
        resolve();
      }, 1_500);
    }));
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
    clock.advance(500);
    await stopping;
    await events.done;
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(events.seen.at(-1)).toEqual({
      type: "end",
      reason: "cancelled",
      sessionId: "fake-1",
      usage: { inputTokens: 5 },
    });
    expect(clock.pending).toBe(0);
  });

  test("a stop that never settles reports stuck after the retry interval and keeps its place until an end arrives", async () => {
    const clock = manualClock();
    const control = adapterWithStop("fake", () => new Promise<void>(() => undefined));
    const sessions = new AgentSessions({ settings: limits(2, 100), clock });
    const session = await sessions.start(control.adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    clock.advance(2_000);
    expect(sessions.limiter.used("fake")).toBe(1);
    expect(clock.pending).toBe(1);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(events.seen[1]).toEqual({
      type: "stuck",
      message: "the session is stuck stopping (attempt 1)",
    });
    expect(sessions.limiter.used("fake")).toBe(1);
    expect(clock.pending).toBe(0);
    fake.end("done", { usage: { outputTokens: 2 } });
    await events.done;
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(session);
    fake.text("one");
    await readCount(events.seen, 1);
    await session.stop();
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(control.adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const iterator = session.events[Symbol.asyncIterator]();
    fake.text("one");
    expect(await iterator.next()).toEqual({ value: { type: "text", text: "one" }, done: false });
    await iterator.return?.(undefined);
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });

  test("a stream that closes without an end event keeps the place and starts stopping", async () => {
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const iterator = session.events[Symbol.asyncIterator]();
    expect(await iterator.next()).toEqual({
      value: { type: "text", text: "one" },
      done: false,
    });
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    expect(sessions.limiter.used("fake")).toBe(1);
    clock.advance(STOP_RETRY_MS);
    expect(await iterator.next()).toEqual({
      value: { type: "stuck", message: "the session is stuck stopping (attempt 1)" },
      done: false,
    });
    expect(calls).toBe(1);
    expect(sessions.limiter.used("fake")).toBe(1);
    expect(clock.pending).toBe(0);
  });

  test("a stream error while stopping keeps the place and the stop loop running", async () => {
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
    const sessions = new AgentSessions({ settings: limits(1, 100), clock });
    const session = await sessions.start(adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(1);
    clock.advance(STOP_RETRY_MS);
    expect(await iterator.next()).toEqual({
      value: { type: "stuck", message: "the session is stuck stopping (attempt 1)" },
      done: false,
    });
    expect(calls).toBe(1);
    expect(sessions.limiter.used("fake")).toBe(1);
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request());
    if (session === undefined) throw new Error("session did not start");
    const events = collect(session);
    await readCount(events.seen, 1);
    while (calls < 1) await Promise.resolve();
    const stopping = session.stop();
    await stopping;
    await events.done;
    expect(calls).toBe(1);
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(0);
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
    const sessions = new AgentSessions({ settings: limits(100, 100), clock });
    const session = await sessions.start(adapter, request());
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
    expect(sessions.limiter.used("fake")).toBe(0);
    expect(clock.pending).toBe(0);
  });
});
