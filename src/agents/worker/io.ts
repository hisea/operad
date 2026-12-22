/**
 * The shared line and question interface between an adapter session and the
 * claude or pi session runner. The runners write lines; the local session
 * driver turns them into the events of one AgentSession and turns
 * answerQuestion calls into the answers the runner waits for.
 */

import type { AgentAnswer } from "../adapter.ts";
import type { AskQuestion, AskQuestionAnswer, OutwardWrite } from "../access/index.ts";

export const EXIT_FAILED = 1;
export const EXIT_INVALID_INPUT = 2;
export const EXIT_CANCELLED = 143;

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

/** A person's answer to a form. */
export interface FormAnswer {
  readonly decision: "answered" | "rejected" | "stop";
  readonly answers?: readonly AskQuestionAnswer[] | undefined;
  readonly note?: string | undefined;
}

/** A form an agent asked a person to fill in. */
export interface FormQuestionRequest {
  readonly questions: readonly AskQuestion[];
  readonly session: string | null;
  /** Refuses one answer with a reason before it is stored; the question stays open. */
  readonly validate?: ((questionId: string, answer: AgentAnswer) => string | undefined) | undefined;
}

export interface WorkerIo<TLine = unknown> {
  line(line: TLine): void;
  log(text: string): void;
  useGrant?(waitId: string): Promise<boolean>;
  ask?(call: CallQuestion): Promise<CallAnswer>;
  askForm?(form: FormQuestionRequest): Promise<FormAnswer>;
  /**
   * Registers what takes a message sent mid-run. The handler answers for each
   * one: true once the agent's SDK has taken it into the running turn, false
   * when it refused it or the turn ended without reading it.
   */
  onMessage?(handler: (text: string) => Promise<boolean>): void;
}

/**
 * The id and text of a `message` stdin line, or undefined for any other line.
 * The child answers each with a `message_ack` line that carries the id and
 * whether the message was taken.
 */
export function readMessageLine(line: string): { readonly id: number; readonly text: string } | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return undefined;
    if (Reflect.get(value, "type") !== "message") return undefined;
    const id: unknown = Reflect.get(value, "id");
    const text: unknown = Reflect.get(value, "text");
    return typeof id === "number" && typeof text === "string" ? { id, text } : undefined;
  } catch {
    return undefined;
  }
}
