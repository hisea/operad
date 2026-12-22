/**
 * The messages the host sends while a run goes on. Each steers the agent: pi
 * delivers it after the tool call that is running. It is answered once: taken
 * when the turn has read it, not taken when it never will.
 */

import { messageOf } from "../../platform/support.ts";
import { isCancelled, type PiRun, type PiSession } from "./run.ts";

/** One message, and where its answer goes. */
interface MidRunMessage {
  readonly text: string;
  readonly answer: (taken: boolean) => void;
}

function refuse(messages: MidRunMessage[]): void {
  for (const message of messages.splice(0)) message.answer(false);
}

export class MidRunMessages {
  /** Came before the initial prompt started: they wait here instead of racing it. */
  readonly #early: MidRunMessage[] = [];
  /** Queued in pi, and the run has not read them yet. */
  readonly #unread: MidRunMessage[] = [];
  #promptStarted = false;

  constructor(
    private readonly run: PiRun,
    private readonly session: PiSession,
  ) {}

  /** Takes one message; resolves with whether the running turn read it. */
  send(text: string): Promise<boolean> {
    return new Promise<boolean>((answer) => this.#steer({ text, answer }));
  }

  /** The initial prompt is with the model: what waited for it goes now. */
  promptStarted(): void {
    this.#promptStarted = true;
    for (const message of this.#early.splice(0)) this.#steer(message);
  }

  /** pi starts a user message when the turn reads it, not when it is queued. */
  read(text: string): void {
    const at = this.#unread.findIndex((message) => message.text === text);
    if (at !== -1) this.#unread.splice(at, 1)[0]?.answer(true);
  }

  /** What the run did not read would stay queued for a later prompt: it was not taken. */
  refuseUnread(): void {
    refuse(this.#unread);
  }

  refuseAll(): void {
    refuse(this.#early);
    refuse(this.#unread);
  }

  #drop(message: MidRunMessage): void {
    const at = this.#unread.indexOf(message);
    if (at === -1) return;
    this.#unread.splice(at, 1);
    message.answer(false);
  }

  #steer(message: MidRunMessage): void {
    const { run, session } = this;
    if (!this.#promptStarted) {
      this.#early.push(message);
      return;
    }
    // With no run streaming, `prompt` would start a run of its own; the memory
    // save turn shows nothing, so a message must not go into it either.
    if (run.quiet || isCancelled(run) || !session.isStreaming) {
      message.answer(false);
      return;
    }
    run.io.log("a message from the host is given to pi");
    this.#unread.push(message);
    // This resolves as soon as pi has queued the message, so it is no answer.
    session
      .prompt(message.text, {
        streamingBehavior: "steer",
        expandPromptTemplates: false,
        preflightResult: (disposition) => {
          if (disposition === "queued") return;
          this.#drop(message);
          // The run ended while pi prepared the message: no run is started for it.
          if (disposition === "started") void session.abort();
        },
      })
      .catch((error: unknown) => {
        run.io.log(`a message to pi was not delivered: ${messageOf(error)}`);
        this.#drop(message);
      });
  }
}
