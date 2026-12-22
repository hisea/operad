/**
 * The session runtime shared by the process adapters: one event stream, the
 * questions a session asks a person, mid-run messages and an idempotent stop.
 */

import type {
  AgentAnswer,
  AgentEvent,
  AgentQuestion,
  AgentSession,
} from "../adapter.ts";
import type { AskQuestion, AskQuestionAnswer, OutwardWrite } from "../access/index.ts";
import { outwardQuestion } from "../access/outward.ts";

/** One call the access profile says must ask a person about. */
export interface CallQuestion {
  readonly kind: "command" | "path";
  readonly value: string;
  readonly tool?: string | undefined;
  readonly shown?: string | undefined;
  readonly session?: string | null | undefined;
  readonly outward?: OutwardWrite | undefined;
}

/** A person's answer to one call question. */
export interface CallAnswer {
  readonly decision: "allow" | "deny" | "stop";
  readonly reason?: string | undefined;
}

/** A form an agent asked a person to fill in. */
export interface FormQuestionRequest {
  readonly questions: readonly AskQuestion[];
  readonly session: string | null;
  /** Refuses one answer with a reason before it is stored; the question stays open. */
  readonly validate?: ((questionId: string, answer: AgentAnswer) => string | undefined) | undefined;
}

/** A person's answer to a form. */
export interface FormAnswer {
  readonly decision: "answered" | "rejected" | "stop";
  readonly answers?: readonly AskQuestionAnswer[] | undefined;
  readonly note?: string | undefined;
}

/** Replaces every secret value in text with `***`. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let masked = text;
  for (const secret of [...secrets].sort((left, right) => right.length - left.length)) {
    if (secret.length === 0) continue;
    masked = masked.split(secret).join("***");
    const escaped = JSON.stringify(secret).slice(1, -1);
    if (escaped !== secret) masked = masked.split(escaped).join("***");
  }
  return masked;
}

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
  readonly validate?: ((questionId: string, answer: AgentAnswer) => string | undefined) | undefined;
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
    if (call.outward !== undefined) {
      const question = outwardQuestion(call.outward);
      this.emit({
        type: "question",
        question: {
          id,
          prompt: question.prompt,
          choices: (question.choices ?? ["send_once", "reject_once"]).map((label) => ({ label })),
          freeText: true,
        },
      });
    } else {
      const prompt =
        call.kind === "command"
          ? `Run this command? ${shown}`
          : `Let ${call.tool ?? "the tool"} use this path? ${shown}`;
      this.emit({
        type: "question",
        question: {
          id,
          prompt,
          choices: [{ label: "allow_once" }, { label: "reject_once" }],
          freeText: true,
        },
      });
    }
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
      const pending: PendingForm = {
        kind: "form",
        questions,
        ...(form.validate === undefined ? {} : { validate: form.validate }),
        resolve,
      };
      for (const question of questions) this.pending.set(question.id, pending);
    });
  }

  answer(questionId: string, answer: AgentAnswer): boolean | string {
    const pending = this.pending.get(questionId);
    if (pending === undefined) return false;
    if (pending.kind === "call") {
      this.pending.delete(questionId);
      pending.resolve(this.callAnswer(answer));
      return true;
    }
    const state = pending.questions.find((question) => question.id === questionId);
    if (state === undefined) return false;
    const problem = pending.validate?.(state.originalId, answer);
    if (problem !== undefined) return problem;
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
    const note =
      typeof answer.text === "string" && answer.text.trim().length > 0
        ? answer.text.trim()
        : undefined;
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

export interface SessionRuntimeOptions {
  /** Whether the session takes mid-run messages; false by default. */
  readonly supportsMessages?: boolean | undefined;
}

/**
 * One session's event stream and question bridge. The adapter emits events
 * through `emit`/`end`, registers the handler for mid-run messages and a stop
 * handler that settles its process.
 */
export class SessionRuntime implements AgentSession {
  readonly events: AsyncIterable<AgentEvent>;
  private readonly stream = new EventStream();
  private readonly bridge = new QuestionBridge();
  private readonly supportsMessages: boolean;
  private readonly controller = new AbortController();
  private handler: ((text: string) => boolean | void | Promise<boolean | void>) | undefined;
  private readonly earlyMessages: Array<{
    readonly text: string;
    readonly resolve: (taken: boolean) => void;
  }> = [];
  private readonly openAnswers = new Set<(taken: boolean) => void>();
  private stopHandler: (() => Promise<void> | void) | undefined;
  private stopRequested = false;
  private stopping: Promise<void> | undefined;
  private ended = false;
  private currentSessionId: string | null = null;

  constructor(options: SessionRuntimeOptions = {}) {
    this.supportsMessages = options.supportsMessages === true;
    this.events = { [Symbol.asyncIterator]: () => this.stream.stream() };
    this.bridge.setEmit((event) => this.emit(event));
  }

