/**
 * The limits of agent sessions: how many sessions of each agent may run at
 * once, and how long one may run or stay silent. A session waits for a free
 * place and says in one line why it waits; one that answers a person in a chat
 * starts at once and is not counted (ADR 0002 D8). Time limits stop a session
 * that runs too long or prints nothing while no tool call is open.
 */

import type { Clock } from "../platform/index.ts";
import { systemClock } from "../platform/index.ts";
import { messageOf } from "../platform/support.ts";
import type {
  AgentAdapter,
  AgentAnswer,
  AgentEvent,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
} from "./adapter.ts";
import {
  agentSettingsFor,
  emptyAgentsSettings,
  type AgentSettings,
  type AgentsSettings,
} from "./settings.ts";

/** Who took a place, for the one-line reason a waiter sees. */
export interface AcquireOptions {
  /** A label for what holds the place, such as a task id. */
  readonly holder?: string | undefined;
  /** Cancels the wait; the acquire resolves undefined. */
  readonly signal?: AbortSignal | undefined;
  /** Receives the one-line reason once when the session starts waiting. */
  readonly onWait?: ((line: string) => void) | undefined;
  /** Called as a session that waited is given its place, before anything else can run. */
  readonly onPlace?: (() => void) | undefined;
  /** A round a person started in a chat: it never waits, and its place is counted nowhere. */
  readonly person?: boolean | undefined;
}

/** One held place, released exactly once. */
export interface AgentPlace {
  readonly agent: string;
  readonly held: boolean;
  release(): void;
}

/** Refused when a place object was already handed to a session. */
export class AgentPlaceTakenError extends Error {
  constructor() {
    super("the agent place was already handed to a session");
    this.name = new.target.name;
  }
}

interface PlaceState {
  readonly agent: string;
  held: boolean;
  claimed: boolean;
  stopRequested: boolean;
  stop?: (() => Promise<void>) | undefined;
}

const PLACE_STATES = new WeakMap<AgentPlace, PlaceState>();
const CLAIMED_PLACES = new WeakSet<AgentPlace>();

/** True once the place object was handed to a session. */
export function agentPlaceClaimed(place: AgentPlace): boolean {
  return CLAIMED_PLACES.has(place) || PLACE_STATES.get(place)?.claimed === true;
}

/** Hands a place object to one session; a second claim is refused. */
export function claimAgentPlace(place: AgentPlace): boolean {
  if (CLAIMED_PLACES.has(place)) return false;
  const state = PLACE_STATES.get(place);
  if (state !== undefined && (!state.held || state.claimed)) return false;
  CLAIMED_PLACES.add(place);
  if (state !== undefined) state.claimed = true;
  return true;
}

/** Asks the session owning a place to stop, even before its session is bound. */
export async function stopAgentPlace(place: AgentPlace): Promise<void> {
  const state = PLACE_STATES.get(place);
  if (state === undefined) return;
  const stop = state.stop;
  if (stop !== undefined) {
    await stop();
    return;
  }
  if (state.claimed && state.held) state.stopRequested = true;
}

function bindAgentPlaceSession(place: AgentPlace, stop: () => Promise<void>): void {
  const state = PLACE_STATES.get(place);
  if (state === undefined) return;
  state.stop = stop;
  if (state.stopRequested) {
    state.stopRequested = false;
    void stop().catch(() => undefined);
  }
}

interface Waiter {
  readonly agent: string;
  readonly holder?: string | undefined;
  readonly resolve: (place: AgentPlace | undefined) => void;
  readonly signal?: AbortSignal | undefined;
  readonly onPlace?: (() => void) | undefined;
  onAbort?: (() => void) | undefined;
  settled: boolean;
}

/** The one-line reason a session waits for a free place. */
export function waitingLine(
  agent: string,
  used: number,
  limit: number,
  holders: readonly string[],
): string {
  const named = holders.map((holder) => holder.replace(/\s+/g, " ").trim()).filter((holder) => holder.length > 0);
  const who = named.length === 0 ? "" : ` (running: ${named.join(", ")})`;
  const noun = limit === 1 ? "session" : "sessions";
  return `waiting for ${agent}: ${used} of ${limit} ${noun} in use${who}`;
}

