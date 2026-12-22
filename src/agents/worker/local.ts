/**
 * Runs one worker in the adapter's process and exposes it as an AgentSession.
 * The worker writes its old line shapes; this driver turns them into AgentEvent
 * values, puts access and agent questions to the session's answerQuestion, and
 * keeps the stream open until one end event has been delivered. A message sent
 * mid-run resolves with the worker's answer; the run's end or a stop answers
 * false for every one still open.
 */

import type {
  AgentAnswer,
  AgentCompaction,
  AgentEvent,
  AgentModelError,
  AgentQuestion,
  AgentSession,
  AgentUsage,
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

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function usageOf(value: unknown): AgentUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = finiteNumber(value["input"]);
  const output = finiteNumber(value["output"]);
  const cacheRead = finiteNumber(value["cache_read"]);
  const cacheWrite = finiteNumber(value["cache_write"]);
  const inputTokens = input !== undefined ? input : finiteNumber(value["input_tokens"]);
  const outputTokens = output !== undefined ? output : finiteNumber(value["output_tokens"]);
  const cacheReadTokens = cacheRead !== undefined ? cacheRead : finiteNumber(value["cache_read_input_tokens"]);
  const cacheWriteTokens = cacheWrite !== undefined ? cacheWrite : finiteNumber(value["cache_creation_input_tokens"]);
  const usage: AgentUsage = {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
  };
  return Object.keys(usage).length === 0 ? undefined : usage;
}

function modelErrorOf(value: unknown): AgentModelError | undefined {
  if (!isRecord(value) || value["kind"] !== "usage_limit") return undefined;
  const message = value["message"];
  if (typeof message !== "string") return undefined;
  const rateLimitType = value["rateLimitType"];
  const resetsAt = value["resetsAt"];
  const retryAfter = value["retry_after_secs"];
  const reportedAt = value["reported_at"];
  return {
    kind: "usage_limit",
    message,
    rateLimitType: typeof rateLimitType === "string" ? rateLimitType : null,
    resetsAt: typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt : null,
    retry_after_secs:
      typeof retryAfter === "number" && Number.isFinite(retryAfter) ? retryAfter : null,
    reported_at: typeof reportedAt === "number" && Number.isFinite(reportedAt) ? reportedAt : null,
  };
}

