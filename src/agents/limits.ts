/**
 * The limits of agent sessions: how many sessions of each agent may run at
 * once, and how long one may run or stay silent. A session waits for a free
 * place and says in one line why it waits. Time limits stop a session that
 * runs too long or prints nothing while no tool call is open.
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
}

/** One held place, released exactly once. */
export interface AgentPlace {
  readonly agent: string;
  release(): void;
}

interface Waiter {
  readonly agent: string;
  readonly holder?: string | undefined;
  readonly resolve: (place: AgentPlace | undefined) => void;
  readonly signal?: AbortSignal | undefined;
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

  private take(agent: string, holder: string | undefined): AgentPlace | undefined {
    if (this.used(agent) >= this.limitOf(agent)) return undefined;
    const token = this.nextToken;
    this.nextToken += 1;
    let places = this.held.get(agent);
    if (places === undefined) {
      places = new Map();
      this.held.set(agent, places);
    }
    places.set(token, holder);
    let released = false;
    return {
      agent,
      release: () => {
        if (released) return;
        released = true;
        const current = this.held.get(agent);
        if (current === undefined) return;
        current.delete(token);
        if (current.size === 0) this.held.delete(agent);
        this.wake();
      },
    };
  }

  /**
   * Takes a place for an agent, waiting until one is free. The waiter hears
   * one reason line when it starts waiting. An aborted wait resolves undefined.
   */
  acquire(agent: string, options: AcquireOptions = {}): Promise<AgentPlace | undefined> {
    if (options.signal?.aborted === true) return Promise.resolve(undefined);
    const immediate = this.take(agent, options.holder);
    if (immediate !== undefined) return Promise.resolve(immediate);
    options.onWait?.(
      waitingLine(agent, this.used(agent), this.limitOf(agent), this.holders(agent)),
    );
    return new Promise<AgentPlace | undefined>((resolve) => {
      const waiter: Waiter = {
        agent,
        holder: options.holder,
        resolve,
        signal: options.signal,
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
      waiter.resolve(place);
    }
  }
}

/** How long a stop may take before the session reports that it is stuck stopping. */
export const STOP_GRACE_MS = 1_000;

/** The time limits one session is watched under. */
export interface SessionTimeLimits {
  readonly wallTimeSecs: number;
  readonly stallSecs: number;
  readonly clock?: Clock | undefined;
  /** The grace after a stop request before the session reports it is stuck; defaults to STOP_GRACE_MS. */
  readonly stopGraceMs?: number | undefined;
  /** Called once when the adapter's session has really ended and its place may be given back. */
  readonly onFinish?: (() => void) | undefined;
}

/**
 * Wraps a session with its wall and stall limits. The adapter's events are read
 * in the background, so a slow reader does not look like a stall, tool calls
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
  const openQuestions = new Set<string>();
  const graceMs = limits.stopGraceMs ?? STOP_GRACE_MS;
  let wallTimer: unknown;
  let stallTimer: unknown;
  let graceTimer: unknown;
  let wallExpired = false;
  let toolCalls = 0;
  let stoppedFor: "wall" | "stall" | "cancelled" | undefined;
  let stopInFlight: Promise<void> | undefined;
  let stopSucceeded = false;
  let stopError: unknown;
  let finished = false;
  let released = false;
  let streamDone = false;
  let iteratorClosed = false;
  let stuckReported = false;

  const flush = (): void => {
    while (waiters.length > 0 && queue.length > 0) {
      const waiter = waiters.shift();
      const event = queue.shift();
      if (waiter === undefined) break;
      if (event === undefined) {
        waiters.unshift(waiter);
        break;
      }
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
  const clearWallStall = (): void => {
    clearWallTimer();
    clearStallTimer();
  };
  const clearGrace = (): void => {
    if (graceTimer === undefined) return;
    clock.clearTimeout(graceTimer);
    graceTimer = undefined;
  };
  const clearAllTimers = (): void => {
    clearWallStall();
    clearGrace();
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
  const reportStuck = (message: string): void => {
    if (finished || stuckReported) return;
    stuckReported = true;
    pushEvent({
      type: "stuck",
      message: message.replace(/\s+/g, " ").trim(),
    });
  };
  const startGrace = (): void => {
    if (graceTimer !== undefined || finished) return;
    graceTimer = clock.setTimeout(() => {
      graceTimer = undefined;
      if (finished) return;
      reportStuck(`the session is stuck stopping after ${graceMs} ms`);
    }, graceMs);
  };
  const stopUnderlying = (): Promise<void> => {
    if (stopInFlight !== undefined) return stopInFlight;
    if (stopSucceeded) return Promise.resolve();
    let attempt: Promise<void>;
    try {
      attempt = Promise.resolve(session.stop());
    } catch (error) {
      attempt = Promise.reject(error);
    }
    stopInFlight = attempt;
    void attempt.then(
      () => {
        stopSucceeded = true;
        if (stopInFlight === attempt) stopInFlight = undefined;
      },
      () => {
        if (stopInFlight === attempt) stopInFlight = undefined;
      },
    );
    return attempt;
  };
  const startWall = (): void => {
    if (limits.wallTimeSecs <= 0) return;
    wallTimer = clock.setTimeout(() => {
      wallTimer = undefined;
      if (finished) return;
      if (stoppedFor === undefined) {
        beginLimitStop("wall");
        return;
      }
      if (
        (stoppedFor === "stall" || stoppedFor === "wall") &&
        stopInFlight === undefined
      ) {
        requestLimitStop("wall");
        return;
      }
      wallExpired = true;
    }, limits.wallTimeSecs * 1000);
  };
  const resetStall = (): void => {
    clearStallTimer();
    if (
      finished ||
      stoppedFor !== undefined ||
      toolCalls > 0 ||
      openQuestions.size > 0 ||
      limits.stallSecs <= 0
    ) {
      return;
    }
    stallTimer = clock.setTimeout(() => beginLimitStop("stall"), limits.stallSecs * 1000);
  };
  const requestLimitStop = (reason: "wall" | "stall"): void => {
    stoppedFor = reason;
    if (reason === "wall") {
      clearWallStall();
      wallExpired = false;
    } else {
      // The stall stop failed or is running; the wall limit stays armed.
      clearStallTimer();
    }
    stuckReported = false;
    clearGrace();
    startGrace();
    void stopUnderlying().then(
      () => undefined,
      (error: unknown) => {
        if (finished) return;
        stopError = error;
        clearGrace();
        reportStuck(`stopping the session failed: ${messageOf(error)}`);
        if (wallExpired && stoppedFor === "stall") {
          wallExpired = false;
          requestLimitStop("wall");
          return;
        }
        if (stoppedFor === "wall") {
          wallExpired = false;
          clearWallTimer();
          startWall();
        }
      },
    );
  };
  const beginLimitStop = (reason: "wall" | "stall"): void => {
    if (finished || stoppedFor !== undefined) return;
    requestLimitStop(reason);
  };
  const stop = async (): Promise<void> => {
    if (finished) return;
    const first = stoppedFor === undefined;
    if (first) {
      stoppedFor = "cancelled";
      clearStallTimer();
    }
    if (stopInFlight === undefined) {
      stuckReported = false;
      clearGrace();
      startGrace();
    }
    try {
      const attempt = stopUnderlying();
      const outcome = await Promise.race([
        attempt.then(
          () => ({ kind: "stopped" as const }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        ),
        ended.then(() => ({ kind: "ended" as const })),
      ]);
      if (outcome.kind === "ended") return;
      if (outcome.kind === "rejected") throw outcome.error;
      // Let the background pump take an end event the adapter emitted with stop().
      await Promise.resolve();
      await Promise.resolve();
    } catch (error) {
      if (finished) return;
      if (!finished && first) {
        stoppedFor = undefined;
        clearGrace();
        stuckReported = false;
        if (wallExpired) {
          wallExpired = false;
          beginLimitStop("wall");
        } else {
          resetStall();
        }
      }
      throw error;
    }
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

  const pump = async (): Promise<void> => {
    try {
      for (;;) {
        const result = await iterator.next();
        if (finished) break;
        if (result.done) {
          if (stoppedFor !== undefined) {
            finishWith({
              type: "end",
              reason: stoppedFor,
              ...(stopError === undefined
                ? {}
                : { message: `stopping the session failed: ${messageOf(stopError)}` }),
            });
          } else {
            finishWith({
              type: "end",
              reason: "failed",
              message: "the session ended without an end event",
            });
          }
          break;
        }
        const event = result.value;
        if (event.type === "end") {
          const mapped =
            stoppedFor === undefined ? event : { ...event, reason: stoppedFor };
          finishWith(mapped);
          break;
        }
        if (event.type === "tool-start") {
          toolCalls += 1;
          openQuestions.delete(event.id);
        } else if (event.type === "tool-end") {
          toolCalls = Math.max(0, toolCalls - 1);
          openQuestions.delete(event.id);
        } else if (event.type === "question") {
          openQuestions.add(event.question.id);
        }
        resetStall();
        pushEvent(event);
      }
    } catch (error) {
      finishWith({ type: "end", reason: "failed", message: messageOf(error) });
    } finally {
      if (!finished) {
        finishWith({
          type: "end",
          reason: stoppedFor ?? "failed",
          message: "the session ended",
        });
      }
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
          // A stop that failed leaves the place held, as the session may still run.
        }
      }
    }
  })();

  return { events: { [Symbol.asyncIterator]: () => stream }, stop, answerQuestion };
}

/** What a caller may set when opening a session through `AgentSessions`. */
export interface OpenSessionOptions extends AcquireOptions {
  readonly clock?: Clock | undefined;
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
    const place = await this.limiter.acquire(agent, {
      ...(options.holder === undefined ? {} : { holder: options.holder }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(onWait === undefined ? {} : { onWait }),
    });
    if (place === undefined) return undefined;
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
    return {
      events: limited.events,
      sendMessage: (text: string): Promise<boolean> => limited.sendMessage(text),
      answerQuestion: (questionId: string, answer) => limited.answerQuestion(questionId, answer),
      stop: (): Promise<void> => limited.stop(),
    };
  }
}