/** The places one server holds in memory, per agent, with waiting and waking. */
export class AgentLimiter {
  private settings: AgentsSettings;
  private readonly limitsOf: ((agent: string) => AgentSettings) | undefined;
  private readonly held = new Map<string, Map<number, string | undefined>>();
  private readonly waiters: Waiter[] = [];
  private readonly releaseListeners = new Set<() => void>();
  private nextToken = 1;

  constructor(
    options: {
      readonly settings?: AgentsSettings | undefined;
      readonly limitsOf?: ((agent: string) => AgentSettings) | undefined;
    } = {},
  ) {
    this.settings = options.settings ?? emptyAgentsSettings();
    this.limitsOf = options.limitsOf;
  }

  /** Replaces the settings used by later acquires and wakes any waiter with room. */
  setSettings(settings: AgentsSettings): void {
    this.settings = settings;
    this.wake();
  }

  /** Calls `listener` after each place given back; returns how to stop. */
  onRelease(listener: () => void): () => void {
    this.releaseListeners.add(listener);
    return () => void this.releaseListeners.delete(listener);
  }

  /** The settings in force for an agent. */
  settingsFor(agent: string): AgentSettings {
    return this.limitsOf?.(agent) ?? agentSettingsFor(this.settings, agent);
  }

  /** How many sessions of an agent may run at once. */
  limitOf(agent: string): number {
    return this.settingsFor(agent).sessions;
  }

  /** How many sessions of an agent are running now. */
  used(agent: string): number {
    return this.held.get(agent)?.size ?? 0;
  }

  /** How many waiters are waiting for any agent, or for one agent. */
  waiting(agent?: string): number {
    return agent === undefined
      ? this.waiters.length
      : this.waiters.filter((waiter) => waiter.agent === agent).length;
  }

  /** Who currently holds the places of one agent, in the order they took them. */
  holders(agent: string): readonly string[] {
    const places = this.held.get(agent);
    if (places === undefined) return [];
    return [...places.values()].filter((holder): holder is string => holder !== undefined);
  }

  private take(
    agent: string,
    holder: string | undefined,
    force = false,
  ): AgentPlace | undefined {
    if (!force && this.used(agent) >= this.limitOf(agent)) return undefined;
    const token = this.nextToken;
    this.nextToken += 1;
    let places = this.held.get(agent);
    if (places === undefined) {
      places = new Map();
      this.held.set(agent, places);
    }
    places.set(token, holder);
    return this.placeOf(agent, () => {
      const current = this.held.get(agent);
      if (current === undefined || !current.delete(token)) return;
      if (current.size === 0) this.held.delete(agent);
      this.wake();
      for (const listener of this.releaseListeners) listener();
    });
  }

  /** A place object; `givenBack` runs once, when it is released. */
  private placeOf(agent: string, givenBack: () => void): AgentPlace {
    const state: PlaceState = { agent, held: true, claimed: false, stopRequested: false };
    const place: AgentPlace = {
      agent,
      get held() {
        return state.held;
      },
      release: () => {
        if (!state.held) return;
        state.held = false;
        state.stop = undefined;
        state.stopRequested = false;
        givenBack();
      },
    };
    PLACE_STATES.set(place, state);
    return place;
  }

  /** Takes a place for a task already working, even above a lowered limit. */
  restore(agent: string, holder: string): AgentPlace {
    const place = this.take(agent, holder, true);
    if (place === undefined) throw new Error(`could not restore a ${agent} place`);
    return place;
  }

  /** Whether the agent has a free place right now. */
  hasRoom(agent: string): boolean {
    return this.used(agent) < this.limitOf(agent);
  }

  /**
   * Takes a place for an agent now, or returns undefined when it is full. It
   * never waits and reports no wait line; callers that cannot start use it.
   */
  tryAcquire(agent: string, options: Pick<AcquireOptions, "holder" | "signal"> = {}): AgentPlace | undefined {
    if (options.signal?.aborted === true) return undefined;
    return this.take(agent, options.holder);
  }

