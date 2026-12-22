/**
 * Runs one worker in the adapter's process and exposes it as an AgentSession.
 * The worker writes its old line shapes; line-events.ts turns them into AgentEvent
 * values. This driver puts access and agent questions to the session's answerQuestion, and
 * keeps the stream open until one end event has been delivered. A message sent
 * mid-run resolves with the worker's answer; the run's end or a stop answers
 * false for every one still open.
 */

import type { AgentAnswer, AgentEvent, AgentSession } from "../adapter.ts";
import { isPassingFailureMessage } from "../failures.ts";
import type { WorkerIo } from "./io.ts";
import { EventStream, QuestionBridge } from "../runtime/session.ts";
import { LineReader } from "./line-events.ts";

export interface LocalSessionOptions {
  /** The one-time grants this session's profile passed. */
  readonly grants?: readonly { readonly waitId: string }[] | undefined;
  /** Asks the host to use up a one-time permission; absent falls back to `grants`. */
  readonly useGrant?: ((waitId: string) => Promise<boolean>) | undefined;
  /** Runs the worker; resolves with its exit code. */
  readonly run: (io: WorkerIo<unknown>, cancel: AbortSignal) => Promise<number>;
  /** Cleans up a child process or other resource when the session is stopped. */
  readonly onStop?: (() => Promise<void>) | undefined;
}

export interface LocalSession extends AgentSession {
  /** Resolves when the worker run has fully settled. */
  readonly done: Promise<void>;
}

export function createLocalSession(options: LocalSessionOptions): LocalSession {
  const stream = new EventStream();
  const controller = new AbortController();
  const grants = new Set((options.grants ?? []).map((grant) => grant.waitId));
  let stopRequested = false;
  let stopping: Promise<void> | undefined;
  let ended = false;
  let handler: ((text: string) => Promise<boolean>) | undefined;
  const earlyMessages: { readonly text: string; readonly answer: (taken: boolean) => void }[] = [];
  const openAnswers = new Set<(taken: boolean) => void>();
  // After what is already answered has been passed on: a worker's "taken" may
  // arrive together with the line that ends the run.
  const refuseOpen = (): void => {
    setImmediate(() => {
      earlyMessages.length = 0;
      for (const answer of [...openAnswers]) answer(false);
    });
  };
  const give = (to: (text: string) => Promise<boolean>, text: string, answer: (taken: boolean) => void): void => {
    void to(text).then(answer, () => answer(false));
  };
  const reader = new LineReader();
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const emit = (event: AgentEvent): void => {
    if (ended) return;
    stream.push(event);
    if (event.type === "end") {
      ended = true;
      bridge.close("stop");
      refuseOpen();
    }
  };

  const bridge = new QuestionBridge();
  bridge.setEmit(emit);

  const io: WorkerIo<unknown> = {
    line: (line) => {
      for (const event of reader.read(line, stopRequested)) emit(event);
    },
    log: () => undefined,
    useGrant: (waitId) => {
      if (options.useGrant !== undefined) return options.useGrant(waitId);
      if (!grants.has(waitId)) return Promise.resolve(false);
      grants.delete(waitId);
      return Promise.resolve(true);
    },
    ask: (call) => bridge.ask(call),
    askForm: (form) => bridge.askForm(form),
    onMessage: (next) => {
      handler = next;
      for (const early of earlyMessages.splice(0)) give(next, early.text, early.answer);
    },
  };

  void (async () => {
    try {
      const code = await options.run(io, controller.signal);
      if (!reader.resultSeen && !ended) {
        if (stopRequested) {
          emit({ type: "end", reason: "cancelled", sessionId: reader.sessionId });
        } else {
          emit({
            type: "end",
            reason: "failed",
            sessionId: reader.sessionId,
            message: `the agent ended without a result (exit code ${code})`,
          });
        }
      }
    } catch (error) {
      if (!reader.resultSeen && !ended) {
        const message = error instanceof Error ? error.message : String(error);
        emit({
          type: "end",
          reason: stopRequested ? "cancelled" : "failed",
          sessionId: reader.sessionId,
          ...(stopRequested
            ? {}
            : {
                message,
                ...(isPassingFailureMessage(message) ? { retryable: true } : {}),
              }),
        });
      }
    } finally {
      bridge.close("stop");
      if (!stream.ended) stream.close();
      ended = true;
      resolveDone();
    }
  })();

  return {
    events: { [Symbol.asyncIterator]: () => stream.stream() },
    sendMessage: (text: string): Promise<boolean> => {
      if (ended || stopRequested) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        const answer = (taken: boolean): void => {
          if (openAnswers.delete(answer)) resolve(taken);
        };
        openAnswers.add(answer);
        if (handler !== undefined) give(handler, text, answer);
        else earlyMessages.push({ text, answer });
      });
    },
    answerQuestion: (questionId: string, answer: AgentAnswer): Promise<boolean> => {
      if (ended || stopRequested) return Promise.resolve(false);
      return Promise.resolve(bridge.answer(questionId, answer) === true);
    },
    stop: (): Promise<void> => {
      if (ended) return Promise.resolve();
      if (stopping !== undefined) return stopping;
      stopping = (async () => {
        if (!stopRequested) {
          stopRequested = true;
          refuseOpen();
          bridge.close("stop");
          controller.abort();
        }
        if (options.onStop !== undefined) {
          await options.onStop();
        } else {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            done,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, 100);
            }),
          ]);
          if (timer !== undefined) clearTimeout(timer);
        }
        if (!ended) {
          emit({
            type: "end",
            reason: "cancelled",
            sessionId: reader.sessionId,
            ...(reader.usage === undefined ? {} : { usage: reader.usage }),
          });
          resolveDone();
        }
      })();
      return stopping;
    },
    done,
  };
}

/** A session that never starts its agent and ends failed with `message`. */
export function createRefusedSession(message: string, sessionId: string | null): LocalSession {
  return createLocalSession({
    run: (io) => {
      io.line({ type: "result", result: "failed", sessionId, message });
      return Promise.resolve(1);
    },
  });
}
