/**
 * Runs one worker in the adapter's process and exposes it as an AgentSession.
 * The worker writes its old line shapes; line-events.ts turns them into AgentEvent
 * values. This driver puts access and agent questions to the session's answerQuestion, and
 * keeps the stream open until one end event has been delivered. A message sent
 * mid-run resolves with the worker's answer; the run's end or a stop answers
 * false for every one still open.
 */

import type {
  AgentAnswer,
  AgentEvent,
  AgentQuestion,
  AgentSession,
} from "../adapter.ts";
import type { AskQuestionAnswer } from "../access/index.ts";
import { isRecord } from "../../platform/support.ts";
import { isPassingFailureMessage } from "../failures.ts";
import type {
  CallAnswer,
  CallQuestion,
  FormAnswer,
  FormQuestionRequest,
  WorkerIo,
} from "./io.ts";
import { LineReader } from "./line-events.ts";

const ALLOW_CHOICES = new Set([
  "allow",
  "allow_once",
  "allow_always",
  "send_once",
  "allow_target",
  "yes",
]);

class EventStream {
  private readonly queue: AgentEvent[] = [];
  private readonly waiters: Array<(event: AgentEvent | undefined) => void> = [];
  private ended = false;

  push(event: AgentEvent): void {
    if (this.ended) return;
    if (event.type === "end") this.ended = true;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter(event);
    else this.queue.push(event);
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter(undefined);
  }

  async *stream(): AsyncGenerator<AgentEvent> {
    for (;;) {
      const event = this.queue.shift();
      if (event !== undefined) {
        yield event;
        if (event.type === "end") return;
        continue;
      }
      if (this.ended) return;
      const next = await new Promise<AgentEvent | undefined>((resolve) => {
        this.waiters.push(resolve);
      });
      if (next === undefined) return;
      yield next;
      if (next.type === "end") return;
    }
  }
}

interface PendingCall {
  readonly kind: "call";
  readonly resolve: (answer: CallAnswer) => void;
}

interface FormQuestionState {
  readonly id: string;
  readonly originalId: string;
  readonly freeText: boolean;
  readonly hasChoices: boolean;
  answer?: AgentAnswer | undefined;
}

interface PendingForm {
  readonly kind: "form";
  readonly questions: readonly FormQuestionState[];
  readonly resolve: (answer: FormAnswer) => void;
}

type PendingQuestion = PendingCall | PendingForm;

class QuestionBridge {
  private readonly pending = new Map<string, PendingQuestion>();
  private nextId = 1;
  private emit: (event: AgentEvent) => void = () => undefined;

  setEmit(emit: (event: AgentEvent) => void): void {
    this.emit = emit;
  }

  private newId(): string {
    const id = `q${this.nextId}`;
    this.nextId += 1;
    return id;
  }

  ask(call: CallQuestion): Promise<CallAnswer> {
    const id = this.newId();
    const shown = call.shown ?? call.value;
    const prompt =
      call.kind === "command"
        ? `Run this command? ${shown}`
        : `Let ${call.tool ?? "the tool"} use this path? ${shown}`;
    const choices =
      call.outward !== undefined
        ? [{ label: "send_once" }, { label: "reject_once" }]
        : [{ label: "allow_once" }, { label: "reject_once" }];
    this.emit({
      type: "question",
      question: { id, prompt, choices, freeText: true },
    });
    return new Promise<CallAnswer>((resolve) => {
      this.pending.set(id, { kind: "call", resolve });
    });
  }

  askForm(form: FormQuestionRequest): Promise<FormAnswer> {
    if (form.questions.length === 0) return Promise.resolve({ decision: "rejected" });
    const base = this.newId();
    const questions: FormQuestionState[] = [];
    for (const [index, question] of form.questions.entries()) {
      const id = `${base}:${index}`;
      questions.push({
        id,
        originalId: question.id,
        freeText: question.freeText === true,
        hasChoices: (question.choices ?? []).length > 0,
      });
      const prompt =
        question.body !== undefined && question.body.length > 0
          ? `${question.text}\n\n${question.body}`
          : question.text;
      const agentQuestion: AgentQuestion = {
        id,
        prompt,
        ...(question.choices === undefined
          ? {}
          : {
              choices: question.choices.map((choice) => ({
                label: choice.label,
                ...(choice.description === undefined ? {} : { description: choice.description }),
              })),
            }),
        ...(question.multiple === true ? { multiple: true } : {}),
        ...(question.freeText === true ? { freeText: true } : {}),
      };
      this.emit({ type: "question", question: agentQuestion });
    }
    return new Promise<FormAnswer>((resolve) => {
      const pending: PendingForm = { kind: "form", questions, resolve };
      for (const question of questions) this.pending.set(question.id, pending);
    });
  }

  answer(questionId: string, answer: AgentAnswer): boolean {
    const pending = this.pending.get(questionId);
    if (pending === undefined) return false;
    if (pending.kind === "call") {
      this.pending.delete(questionId);
      pending.resolve(this.callAnswer(answer));
      return true;
    }
    const state = pending.questions.find((question) => question.id === questionId);
    if (state === undefined) return false;
    state.answer = answer;
    if (pending.questions.some((question) => question.answer === undefined)) return true;
    for (const question of pending.questions) this.pending.delete(question.id);
    pending.resolve(this.formAnswer(pending.questions));
    return true;
  }

  private callAnswer(answer: AgentAnswer): CallAnswer {
    if (answer.skipped === true) {
      return { decision: "deny", reason: "nobody answered the question" };
    }
    const chosen = answer.choices ?? [];
    if (chosen.some((choice) => ALLOW_CHOICES.has(choice.trim().toLowerCase()))) {
      return { decision: "allow" };
    }
    if (chosen.length === 0 && typeof answer.text === "string") {
      const text = answer.text.trim().toLowerCase();
      if (ALLOW_CHOICES.has(text)) return { decision: "allow" };
    }
    const note = typeof answer.text === "string" && answer.text.trim().length > 0 ? answer.text.trim() : undefined;
    const choice = chosen.find((value) => value.trim().length > 0);
    return {
      decision: "deny",
      reason: note ?? (choice !== undefined ? `a person chose ${choice}` : "a person refused it"),
    };
  }

  private formAnswer(states: readonly FormQuestionState[]): FormAnswer {
    const answers: AskQuestionAnswer[] = [];
    let note: string | undefined;
    for (const state of states) {
      const answer = state.answer;
      if (answer === undefined || answer.skipped === true) {
        answers.push({ id: state.originalId, skipped: true });
        continue;
      }
      const choices = answer.choices;
      const text = typeof answer.text === "string" && answer.text.length > 0 ? answer.text : undefined;
      const noteAnswer = !state.freeText && state.hasChoices && text !== undefined;
      if (noteAnswer) {
        note = note === undefined ? text : `${note}\n${text}`;
      }
      answers.push({
        id: state.originalId,
        ...(choices === undefined ? {} : { choices }),
        ...(text === undefined || noteAnswer ? {} : { text }),
      });
    }
    return {
      decision: "answered",
      answers,
      ...(note === undefined ? {} : { note }),
    };
  }

  close(decision: "stop"): void {
    for (const [id, pending] of [...this.pending.entries()]) {
      this.emit({ type: "question-end", id });
      if (pending.kind === "call") pending.resolve({ decision });
      else pending.resolve({ decision: "stop" });
    }
    this.pending.clear();
  }
}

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
      stream.close();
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
      stream.close();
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
      return Promise.resolve(bridge.answer(questionId, answer));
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