  /**
   * Takes a place for an agent, waiting until one is free. The waiter hears
   * one reason line when it starts waiting. An aborted wait resolves undefined.
   * A person's round is given a place of its own at once, whatever runs: it is
   * neither used nor held by anyone, so nobody waits for it.
   */
  acquire(agent: string, options: AcquireOptions = {}): Promise<AgentPlace | undefined> {
    const aborted = (): boolean => options.signal?.aborted === true;
    if (aborted()) return Promise.resolve(undefined);
    if (options.person === true) return Promise.resolve(this.placeOf(agent, () => undefined));
    const immediate = this.tryAcquire(agent, options);
    if (immediate !== undefined) return Promise.resolve(immediate);
    options.onWait?.(
      waitingLine(agent, this.used(agent), this.limitOf(agent), this.holders(agent)),
    );
    // Who hears that it waits may end the wait there and then.
    if (aborted()) return Promise.resolve(undefined);
    return new Promise<AgentPlace | undefined>((resolve) => {
      const waiter: Waiter = {
        agent,
        holder: options.holder,
        resolve,
        signal: options.signal,
        onPlace: options.onPlace,
        settled: false,
      };
      if (options.signal !== undefined) {
        const onAbort = (): void => {
          if (waiter.settled) return;
          waiter.settled = true;
          const at = this.waiters.indexOf(waiter);
          if (at >= 0) this.waiters.splice(at, 1);
          resolve(undefined);
        };
        waiter.onAbort = onAbort;
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      this.waiters.push(waiter);
      this.wake();
    });
  }

  private wake(): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.settled) continue;
      const place = this.take(waiter.agent, waiter.holder);
      if (place === undefined) continue;
      waiter.settled = true;
      const at = this.waiters.indexOf(waiter);
      if (at >= 0) this.waiters.splice(at, 1);
      if (waiter.signal !== undefined && waiter.onAbort !== undefined) {
        waiter.signal.removeEventListener("abort", waiter.onAbort);
      }
      waiter.onPlace?.();
      waiter.resolve(place);
    }
  }
}

/** How long the stop loop waits after a rejected stop before trying again. */
export const STOP_RETRY_MS = 1_000;

/** The time limits one session is watched under. */
export interface SessionTimeLimits {
  readonly wallTimeSecs: number;
  readonly stallSecs: number;
  readonly clock?: Clock | undefined;
  /** The fixed back-off after a rejected stop; defaults to STOP_RETRY_MS. */
  readonly stopRetryMs?: number | undefined;
  /** Called once when the adapter's session has really ended and its place may be given back. */
  readonly onFinish?: (() => void) | undefined;
}

/**
 * Wraps a session with its wall and stall limits. The adapter's events are read
 * in the background, so a slow reader does not look like a stall, open tools
 * and unanswered questions pause the stall timer, and every buffered event and
 * the adapter's end event reach the reader, including after a stop. A place is
 * released only when the adapter's end event (or its stream's end) arrives.
 */
export function limitSession(session: AgentSession, limits: SessionTimeLimits): AgentSession {
  const clock = limits.clock ?? systemClock;
  const watched = watchEvents(session, limits, clock);
  return {
    events: watched.events,
    sendMessage: (text: string): Promise<boolean> => session.sendMessage(text),
    answerQuestion: watched.answerQuestion,
    stop: watched.stop,
  };
}

