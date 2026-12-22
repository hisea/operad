/** A stand-in agent in the middle of a long command: it takes a message only when the test says so. */

import type { FakeSession } from "../../src/index.ts";

export interface HeldSession {
  /** The messages offered to the session, in their order. */
  readonly texts: readonly string[];
  /** Resolves once this many messages were offered. */
  offered(count: number): Promise<void>;
  /** The agent says whether it took the message at this place. */
  answer(at: number, taken: boolean): void;
}

/** Makes the session hold each message; its end refuses those still open, as every agent's does. */
export function holdMessages(session: FakeSession): HeldSession {
  const texts: string[] = [];
  const answers: ((taken: boolean) => void)[] = [];
  const waiting = new Set<() => void>();
  session.sendMessage = (text) =>
    new Promise<boolean>((resolve) => {
      texts.push(text);
      answers.push(resolve);
      for (const look of [...waiting]) look();
    });
  const emit = session.emit.bind(session);
  session.emit = (event) => {
    emit(event);
    if (event.type === "end") for (const answer of answers) answer(false);
  };
  return {
    texts,
    offered: (count) =>
      new Promise((resolve) => {
        const look = (): void => {
          if (texts.length < count) return;
          waiting.delete(look);
          resolve();
        };
        waiting.add(look);
        look();
      }),
    answer: (at, taken) => {
      const answer = answers[at];
      if (answer === undefined) throw new Error(`no message ${at} was offered`);
      answer(taken);
    },
  };
}