function addUsage(current: AgentUsage | undefined, next: AgentUsage): AgentUsage {
  const add = (left: number | undefined, right: number | undefined): number | undefined =>
    left === undefined && right === undefined ? undefined : (left ?? 0) + (right ?? 0);
  const inputTokens = add(current?.inputTokens, next.inputTokens);
  const outputTokens = add(current?.outputTokens, next.outputTokens);
  const cacheReadTokens = add(current?.cacheReadTokens, next.cacheReadTokens);
  const cacheWriteTokens = add(current?.cacheWriteTokens, next.cacheWriteTokens);
  const costMicros =
    typeof next.costMicros === "number"
      ? (typeof current?.costMicros === "number" ? current.costMicros : 0) + next.costMicros
      : current?.costMicros;
  const contextUsed = next.contextUsed ?? current?.contextUsed;
  const contextWindow = next.contextWindow ?? current?.contextWindow;
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(costMicros === undefined ? {} : { costMicros }),
    ...(contextUsed === undefined ? {} : { contextUsed }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
}

function hasTokenCounts(usage: AgentUsage): boolean {
  return (
    usage.inputTokens !== undefined ||
    usage.outputTokens !== undefined ||
    usage.cacheReadTokens !== undefined ||
    usage.cacheWriteTokens !== undefined
  );
}

function compactionOf(value: unknown): AgentCompaction | undefined {
  if (!isRecord(value)) return undefined;
  const reason = value["reason"];
  const before = finiteNumber(value["before"]);
  if ((reason !== "threshold" && reason !== "manual") || before === undefined) return undefined;
  const after = finiteNumber(value["after"]);
  return {
    reason,
    before,
    ...(after === undefined ? {} : { after }),
    flushed: value["flushed"] === true,
  };
}

function resultUsage(value: unknown): AgentUsage {
  if (!isRecord(value)) return {};
  const base = usageOf(value["usage"]) ?? {};
  const cost = value["cost"];
  const costMicros = isRecord(cost)
    ? finiteNumber(cost["micros"]) ?? null
    : cost === null
      ? null
      : undefined;
  const costIncomplete = isRecord(cost) && cost["incomplete"] === true ? (true as const) : undefined;
  const context = isRecord(value["context"]) ? value["context"] : undefined;
  const contextUsed = context === undefined ? undefined : finiteNumber(context["used"]);
  const contextWindow = context === undefined ? undefined : finiteNumber(context["window"]);
  return {
    ...base,
    ...(costMicros === undefined ? {} : { costMicros }),
    ...(costIncomplete === undefined ? {} : { costIncomplete }),
    ...(contextUsed === undefined ? {} : { contextUsed }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
  };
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
  let sessionId: string | null = null;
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
  let textSoFar = "";
  let thinkingSoFar = "";
  let anyText = false;
  let usageSoFar: AgentUsage | undefined;
  let resultSeen = false;
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const emit = (event: AgentEvent): void => {
    if (ended) return;
    if (event.type === "text") anyText = true;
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

  const emitLine = (line: unknown): void => {
    if (!isRecord(line)) return;
    const type = line["type"];
    if (typeof type !== "string") return;
    switch (type) {
      case "text_delta": {
        const text = line["text"];
        if (typeof text === "string" && text.length > 0) {
          textSoFar += text;
          emit({ type: "text", text });
        }
        return;
      }
      case "text_end": {
        const text = line["text"];
        if (typeof text !== "string" || text.length === 0) return;
        if (text.startsWith(textSoFar)) {
          const rest = text.slice(textSoFar.length);
          if (rest.length > 0) {
            textSoFar = text;
            emit({ type: "text", text: rest });
          }
          return;
        }
        if (textSoFar.length === 0) {
          textSoFar = text;
          emit({ type: "text", text });
        }
        return;
      }
      case "thinking_delta": {
        const text = line["text"];
        if (typeof text === "string" && text.length > 0) {
          thinkingSoFar += text;
          emit({ type: "thinking", text });
        }
        return;
      }
      case "thinking_end": {
        // The full text of one block: only what its increments left out is new.
        const text = line["text"];
        const seen = thinkingSoFar;
        thinkingSoFar = "";
        if (typeof text !== "string" || !text.startsWith(seen)) return;
        const rest = text.slice(seen.length);
        if (rest.length > 0) emit({ type: "thinking", text: rest });
        return;
      }
      case "log":
      case "blocked":
      case "tool_output":
      case "agent_settled":
        return;
      case "retry_start": {
        const attempt = finiteNumber(line["attempt"]);
        const maxAttempts = finiteNumber(line["maxAttempts"]);
        const delayMs = finiteNumber(line["delayMs"]);
        const reason = line["reason"];
        if (attempt === undefined || maxAttempts === undefined || delayMs === undefined) return;
        emit({
          type: "retry-start",
          attempt,
          maxAttempts,
          delayMs,
          reason: typeof reason === "string" ? reason : "the model request failed",
        });
        return;
      }
      case "retry_end":
        emit({ type: "retry-end", success: line["success"] === true });
        return;
      case "rate_limit": {
        const status = line["status"];
        if (typeof status !== "string") return;
        const rateLimitType = line["rateLimitType"];
        const resetsAt = finiteNumber(line["resetsAt"]);
        emit({
          type: "rate-limit",
          status,
          rateLimitType: typeof rateLimitType === "string" ? rateLimitType : null,
          resetsAt: resetsAt === undefined ? null : resetsAt,
        });
        return;
      }
      case "session": {
        const id = line["sessionId"];
        if (typeof id === "string") sessionId = id;
        return;
      }
      case "message_end": {
        const usage = usageOf(line["usage"]);
        if (usage !== undefined) {
          usageSoFar = addUsage(usageSoFar, usage);
          emit({ type: "usage", usage });
        }
        textSoFar = "";
        thinkingSoFar = "";
        return;
      }
      case "tool_execution_start": {
        const id = line["toolCallId"];
        const name = line["toolName"];
        if (typeof id !== "string" || typeof name !== "string") return;
        const summary = line["input"];
        emit({
          type: "tool-start",
          id,
          name,
          ...(typeof summary === "string" ? { summary } : {}),
        });
        return;
      }
      case "tool_execution_end": {
        const id = line["toolCallId"];
        if (typeof id !== "string") return;
        const name = line["toolName"];
        const isError = line["isError"] === true;
        const error = line["error"];
        const durationMs = finiteNumber(line["durationMs"]);
        emit({
          type: "tool-end",
          id,
          ...(typeof name === "string" ? { name } : {}),
          ...(isError ? { error: typeof error === "string" ? error : "failed" } : {}),
          ...(durationMs === undefined ? {} : { durationMs }),
        });
        return;
      }
      case "result": {
        resultSeen = true;
        const finalMessage = line["finalMessage"];
        if (!anyText && typeof finalMessage === "string" && finalMessage.trim().length > 0) {
          emit({ type: "text", text: finalMessage });
        }
        const rawName = line["result"];
        let reason: "done" | "failed" | "cancelled" =
          rawName === "done" ? "done" : rawName === "cancelled" ? "cancelled" : "failed";
        if (stopRequested) reason = "cancelled";
        const resultId = line["sessionId"];
        if (typeof resultId === "string") sessionId = resultId;
        const message = line["message"];
        const retryable = line["retryable"] === true;
        const signInCommand = line["signInCommand"];
        const modelError = modelErrorOf(line["modelError"]);
        const compaction = compactionOf(line["compaction"]);
        const fromResult = resultUsage(line);
        const usage =
          reason === "cancelled" && !hasTokenCounts(fromResult) && usageSoFar !== undefined
            ? { ...usageSoFar, ...fromResult }
            : fromResult;
        emit({
          type: "end",
          reason,
          sessionId: typeof resultId === "string" ? resultId : sessionId,
          ...(typeof message === "string" ? { message } : {}),
          usage,
          ...(reason === "failed" && retryable ? { retryable: true } : {}),
          ...(typeof signInCommand === "string" && signInCommand.length > 0 ? { signInCommand } : {}),
          ...(modelError === undefined ? {} : { modelError }),
          ...(compaction === undefined ? {} : { compaction }),
        });
        return;
      }
      default:
        return;
    }
  };

  const io: WorkerIo<unknown> = {
    line: (line) => emitLine(line),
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
      if (!resultSeen && !ended) {
        if (stopRequested) {
          emit({ type: "end", reason: "cancelled", sessionId });
        } else {
          emit({
            type: "end",
            reason: "failed",
            sessionId,
            message: `the agent ended without a result (exit code ${code})`,
          });
        }
      }
    } catch (error) {
      if (!resultSeen && !ended) {
        const message = error instanceof Error ? error.message : String(error);
        emit({
          type: "end",
          reason: stopRequested ? "cancelled" : "failed",
          sessionId,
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
            sessionId,
            ...(usageSoFar === undefined ? {} : { usage: usageSoFar }),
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
