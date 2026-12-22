// The phone's chat of an opened page: the one both apps use (desktop/src/logic/chatsession.ts), on the phone's
// signals, and the answer of a question, which the phone's card asks here.
import { computed, signal, untracked } from "nsh";
import type { Answer, OperadClient, Question } from "../../desktop/src/api/operad-api";
import { ChatSession as Session, type ChatSessionOptions } from "../../desktop/src/logic/chatsession";
import { rememberAnswer } from "../../desktop/src/logic/chatstate";
import { answerFor } from "../../desktop/src/logic/tasks";
import { WORDS } from "../../desktop/src/logic/words";
import { noteTasks } from "../../desktop/app/taskbook";
import { heldOf } from "./files";

export { nextFrame, type DetailLoad, type Sent } from "../../desktop/src/logic/chatsession";

export class ChatSession extends Session {
  constructor(client: OperadClient, chat: string, options: Pick<ChatSessionOptions, "schedule" | "onQuestionEnd"> = {}) {
    super({ signal, computed, untracked }, client, chat, { ...options, onTask: (task) => noteTasks([task]), reports: true, abortSend: true, held: () => heldOf(chat) });
  }

  /** Answers an open question and shows the answer in place; throws the server's refusal. */
  async answer(question: string, given: Parameters<typeof answerFor>[1], item?: Question): Promise<boolean> {
    const open = this.view()?.questions.find((seen) => seen.id === question);
    if (open === undefined) return false;
    // The answer is made for the question as the person sees it now: the card's item, when it has one.
    const answer: { readonly body: Answer; readonly shown: string } = answerFor(item ?? open, given);
    await this.client.answerQuestion(this.chat, question, answer.body, this.signal);
    if (this.aborted) return false;
    this.change((now) => rememberAnswer(now, question, answer.shown));
    const task = this.view()?.task;
    if (task !== undefined) this.status.set(WORDS.sentGoesOn(this.view()?.agent ?? WORDS.agent));
    return true;
  }
}