function watchEvents(
  session: AgentSession,
  limits: SessionTimeLimits,
  clock: Clock,
): {
  readonly events: AsyncIterable<AgentEvent>;
  readonly stop: () => Promise<void>;
  readonly answerQuestion: (questionId: string, answer: AgentAnswer) => Promise<boolean>;
} {
  const iterator = session.events[Symbol.asyncIterator]();
  const queue: AgentEvent[] = [];
  const waiters: ((event: AgentEvent | undefined) => void)[] = [];
  let resolveEnded: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const openTools = new Set<string>();
  const openQuestions = new Set<string>();
  const retryMs = limits.stopRetryMs ?? STOP_RETRY_MS;
  let wallTimer: unknown;
  let stallTimer: unknown;
  let retryTimer: unknown;
  let hangTimer: unknown;
  let stoppedFor: "wall" | "stall" | "cancelled" | "failed" | undefined;
  let stopLoopStarted = false;
  let stopAttempts = 0;
  let streamLost = false;
  let streamLossMessage = "the session stream ended without an end event";
  let suppressedStuck = 0;
  let finished = false;
  let released = false;
  let streamDone = false;
  let iteratorClosed = false;

  const flush = (): void => {
    while (waiters.length > 0 && queue.length > 0) {
      const waiter = waiters.shift();
      const event = queue.shift();
      if (waiter === undefined) break;
      if (event === undefined) {
        waiters.unshift(waiter);
        break;
      }
      if (event.type === "stuck") suppressedStuck = 0;
      waiter(event);
    }
    if (streamDone && queue.length === 0) {
      for (const waiter of waiters.splice(0)) waiter(undefined);
    }
  };
  const pushEvent = (event: AgentEvent): void => {
    queue.push(event);
    flush();
  };
  const pushStuck = (message: string): void => {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (queue[index]?.type !== "stuck") continue;
      queue.splice(index, 1);
      suppressedStuck += 1;
    }
    queue.push({
      type: "stuck",
      message:
        suppressedStuck === 0
          ? message
          : `${message} (+${suppressedStuck} earlier stuck lines)`,
    });
    flush();
  };
  const releasePlace = (): void => {
    if (released) return;
    released = true;
    limits.onFinish?.();
  };
  const clearStallTimer = (): void => {
    if (stallTimer === undefined) return;
    clock.clearTimeout(stallTimer);
    stallTimer = undefined;
  };
  const clearWallTimer = (): void => {
    if (wallTimer === undefined) return;
    clock.clearTimeout(wallTimer);
    wallTimer = undefined;
  };
  const clearRetryTimer = (): void => {
    if (retryTimer === undefined) return;
    clock.clearTimeout(retryTimer);
    retryTimer = undefined;
  };
  const clearHangTimer = (): void => {
    if (hangTimer === undefined) return;
    clock.clearTimeout(hangTimer);
    hangTimer = undefined;
  };
  const clearAllTimers = (): void => {
    clearWallTimer();
    clearStallTimer();
    clearRetryTimer();
    clearHangTimer();
  };
  const closeIterator = (): void => {
    if (iteratorClosed) return;
    iteratorClosed = true;
    const returned = iterator.return?.();
    if (returned !== undefined) void returned.catch(() => undefined);
  };
  const finishWith = (event: Extract<AgentEvent, { type: "end" }>): void => {
    if (finished) return;
    finished = true;
    clearAllTimers();
    streamDone = true;
    pushEvent(event);
    releasePlace();
    closeIterator();
    resolveEnded();
  };
  const waitRetry = (): Promise<void> =>
    new Promise<void>((resolve) => {
      retryTimer = clock.setTimeout(() => {
        retryTimer = undefined;
        resolve();
      }, retryMs);
    });
  const runStopLoop = async (): Promise<void> => {
    for (;;) {
      if (finished) return;
      stopAttempts += 1;
      if (stopAttempts > 1) {
        pushStuck(`the session is stuck stopping (attempt ${stopAttempts})`);
      } else {
        hangTimer = clock.setTimeout(() => {
          hangTimer = undefined;
          if (finished) return;
          pushStuck(`the session is stuck stopping (attempt ${stopAttempts})`);
        }, retryMs);
      }
      let attempt: Promise<void>;
      try {
        attempt = Promise.resolve(session.stop());
      } catch (error) {
        attempt = Promise.reject(error);
      }
      const outcome = await Promise.race([
        attempt.then(
          () => ({ kind: "settled" as const }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        ),
        ended.then(() => ({ kind: "ended" as const })),
      ]);
      clearHangTimer();
      if (finished || outcome.kind === "ended") return;
      if (outcome.kind !== "rejected") {
        // The stop call returned, but its end event may still be in the pump.
        await Promise.resolve();
        await Promise.resolve();
        if (finished) return;
        if (streamLost) {
          finishWith({
            type: "end",
            reason: stoppedFor ?? "failed",
            message: streamLossMessage,
          });
          return;
        }
      }
      await Promise.race([waitRetry(), ended]);
      if (finished) return;
    }
  };
  const startStopLoop = (): void => {
    if (stopLoopStarted) return;
    stopLoopStarted = true;
    void runStopLoop();
  };
  const startStopping = (reason: "wall" | "stall" | "cancelled" | "failed"): void => {
    if (finished || stoppedFor !== undefined) return;
    stoppedFor = reason;
    clearWallTimer();
    clearStallTimer();
    startStopLoop();
  };
  const startWall = (): void => {
    if (limits.wallTimeSecs <= 0) return;
    wallTimer = clock.setTimeout(() => {
      wallTimer = undefined;
      if (!finished) startStopping("wall");
    }, limits.wallTimeSecs * 1000);
  };
  const resetStall = (): void => {
    clearStallTimer();
    if (
      finished ||
      stoppedFor !== undefined ||
      openTools.size > 0 ||
      openQuestions.size > 0 ||
      limits.stallSecs <= 0
    ) {
      return;
    }
    stallTimer = clock.setTimeout(() => {
      stallTimer = undefined;
      if (!finished) startStopping("stall");
    }, limits.stallSecs * 1000);
  };
  const stop = async (): Promise<void> => {
    if (finished) return;
    startStopping("cancelled");
    await ended;
  };
  const answerQuestion = async (questionId: string, answer: AgentAnswer): Promise<boolean> => {
    const known = openQuestions.has(questionId);
    const answered = await session.answerQuestion(questionId, answer);
    if (known) {
      openQuestions.delete(questionId);
      resetStall();
    }
    return answered;
  };

  const markStreamLost = (error: unknown): void => {
    if (finished || streamLost) return;
    streamLost = true;
    if (error !== undefined) {
      streamLossMessage = `the session stream failed: ${messageOf(error)}`;
    } else {
      streamLossMessage = "the session stream ended without an end event";
    }
    if (stoppedFor === undefined) startStopping("failed");
  };
  const pump = async (): Promise<void> => {
    try {
      for (;;) {
        let result: IteratorResult<AgentEvent>;
        try {
          result = await iterator.next();
        } catch (error) {
          markStreamLost(error);
          return;
        }
        if (finished) return;
        if (result.done) {
          markStreamLost(undefined);
          return;
        }
        const event = result.value;
        if (event.type === "end") {
          const mapped =
            stoppedFor === undefined ? event : { ...event, reason: stoppedFor };
          finishWith(mapped);
          return;
        }
        if (event.type === "tool-start") {
          openTools.add(event.id);
        } else if (event.type === "tool-end") {
          openTools.delete(event.id);
        } else if (event.type === "question") {
          openQuestions.add(event.question.id);
        } else if (event.type === "question-end") {
          openQuestions.delete(event.id);
        }
        resetStall();
        pushEvent(event);
      }
    } catch (error) {
      markStreamLost(error);
    }
  };

  startWall();
  resetStall();
  void pump();

  const stream = (async function* (): AsyncGenerator<AgentEvent> {
    try {
      for (;;) {
        const event = queue.shift();
        if (event !== undefined) {
          if (event.type === "stuck") suppressedStuck = 0;
          yield event;
          if (event.type === "end") return;
          continue;
        }
        if (streamDone) return;
        const next = await new Promise<AgentEvent | undefined>((resolve) => {
          waiters.push(resolve);
        });
        if (next === undefined) return;
        yield next;
        if (next.type === "end") return;
      }
    } finally {
      if (!streamDone) {
        try {
          await stop();
        } catch {
          // The stop loop keeps trying until the adapter's end event arrives.
        }
      }
    }
  })();

  return { events: { [Symbol.asyncIterator]: () => stream }, stop, answerQuestion };
}

