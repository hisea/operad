/**
 * The shared line and question interface between an adapter session and the
 * claude or pi session runner. The runners write lines; the local session
 * driver turns them into the events of one AgentSession and turns
 * answerQuestion calls into the answers the runner waits for.
 */

import type { AskQuestion, AskQuestionAnswer, OutwardWrite } from "../access/index.ts";

export const EXIT_FAILED = 1;
export const EXIT_INVALID_INPUT = 2;
export const EXIT_CANCELLED = 143;

export interface CallQuestion {
  readonly kind: "command" | "path";
  readonly value: string;
  readonly tool?: string | undefined;
  readonly shown?: string | undefined;
  readonly session?: string | null | undefined;
  readonly outward?: OutwardWrite | undefined;
}

export interface CallAnswer {
  readonly decision: "allow" | "deny" | "stop";
  readonly reason?: string | undefined;
}

export interface FormAnswer {
  readonly decision: "answered" | "rejected" | "stop";
  readonly answers?: readonly AskQuestionAnswer[] | undefined;
  readonly note?: string | undefined;
}

export interface FormQuestionRequest {
  readonly questions: readonly AskQuestion[];
  readonly session: string | null;
}

export interface WorkerIo<TLine = unknown> {
  line(line: TLine): void;
  log(text: string): void;
  useGrant?(waitId: string): Promise<boolean>;
  ask?(call: CallQuestion): Promise<CallAnswer>;
  askForm?(form: FormQuestionRequest): Promise<FormAnswer>;
  onMessage?(handler: (text: string) => void): void;
}

/** The text of a `message` stdin line, or undefined for any other line. */
export function messageText(line: string): string | undefined {
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) return undefined;
    if (Reflect.get(value, "type") !== "message") return undefined;
    const text: unknown = Reflect.get(value, "text");
    return typeof text === "string" ? text : undefined;
  } catch {
    return undefined;
  }
}
