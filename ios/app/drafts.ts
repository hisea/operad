// What a person has half-written, kept by the app and not by a page: an answer
// to a question stays when the question's item changes in the Inbox, and when
// its page is left and opened again. A draft ends with its question (answered
// or no longer asked) and with the server it was written for.
import { signal } from "nsh";

export interface QuestionDraft {
  readonly text: string;
  readonly picked: readonly string[];
}

const EMPTY: QuestionDraft = { text: "", picked: [] };

export class QuestionDrafts {
  private readonly held = signal<ReadonlyMap<string, QuestionDraft>>(new Map());

  private key(chat: string, question: string): string {
    return `${chat}\u0000${question}`;
  }

  private get(chat: string, question: string): QuestionDraft {
    return this.held().get(this.key(chat, question)) ?? EMPTY;
  }

  text(chat: string, question: string): string {
    return this.get(chat, question).text;
  }

  picked(chat: string, question: string): readonly string[] {
    return this.get(chat, question).picked;
  }

  setText(chat: string, question: string, text: string): void {
    this.write(chat, question, { text });
  }

  setPicked(chat: string, question: string, picked: readonly string[]): void {
    this.write(chat, question, { picked });
  }

  /** The question ended: its draft goes. */
  drop(chat: string, question: string): void {
    const key = this.key(chat, question);
    this.held.update((now) => {
      if (!now.has(key)) return now;
      const next = new Map(now);
      next.delete(key);
      return next;
    });
  }

  /** The app has another server now: no draft of the one before stays. */
  clear(): void {
    this.held.set(new Map());
  }

  private write(chat: string, question: string, patch: Partial<QuestionDraft>): void {
    const key = this.key(chat, question);
    this.held.update((now) => {
      const current = now.get(key) ?? EMPTY;
      const next = new Map(now);
      next.set(key, { text: patch.text ?? current.text, picked: patch.picked ?? current.picked });
      return next;
    });
  }
}