/** What a caller may set when opening a session through `AgentSessions`. */
export interface OpenSessionOptions extends AcquireOptions {
  readonly clock?: Clock | undefined;
  /** A place already taken by a task; this session takes ownership of it. */
  readonly place?: AgentPlace | undefined;
}

/** What a caller gives when opening any session through `AgentSessions`. */
export interface AgentSessionsOptions {
  readonly settings?: AgentsSettings | undefined;
  readonly limiter?: AgentLimiter | undefined;
  readonly clock?: Clock | undefined;
  readonly onWait?: ((line: string) => void) | undefined;
}

/**
 * Starts and resumes sessions through one home's limits: waits for a free
 * place of the adapter's agent, applies that agent's wall and stall limits,
 * and gives the place back when the session ends.
 */
export class AgentSessions {
  readonly limiter: AgentLimiter;
  private settings: AgentsSettings;
  private readonly clock: Clock;
  private readonly onWait: ((line: string) => void) | undefined;

  constructor(options: AgentSessionsOptions = {}) {
    this.settings = options.settings ?? emptyAgentsSettings();
    this.limiter = options.limiter ?? new AgentLimiter({ settings: this.settings });
    this.clock = options.clock ?? systemClock;
    this.onWait = options.onWait;
  }

  /** Uses new settings for later starts; a running session keeps its place. */
  setSettings(settings: AgentsSettings): void {
    this.settings = settings;
    this.limiter.setSettings(settings);
  }

