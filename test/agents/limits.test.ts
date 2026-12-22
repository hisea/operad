import { describe, expect, test } from "bun:test";
import { manualClock, type ManualClock } from "../manual-clock.ts";
import {
  AgentSessions,
  FakeAdapter,
  SessionClaimTakenError,
  STOP_RETRY_MS,
  createSessionClaim,
  stopClaimedSession,
  type AgentAdapter,
  type AgentEvent,
  type AgentSession,
  type AgentsSettings,
} from "../../src/agents/index.ts";
import type { FakeSession } from "../../src/agents/fake.ts";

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
  stop: (session: FakeSession) => Promise<void>,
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
  /** One session of `adapter` under the two limits; its events are not read yet. */
  async function startWith(adapter: AgentAdapter, clock: ManualClock, wallTimeSecs: number, stallSecs: number) {
    const sessions = new AgentSessions({ settings: settings("fake", { wallTimeSecs, stallSecs }), clock });
    const claim = createSessionClaim("fake");
    const session = await sessions.start(adapter, request(), { claim });
    if (session === undefined) throw new Error("session did not start");
    return { claim, session };
  }

  /** A session of the fake adapter, not read yet. */
  async function unread(clock: ManualClock, wallTimeSecs: number, stallSecs: number) {
    const adapter = new FakeAdapter();
    const run = await startWith(adapter, clock, wallTimeSecs, stallSecs);
    const fake = adapter.lastSession;
    if (fake === undefined) throw new Error("no fake session");
    return { ...run, fake };
  }

  /** A session of the fake adapter whose events are collected as they come. */
  async function started(clock: ManualClock, wallTimeSecs: number, stallSecs: number) {
    const run = await unread(clock, wallTimeSecs, stallSecs);
    return { ...run, events: collect(run.session) };
  }

  /** A session whose stop() is `stop`, with the text "one" already read. */
  async function stoppingWith(
    clock: ManualClock,
    wallTimeSecs: number,
    stallSecs: number,
    stop: (fake: FakeSession) => Promise<void>,
  ) {
    const control = adapterWithStop("fake", stop);
    const run = await startWith(control.adapter, clock, wallTimeSecs, stallSecs);
    const fake = control.fakes[0];
    if (fake === undefined) throw new Error("no fake session");
    const events = collect(run.session);
    fake.text("one");
    await readCount(events.seen, 1);
    return { ...run, fake, events };
  }

  /** A session over a stream and a stop() the test writes itself. */
  function overStream(
    clock: ManualClock,
    wallTimeSecs: number,
    events: () => AsyncGenerator<AgentEvent>,
    stop: () => Promise<void>,
  ) {
    const adapter: AgentAdapter = {
      name: "fake",
      start: () =>
        Promise.resolve({
          events: events(),
          sendMessage: () => Promise.resolve(false),
          answerQuestion: () => Promise.resolve(false),
          stop,
        }),
      resume: () => Promise.reject(new Error("not used")),
    };
    return startWith(adapter, clock, wallTimeSecs, 100);
  }

  async function* oneText(): AsyncGenerator<AgentEvent> {
    yield { type: "text", text: "one" };
  }

  async function expectNext(iterator: AsyncIterator<AgentEvent>, value: AgentEvent): Promise<void> {
    expect(await iterator.next()).toEqual({ value, done: false });
  }

  const never = () => new Promise<void>(() => undefined);
  const stuck = (attempt: number): AgentEvent => ({
    type: "stuck",
    message: `the session is stuck stopping (attempt ${attempt})`,
  });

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
    const { claim, session } = await unread(clock, 10, 5);
    await session.stop();
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("the wall timer runs from the start of the session, before its events are read", async () => {
    const clock = manualClock();
    const { claim, session, fake } = await unread(clock, 2, 100);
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
    const { claim, session, fake } = await unread(clock, 10, 5);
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
    const { claim, session, fake } = await unread(clock, 100, 100);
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
    const { session, fake } = await unread(clock, 100, 5);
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
    const { claim, session, fake } = await unread(clock, 100, 5);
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

  // Each row: what the agent does, the events read meanwhile, and what lets the
  // stall timer run again. Nothing but the wall timer runs while it is held.
  const question = { id: "q1", prompt: "Which branch?", choices: [{ label: "main" }] };
  const toolStart = { type: "tool-start", id: "t1", name: "bash" } as const;
  const toolEnd = { type: "tool-end", id: "t1", name: "bash" } as const;
  const endTool = async (_session: AgentSession, fake: FakeSession) => fake.emit(toolEnd);
  const answer = async (session: AgentSession) => {
    expect(await session.answerQuestion("q1", { choices: ["main"] })).toBe(true);
  };

  test.each([
    {
      name: "an open tool call pauses the stall timer until its end, while the wall timer still runs",
      hold: (fake: FakeSession) => fake.emit(toolStart),
      held: ["tool-start"],
      release: endTool,
    },
    {
      name: "a question waiting for a person pauses the stall timer until it is answered",
      hold: (fake: FakeSession) => fake.ask(question),
      held: ["question"],
      release: answer,
    },
    {
      name: "trailing text and usage while a question waits do not resume the stall timer",
      hold: (fake: FakeSession) => {
        fake.ask(question);
        fake.text("still waiting");
        fake.emit({ type: "usage", usage: { inputTokens: 1 } });
      },
      held: ["question", "text", "usage"],
      release: answer,
    },
    {
      name: "a tool open across a question keeps the stall timer paused until both are closed",
      hold: (fake: FakeSession) => {
        fake.emit(toolStart);
        fake.ask(question);
        fake.closeQuestion("q1");
      },
      held: ["tool-start", "question", "question-end"],
      release: endTool,
    },
    {
      name: "an unrelated tool finishing does not clear a waiting question",
      hold: (fake: FakeSession) => {
        fake.ask(question);
        fake.emit(toolStart);
        fake.emit(toolEnd);
      },
      held: ["question", "tool-start", "tool-end"],
      release: answer,
    },
  ])("$name", async ({ hold, held, release }) => {
    const clock = manualClock();
    const { fake, session, events } = await started(clock, 100, 5);
    hold(fake);
    await readCount(events.seen, held.length);
    clock.advance(20_000);
    expect(fake.running).toBe(true);
    expect(events.seen.map((event) => event.type as string)).toEqual(held);
    await release(session, fake);
    await clock.when(() => clock.pending === 2);
    clock.advance(4_999);
    expect(fake.running).toBe(true);
    clock.advance(1);
    await events.done;
    expect(events.seen.at(-1)).toEqual({ type: "end", reason: "stall", sessionId: "fake-1" });
  });

  test("a question the agent closes itself lets the stall timer resume", async () => {
    const clock = manualClock();
    const { fake, events } = await started(clock, 100, 5);
    fake.ask(question);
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
    const { claim, session, events } = await stoppingWith(clock, 2, 100, (fake) => {
      calls += 1;
      if (calls <= 2) return Promise.reject(new Error(`stop attempt ${calls} failed`));
      fake.end("cancelled", { usage: { inputTokens: 7 } });
      return Promise.resolve();
    });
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
    const { claim, fake, events } = await stoppingWith(clock, 2, 100, () => {
      calls += 1;
      return Promise.reject(new Error("stop failed"));
    });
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
    const { claim, events } = await stoppingWith(clock, 10, 2, (fake) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("stall stop failed"));
      fake.end("cancelled", { usage: { inputTokens: 6 } });
      return Promise.resolve();
    });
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
    const { claim, session, events } = await stoppingWith(clock, 100, 100, (fake) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("first stop failed"));
      fake.end("cancelled", { usage: { inputTokens: 5 } });
      return Promise.resolve();
    });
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
    const { claim, session, fake, events } = await stoppingWith(clock, 10, 100, () => {
      calls += 1;
      return new Promise<void>((resolve) => {
        releaseStop = resolve;
      });
    });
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

  // The stop takes 1,500 ms, past the retry interval. `outside` is a person's
  // stop; without it the wall limit stops the session.
  test.each([
    {
      name: "a slow stop reports stuck at the retry interval but keeps the claim and delivers its late end",
      wallTimeSecs: 2,
      outside: false,
      reason: "wall",
    },
    {
      name: "an outside stop slower than the retry interval keeps the claim and delivers its late end",
      wallTimeSecs: 100,
      outside: true,
      reason: "cancelled",
    },
  ] as const)("$name", async ({ wallTimeSecs, outside, reason }) => {
    const clock = manualClock();
    const slow = (fake: FakeSession) =>
      new Promise<void>((resolve) => {
        clock.setTimeout(() => {
          fake.end("cancelled", { usage: { inputTokens: 9 } });
          resolve();
        }, 1_500);
      });
    const { claim, session, events } = await stoppingWith(clock, wallTimeSecs, 100, slow);
    let stopping: Promise<void> | undefined;
    if (outside) stopping = session.stop();
    else clock.advance(2_000);
    clock.advance(1_000);
    await readCount(events.seen, 2);
    expect(events.seen[1]).toEqual(stuck(1));
    expect(claim.held).toBe(true);
    clock.advance(500);
    await stopping;
    await events.done;
    expect(claim.held).toBe(false);
    expect(events.seen.at(-1)).toEqual({ type: "end", reason, sessionId: "fake-1", usage: { inputTokens: 9 } });
    expect(clock.pending).toBe(0);
  });

  test("a stop that never settles reports stuck after the retry interval and keeps its claim until an end arrives", async () => {
    const clock = manualClock();
    const { claim, session, fake, events } = await stoppingWith(clock, 2, 100, () => new Promise<void>(() => undefined));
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
    const { claim, session, events } = await stoppingWith(clock, 100, 100, (fake) => {
      fake.end("cancelled", { usage: { inputTokens: 3 } });
      return new Promise<void>(() => undefined);
    });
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
      return never();
    });
    const { claim, session } = await startWith(control.adapter, clock, 100, 100);
    const iterator = session.events[Symbol.asyncIterator]();
    control.fakes[0]?.text("one");
    await expectNext(iterator, { type: "text", text: "one" });
    await iterator.return?.(undefined);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });

  test("a stream that closes without an end event keeps the claim and starts stopping", async () => {
    const clock = manualClock();
    let calls = 0;
    const { claim, session } = await overStream(clock, 100, oneText, () => {
      calls += 1;
      return never();
    });
    const iterator = session.events[Symbol.asyncIterator]();
    await expectNext(iterator, { type: "text", text: "one" });
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    await expectNext(iterator, stuck(1));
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
    async function* failsLater(): AsyncGenerator<AgentEvent> {
      yield { type: "text", text: "one" };
      await gate;
      throw new Error("bad output");
    }
    const { claim, session } = await overStream(clock, 1, failsLater, () => {
      calls += 1;
      return never();
    });
    const iterator = session.events[Symbol.asyncIterator]();
    await expectNext(iterator, { type: "text", text: "one" });
    clock.advance(1_000);
    expect(calls).toBe(1);
    failStream?.();
    await settleMicrotasks();
    expect(claim.held).toBe(true);
    clock.advance(STOP_RETRY_MS);
    await expectNext(iterator, stuck(1));
    expect(calls).toBe(1);
    expect(claim.held).toBe(true);
    expect(clock.pending).toBe(0);
  });

  test("a stream error closes the session when stop resolves", async () => {
    const clock = manualClock();
    let calls = 0;
    async function* fails(): AsyncGenerator<AgentEvent> {
      yield { type: "text", text: "one" };
      throw new Error("bad output");
    }
    const { claim, session } = await overStream(clock, 100, fails, () => {
      calls += 1;
      return Promise.resolve();
    });
    const events = collect(session);
    await readCount(events.seen, 1);
    while (calls < 1) await Promise.resolve();
    await session.stop();
    await events.done;
    expect(calls).toBe(1);
    expect(claim.held).toBe(false);
    expect(events.seen).toEqual([
      { type: "text", text: "one" },
      { type: "end", reason: "failed", message: "the session stream failed: bad output" },
    ]);
    expect(clock.pending).toBe(0);
  });

  const endedWithoutEnd: AgentEvent = {
    type: "end",
    reason: "failed",
    message: "the session stream ended without an end event",
  };

  test("a stream that ends without an end event then rejects twice and resolves ends failed with two stuck lines", async () => {
    const clock = manualClock();
    let calls = 0;
    const { claim, session } = await overStream(clock, 100, oneText, () => {
      calls += 1;
      if (calls <= 2) return Promise.reject(new Error(`stop attempt ${calls} failed`));
      return Promise.resolve();
    });
    const events = collect(session);
    await readCount(events.seen, 1);
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    expect(calls).toBe(1);
    clock.advance(STOP_RETRY_MS);
    await readCount(events.seen, 2);
    expect(calls).toBe(2);
    expect(events.seen[1]).toEqual(stuck(2));
    await settleMicrotasks();
    await clock.when(() => clock.pending === 1);
    clock.advance(STOP_RETRY_MS);
    await events.done;
    expect(calls).toBe(3);
    expect(claim.held).toBe(false);
    expect(events.seen).toEqual([{ type: "text", text: "one" }, stuck(2), stuck(3), endedWithoutEnd]);
    expect(clock.pending).toBe(0);
  });

  test("unread stuck lines are capped to the last one with the count of the rest", async () => {
    const clock = manualClock();
    let calls = 0;
    const { claim, session } = await overStream(clock, 100, oneText, () => {
      calls += 1;
      if (calls <= 5) return Promise.reject(new Error(`stop attempt ${calls} failed`));
      return Promise.resolve();
    });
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
      { type: "stuck", message: "the session is stuck stopping (attempt 6) (+4 earlier stuck lines)" },
      endedWithoutEnd,
    ]);
    expect(claim.held).toBe(false);
    expect(clock.pending).toBe(0);
  });
});
