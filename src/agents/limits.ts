/**
 * How an agent session is held and watched. A claim is what a task holds for
 * its session: one session takes it, and a stop through it reaches that
 * session even while it is still starting. Time limits stop a session that
 * runs too long or prints nothing while no tool call is open. How many
 * sessions run at once is not limited here (ADR 0002 D8).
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

/** A task's hold on its one agent session, released once. */
export interface SessionClaim {
  readonly agent: string;
  readonly held: boolean;
  release(): void;
}

/** Refused when a claim was already handed to a session. */
export class SessionClaimTakenError extends Error {
  constructor() {
    super("the session claim was already handed to a session");
    this.name = new.target.name;
  }
}

interface ClaimState {
  held: boolean;
  taken: boolean;
  stopRequested: boolean;
  stop?: (() => Promise<void>) | undefined;
}

const CLAIM_STATES = new WeakMap<SessionClaim, ClaimState>();

/** A new claim for a session of an agent. */
export function createSessionClaim(agent: string): SessionClaim {
  const state: ClaimState = { held: true, taken: false, stopRequested: false };
  const claim: SessionClaim = {
    agent,
    get held() {
      return state.held;
    },
    release: () => {
      state.held = false;
      state.stop = undefined;
      state.stopRequested = false;
    },
  };
  CLAIM_STATES.set(claim, state);
  return claim;
}

/** True once the claim was handed to a session. */
export function sessionClaimTaken(claim: SessionClaim): boolean {
  return CLAIM_STATES.get(claim)?.taken === true;
}

/** Hands a claim to one session; a second take, or one after its release, is refused. */
export function takeSessionClaim(claim: SessionClaim): boolean {
  const state = CLAIM_STATES.get(claim);
  if (state === undefined || !state.held || state.taken) return false;
  state.taken = true;
  return true;
}

/** Asks the session owning a claim to stop, even before its session is bound. */
export async function stopClaimedSession(claim: SessionClaim): Promise<void> {
  const state = CLAIM_STATES.get(claim);
  if (state === undefined) return;
  const stop = state.stop;
  if (stop !== undefined) {
    await stop();
    return;
  }
  if (state.taken && state.held) state.stopRequested = true;
}

function bindClaimSession(claim: SessionClaim, stop: () => Promise<void>): void {
  const state = CLAIM_STATES.get(claim);
  if (state === undefined) return;
  state.stop = stop;
  if (state.stopRequested) {
    state.stopRequested = false;
    void stop().catch(() => undefined);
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
  /** Called once when the adapter's session has really ended. */
  readonly onFinish?: (() => void) | undefined;
}

/**
 * Wraps a session with its wall and stall limits. The adapter's events are read
 * in the background, so a slow reader does not look like a stall, open tools
 * and unanswered questions pause the stall timer, and every buffered event and
 * the adapter's end event reach the reader, including after a stop. The session
 * has finished only when the adapter's end event (or its stream's end) arrives.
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
  let reported = false;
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
  const reportFinish = (): void => {
    if (reported) return;
    reported = true;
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
    reportFinish();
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
export interface OpenSessionOptions {
  /** A stop before the session starts: none is started. */
  readonly signal?: AbortSignal | undefined;
  readonly clock?: Clock | undefined;
  /** The claim of the task whose session this is; the session takes it. */
  readonly claim?: SessionClaim | undefined;
}

/** What a caller gives when opening any session through `AgentSessions`. */
export interface AgentSessionsOptions {
  readonly settings?: AgentsSettings | undefined;
  readonly clock?: Clock | undefined;
}

/**
 * Starts and resumes sessions under one home's settings: applies the agent's
 * wall and stall limits, and ties the session to the claim of its task.
 */
export class AgentSessions {
  private settings: AgentsSettings;
  private readonly clock: Clock;

  constructor(options: AgentSessionsOptions = {}) {
    this.settings = options.settings ?? emptyAgentsSettings();
    this.clock = options.clock ?? systemClock;
  }

  /** Uses new settings for later starts; a running session keeps its limits. */
  setSettings(settings: AgentsSettings): void {
    this.settings = settings;
  }

  /** The settings in force for one agent. */
  limitsFor(agent: string): AgentSettings {
    return agentSettingsFor(this.settings, agent);
  }

  /** Starts a new session; undefined when it was stopped before. */
  start(
    adapter: AgentAdapter,
    request: AgentStartRequest,
    options: OpenSessionOptions = {},
  ): Promise<AgentSession | undefined> {
    return this.open(adapter.name, () => adapter.start(request), options);
  }

  /** Resumes an earlier session; undefined when it was stopped before. */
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
    const { claim } = options;
    if (claim !== undefined) {
      if (claim.agent !== agent) throw new Error(`the claim is for ${claim.agent}, not ${agent}`);
      if (!takeSessionClaim(claim)) throw new SessionClaimTakenError();
    } else if (options.signal?.aborted === true) {
      return undefined;
    }
    let session: AgentSession;
    try {
      session = await create();
    } catch (error) {
      claim?.release();
      throw error;
    }
    const limits = this.limitsFor(agent);
    const limited = limitSession(session, {
      wallTimeSecs: limits.wallTimeSecs,
      stallSecs: limits.stallSecs,
      clock: options.clock ?? this.clock,
      onFinish: () => claim?.release(),
    });
    if (claim !== undefined) bindClaimSession(claim, () => limited.stop());
    return {
      events: limited.events,
      sendMessage: (text: string): Promise<boolean> => limited.sendMessage(text),
      answerQuestion: (questionId: string, answer) => limited.answerQuestion(questionId, answer),
      stop: (): Promise<void> => limited.stop(),
    };
  }
}