  /** True once stop() was called. */
  get stopped(): boolean {
    return this.stopRequested;
  }

  /** Aborts when stop() is called, for adapters that watch it. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Whether an end event was emitted. */
  get finished(): boolean {
    return this.ended;
  }

  /** Takes one event into the stream. */
  emit(event: AgentEvent): void {
    if (this.ended) return;
    if (event.type === "end") {
      this.ended = true;
      this.resolveEarly(false);
      this.refuseOpen();
      this.bridge.close("stop");
      this.stream.push(event);
      this.stream.close();
      return;
    }
    this.stream.push(event);
  }

  /** Emits the one end event of the session. */
  end(
    reason: Extract<AgentEvent, { type: "end" }>["reason"],
    extra: Omit<Extract<AgentEvent, { type: "end" }>, "type" | "reason"> = {},
  ): void {
    if (this.ended) return;
    this.currentSessionId = extra.sessionId ?? this.currentSessionId;
    this.emit({ type: "end", reason, ...extra });
  }

  /** Asks a person about one call. */
  askCall(call: CallQuestion): Promise<CallAnswer> {
    return this.bridge.ask(call);
  }

  /** Asks a person a form. */
  askForm(form: FormQuestionRequest): Promise<FormAnswer> {
    return this.bridge.askForm(form);
  }

  /** Registers the handler for mid-run messages and delivers early ones. */
  setMessageHandler(handler: (text: string) => boolean | void | Promise<boolean | void>): void {
    this.handler = handler;
    if (this.ended || this.stopRequested) {
      this.resolveEarly(false);
      return;
    }
    for (const entry of this.earlyMessages.splice(0)) {
      void this.deliver(entry.text).then(entry.resolve);
    }
  }

  private deliver(text: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const answer = (taken: boolean): void => {
        if (this.openAnswers.delete(answer)) resolve(taken);
      };
      this.openAnswers.add(answer);
      void (async () => {
        try {
          answer((await this.handler?.(text)) !== false);
        } catch {
          answer(false);
        }
      })();
    });
  }

  /** The run is over: a handler that has not answered took nothing. */
  private refuseOpen(): void {
    // After what a handler already answered has been passed on.
    setImmediate(() => {
      for (const answer of [...this.openAnswers]) answer(false);
    });
  }

  private resolveEarly(taken: boolean): void {
    for (const entry of this.earlyMessages.splice(0)) entry.resolve(taken);
  }

  /** Registers what stop() does to settle the adapter's process. */
  setStopHandler(handler: () => Promise<void> | void): void {
    this.stopHandler = handler;
    if (this.stopRequested && this.stopping === undefined) {
      this.stopping = this.runStop();
    }
  }

  sendMessage(text: string): Promise<boolean> {
    if (!this.supportsMessages || this.ended || this.stopRequested) return Promise.resolve(false);
    if (this.handler === undefined) {
      return new Promise<boolean>((resolve) => {
        this.earlyMessages.push({ text, resolve });
      });
    }
    return this.deliver(text);
  }

  async answerQuestion(questionId: string, answer: AgentAnswer): Promise<boolean> {
    if (this.ended || this.stopRequested) return false;
    const outcome = this.bridge.answer(questionId, answer);
    if (typeof outcome === "string") throw new Error(outcome);
    return outcome;
  }

  stop(): Promise<void> {
    if (this.ended) return Promise.resolve();
    if (this.stopping !== undefined) return this.stopping;
    this.stopRequested = true;
    this.resolveEarly(false);
    this.refuseOpen();
    this.bridge.close("stop");
    this.controller.abort();
    this.stopping = this.runStop();
    return this.stopping;
  }

  private async runStop(): Promise<void> {
    if (this.stopHandler !== undefined) {
      try {
        await this.stopHandler();
      } catch {
        // A stop handler that failed still ends the session below.
      }
    }
    if (!this.ended) {
      this.end("cancelled", { sessionId: this.currentSessionId });
    }
  }
}

/** Uses up one-time permissions across the sessions of one adapter. */
export class GrantTracker {
  private readonly used = new Set<string>();
  private readonly callback: ((waitId: string) => Promise<boolean>) | undefined;

  constructor(callback?: ((waitId: string) => boolean | Promise<boolean>) | undefined) {
    this.callback =
      callback === undefined
        ? undefined
        : async (waitId: string): Promise<boolean> => await callback(waitId);
  }

  async use(waitId: string): Promise<boolean> {
    if (this.used.has(waitId)) return false;
    if (this.callback !== undefined) {
      try {
        if (!(await this.callback(waitId))) return false;
      } catch {
        return false;
      }
    }
    this.used.add(waitId);
    return true;
  }
}