  /** The time limits in force for one agent. */
  limitsFor(agent: string): AgentSettings {
    return agentSettingsFor(this.settings, agent);
  }

  /** Starts a new session after waiting for a free place of its agent. */
  start(
    adapter: AgentAdapter,
    request: AgentStartRequest,
    options: OpenSessionOptions = {},
  ): Promise<AgentSession | undefined> {
    return this.open(adapter.name, () => adapter.start(request), options);
  }

  /** Resumes an earlier session after waiting for a free place of its agent. */
  resume(
    adapter: AgentAdapter,
    request: AgentResumeRequest,
    options: OpenSessionOptions = {},
  ): Promise<AgentSession | undefined> {
    return this.open(adapter.name, () => adapter.resume(request), options);
  }

  private async open(
    agent: string,
    create: () => Promise<AgentSession>,
    options: OpenSessionOptions,
  ): Promise<AgentSession | undefined> {
    const onWait = options.onWait ?? this.onWait;
    let place: AgentPlace | undefined;
    if (options.place !== undefined) {
      if (options.place.agent !== agent) {
        throw new Error(`the place is for ${options.place.agent}, not ${agent}`);
      }
      if (!claimAgentPlace(options.place)) throw new AgentPlaceTakenError();
      place = options.place;
    } else {
      place = await this.limiter.acquire(agent, {
        ...(options.holder === undefined ? {} : { holder: options.holder }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(onWait === undefined ? {} : { onWait }),
        ...(options.onPlace === undefined ? {} : { onPlace: options.onPlace }),
        ...(options.person === undefined ? {} : { person: options.person }),
      });
      if (place === undefined) return undefined;
    }
    let session: AgentSession;
    try {
      session = await create();
    } catch (error) {
      place.release();
      throw error;
    }
    const limits = this.limitsFor(agent);
    const limited = limitSession(session, {
      wallTimeSecs: limits.wallTimeSecs,
      stallSecs: limits.stallSecs,
      clock: options.clock ?? this.clock,
      onFinish: () => place.release(),
    });
    bindAgentPlaceSession(place, () => limited.stop());
    return {
      events: limited.events,
      sendMessage: (text: string): Promise<boolean> => limited.sendMessage(text),
      answerQuestion: (questionId: string, answer) => limited.answerQuestion(questionId, answer),
      stop: (): Promise<void> => limited.stop(),
    };
  }
}
