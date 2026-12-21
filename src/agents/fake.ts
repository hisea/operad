/**
 * A fake adapter for tests. It starts no process: the test drives its sessions
 * event by event, reads what was sent, and ends or stops them when it wants.
 */

import type {
  AgentAdapter,
  AgentAnswer,
  AgentCompaction,
  AgentEvent,
  AgentQuestion,
  AgentResumeRequest,
  AgentSession,
  AgentStartRequest,
  AgentUsage,
} from "./adapter.ts";

/** What a fake adapter may be told. */
export interface FakeAdapterOptions {
  readonly name?: string | undefined;
  /** Whether its sessions take mid-run messages; true by default. */
  readonly supportsMessages?: boolean | undefined;
}

/** One session of the fake adapter, controlled by the test. */
export class FakeSession implements AgentSession {
  readonly id: string;
  readonly request: AgentStartRequest | AgentResumeRequest;
  readonly messages: string[] = [];
  readonly answers: { readonly questionId: string; readonly answer: AgentAnswer }[] = [];
  stopCalls = 0;
  private readonly supportsMessages: boolean;
  private readonly queue: AgentEvent[] = [];
  private readonly waiters: ((event: AgentEvent | undefined) => void)[] = [];
  private readonly openQuestions = new Set<string>();
  private ended = false;

  constructor(
    id: string,
    request: AgentStartRequest | AgentResumeRequest,
    supportsMessages = true,
  ) {
    this.id = id;
    this.request = request;
    this.supportsMessages = supportsMessages;
  }

  /** Whether an end event has been emitted. */
  get finished(): boolean {
    return this.ended;
  }

  /** Whether the session can still take events and messages. */
  get running(): boolean {
    return !this.ended;
  }

  /** Whether an end event was emitted with reason cancelled. */
  get stopped(): boolean {
    return this.stopCalls > 0;
  }

  /** One question the session asked and nobody answered or closed yet. */
  openQuestionIds(): readonly string[] {
    return [...this.openQuestions];
  }

  /** Pushes one event into the stream. An event after the end is an error. */
  emit(event: AgentEvent): void {
    if (this.ended) throw new Error("the fake session already ended");
    if (event.type === "question") this.openQuestions.add(event.question.id);
    if (event.type === "question-end") this.openQuestions.delete(event.id);
    this.queue.push(event);
    if (event.type === "end") {
      this.ended = true;
      this.openQuestions.clear();
    }
    this.flush();
  }

  /** Emits a text chunk. */
  text(text: string): void {
    this.emit({ type: "text", text });
  }

  /** Emits a question the person must answer. */
  ask(question: AgentQuestion): void {
    this.emit({ type: "question", question });
  }

  /** Emits question-end: the agent resolved or timed out its own question. */
  closeQuestion(id: string): void {
    this.emit({ type: "question-end", id });
  }

  /** Ends the session with its id when the end event names none. */
  end(
    reason: Extract<AgentEvent, { type: "end" }>["reason"] = "done",
    extra: {
      readonly sessionId?: string | null | undefined;
      readonly message?: string | undefined;
      readonly usage?: AgentUsage | undefined;
      readonly retryable?: boolean | undefined;
      readonly compaction?: AgentCompaction | undefined;
    } = {},
  ): void {
    const sessionId = extra.sessionId === undefined ? this.id : extra.sessionId;
    this.emit({
      type: "end",
      reason,
      sessionId,
      ...(extra.message === undefined ? {} : { message: extra.message }),
      ...(extra.usage === undefined ? {} : { usage: extra.usage }),
      ...(extra.retryable === true ? { retryable: true } : {}),
      ...(extra.compaction === undefined ? {} : { compaction: extra.compaction }),
    });
  }

  private flush(): void {
    while (this.waiters.length > 0 && this.queue.length > 0) {
      const waiter = this.waiters.shift();
      const event = this.queue.shift();
      if (waiter === undefined) break;
      if (event === undefined) {
        this.waiters.unshift(waiter);
        break;
      }
      waiter(event);
    }
    if (this.queue.length === 0 && this.ended) {
      for (const waiter of this.waiters.splice(0)) waiter(undefined);
    }
  }

  private async *stream(): AsyncGenerator<AgentEvent> {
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

  get events(): AsyncIterable<AgentEvent> {
    return this.stream();
  }

  sendMessage(text: string): Promise<boolean> {
    if (!this.supportsMessages || this.ended) return Promise.resolve(false);
    this.messages.push(text);
    return Promise.resolve(true);
  }

  answerQuestion(questionId: string, answer: AgentAnswer): Promise<boolean> {
    if (this.ended || !this.openQuestions.has(questionId)) return Promise.resolve(false);
    this.openQuestions.delete(questionId);
    this.answers.push({ questionId, answer });
    return Promise.resolve(true);
  }

  stop(): Promise<void> {
    this.stopCalls += 1;
    if (!this.ended) this.end("cancelled");
    return Promise.resolve();
  }
}

/** A fake adapter that records every start and resume call. */
export class FakeAdapter implements AgentAdapter {
  readonly name: string;
  readonly starts: AgentStartRequest[] = [];
  readonly resumes: AgentResumeRequest[] = [];
  readonly sessions: FakeSession[] = [];
  private readonly supportsMessages: boolean;
  private nextId = 1;

  constructor(options: FakeAdapterOptions | string = {}) {
    const given = typeof options === "string" ? { name: options } : options;
    this.name = given.name ?? "fake";
    this.supportsMessages = given.supportsMessages ?? true;
  }

  start(request: AgentStartRequest): Promise<AgentSession> {
    this.starts.push(request);
    const session = new FakeSession(`fake-${this.nextId}`, request, this.supportsMessages);
    this.nextId += 1;
    this.sessions.push(session);
    return Promise.resolve(session);
  }

  resume(request: AgentResumeRequest): Promise<AgentSession> {
    this.resumes.push(request);
    const session = new FakeSession(request.sessionId, request, this.supportsMessages);
    this.sessions.push(session);
    return Promise.resolve(session);
  }

  /** The latest session this adapter made. */
  get lastSession(): FakeSession | undefined {
    return this.sessions.at(-1);
  }
}
