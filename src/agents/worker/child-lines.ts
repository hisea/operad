/**
 * The server's side of a worker child's line protocol, wherever the child
 * runs: the child writes JSON lines, some of which are questions; the answers
 * and the person's messages go back to it as lines on its stdin.
 */

import { isRecord } from "../../platform/support.ts";
import type { AskQuestion, OutwardWrite } from "../access/index.ts";
import type { CallAnswer, CallQuestion, FormAnswer, FormQuestionRequest, WorkerIo } from "./io.ts";

function callQuestionOf(record: Record<string, unknown>): CallQuestion | undefined {
  const kind = record["kind"];
  const value = record["value"];
  if ((kind !== "command" && kind !== "path") || typeof value !== "string") return undefined;
  const tool = record["tool"];
  const shown = record["shown"];
  const session = record["session"];
  const outward = record["outward"];
  return {
    kind,
    value,
    ...(typeof tool === "string" ? { tool } : {}),
    ...(typeof shown === "string" ? { shown } : {}),
    ...(typeof session === "string" || session === null ? { session } : {}),
    ...(isRecord(outward) ? { outward: outward as unknown as OutwardWrite } : {}),
  };
}

export interface ChildLines {
  /** Takes a piece of the child's output; whole lines are handled at once. */
  take(text: string): void;
  /** The output ended: what is left is a line, and a message with no answer was not taken. */
  end(): void;
  /** Writes a message for the child and resolves with whether its agent took it. */
  send(text: string): Promise<boolean>;
}

/**
 * Reads the child's lines: a question is put to `io` and answered with a line
 * through `write`; every other line goes to `line`.
 */
export function readChildLines(
  io: WorkerIo<unknown>,
  write: (line: string) => void,
  line: (parsed: Record<string, unknown>) => void,
): ChildLines {
  const unanswered = new Map<number, (taken: boolean) => void>();
  let nextMessage = 1;
  let over = false;
  const handle = (text: string): void => {
    if (text.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    const type = parsed["type"];
    if (type === "message_ack") {
      const id = parsed["id"];
      if (typeof id !== "number") return;
      unanswered.get(id)?.(parsed["taken"] === true);
      unanswered.delete(id);
      return;
    }
    if (type === "grant_use") {
      const id = parsed["id"];
      const waitId = parsed["waitId"];
      if (typeof id !== "number" || typeof waitId !== "string") return;
      void (async () => {
        const used = io.useGrant === undefined ? false : await io.useGrant(waitId);
        write(JSON.stringify({ type: "grant_ack", id, used }));
      })();
      return;
    }
    if (type === "ask_call") {
      const id = parsed["id"];
      if (typeof id !== "number") return;
      const call = callQuestionOf(parsed);
      const ask = io.ask;
      void (async () => {
        const answer: CallAnswer =
          call === undefined || ask === undefined
            ? { decision: "deny", reason: "the host cannot ask" }
            : await ask(call);
        write(JSON.stringify({ type: "ask_ack", id, ...answer }));
      })();
      return;
    }
    if (type === "ask_form") {
      const id = parsed["id"];
      if (typeof id !== "number") return;
      const questions = parsed["questions"];
      const sessionValue = parsed["session"];
      const askForm = io.askForm;
      const form: FormQuestionRequest | undefined =
        Array.isArray(questions) && askForm !== undefined
          ? {
              questions: questions as readonly AskQuestion[],
              session: typeof sessionValue === "string" ? sessionValue : null,
            }
          : undefined;
      void (async () => {
        const answer: FormAnswer =
          form === undefined || askForm === undefined ? { decision: "rejected" } : await askForm(form);
        write(JSON.stringify({ type: "ask_form_ack", id, ...answer }));
      })();
      return;
    }
    if (type === "ask_resolved") return;
    line(parsed);
  };

  let held = "";
  return {
    take(text) {
      held += text;
      for (;;) {
        const newline = held.indexOf("\n");
        if (newline === -1) return;
        const one = held.slice(0, newline);
        held = held.slice(newline + 1);
        handle(one);
      }
    },
    end() {
      const rest = held;
      held = "";
      if (rest.length > 0) handle(rest);
      over = true;
      for (const resolve of unanswered.values()) resolve(false);
      unanswered.clear();
    },
    send(text) {
      if (over) return Promise.resolve(false);
      const id = nextMessage;
      nextMessage += 1;
      return new Promise<boolean>((resolve) => {
        unanswered.set(id, resolve);
        write(JSON.stringify({ type: "message", id, text }));
      });
    },
  };
}
