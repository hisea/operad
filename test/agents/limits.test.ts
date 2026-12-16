import { describe, expect, test } from "bun:test";
import { manualClock, type ManualClock } from "../manual-clock.ts";
import {
  AgentLimiter,
  AgentSessions,
  FakeAdapter,
  type AgentAdapter,
  type AgentEvent,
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
      { type: "end", reason: "wall" },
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
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall" });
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
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall" });
  });

  test("a tool call open at the wall time still ends at the wall time", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 10, 1);
    fake.emit({ type: "tool-start", id: "t1", name: "bash" });
    await readCount(events.seen, 1);
    clock.advance(10_000);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "wall" });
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
    expect(seen).toEqual([{ type: "end", reason: "wall" }]);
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
});
